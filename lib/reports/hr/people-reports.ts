import "server-only";

import { and, asc, eq, gte, inArray, lte, ne } from "drizzle-orm";
import * as z from "zod";
import type { ExpenseClaimStatus } from "@/lib/hr/hr-values";
import { groupPeople, inGroup } from "@/lib/hr/hr-groups";
import { hrDay } from "@/lib/hr/hr-time";
import { branchTimeZones } from "@/lib/hr/hr-time-server";
import { ON_PROBATION } from "@/lib/hr/probation-rules";
import { latestRecords, trainingState } from "@/lib/hr/training-rules";
import { quantizeToCurrency } from "@/lib/intl/money";
import { getDb } from "@/lib/pg/client";
import { employeeTrainings, employees, hrDepartments, hrExpenseClaims, hrPayChanges, hrTrainings, ledgerAccounts, locations } from "@/lib/pg/schema";
import { branchCondition } from "@/lib/reports/report-context";
import { defineReport, NoParams, resultFrame } from "@/lib/reports/report-module";
import { locationNames } from "@/lib/reports/report-names";
import type { ReportColumn, ReportResult, ReportRow } from "@/lib/reports/report-types";
import { normalizeHrSettings } from "@/lib/settings/sections/hr";
import { getSettingsLean } from "@/lib/settings/settings-store";
import { peopleCondition } from "@/lib/reports/hr/hr-report-data";

/**
 * The HRM2 reports about people (docs/HRM2_PLAN.md §4.21): pay changes,
 * expense claims, probation and training. Pay changes and claims are money:
 * a change counts at the person's home branch (where their pay posts), a
 * claim at the branch it was made for. Probation and training follow the
 * people the viewer may see, as the other HR reports do (hr-report-data.ts).
 */

const hrStore = async () => normalizeHrSettings(((await getSettingsLean()) as { hr?: unknown }).hr);

/** Days from one business day to another (below zero when `to` is earlier). */
const daysFrom = (from: string, to: string) => Math.round((Date.parse(`${to}T00:00:00Z`) - Date.parse(`${from}T00:00:00Z`)) / 86_400_000);

// ---------------------------------------------------------------------------
// Pay changes (§4.11): every change proposed, by the day it takes effect

/**
 * Each pay change whose new rate takes effect in the period, and where it
 * stands; a draft not yet sent for approval is left out. Rejected and
 * cancelled ones stay, greyed, as the history says they were asked for.
 */
export const hrPayChangesReport = defineReport({
  key: "hr-pay-changes",
  params: NoParams,
  run: async (input, viewer, clock): Promise<ReportResult> => {
    const { from, to } = input.period!;
    const changes = await getDb()
      .select({
        id: hrPayChanges._id,
        employeeId: hrPayChanges.employeeId,
        name: employees.name,
        code: employees.code,
        homeLocationId: employees.homeLocationId,
        effectiveFrom: hrPayChanges.effectiveFrom,
        payType: hrPayChanges.payType,
        fromAmount: hrPayChanges.fromAmount,
        toAmount: hrPayChanges.toAmount,
        status: hrPayChanges.status,
        reason: hrPayChanges.reason,
        decidedByName: hrPayChanges.decidedByName,
      })
      .from(hrPayChanges)
      .innerJoin(employees, eq(employees._id, hrPayChanges.employeeId))
      .where(
        and(
          ne(hrPayChanges.status, "draft"),
          gte(hrPayChanges.effectiveFrom, from),
          lte(hrPayChanges.effectiveFrom, to),
          branchCondition(viewer.scope, input.locationId, employees.homeLocationId),
        ),
      )
      .orderBy(asc(hrPayChanges.effectiveFrom), asc(employees.name), asc(employees.code), asc(hrPayChanges._id));
    const branches = await locationNames(changes.map((change) => change.homeLocationId));
    const money = (value: number) => quantizeToCurrency(value, clock.currency);
    const rows: ReportRow[] = changes.map((change) => ({
      cells: {
        effectiveFrom: change.effectiveFrom,
        employee: change.name,
        employeeCode: change.code,
        branch: branches.get(change.homeLocationId) ?? "",
        payType: `reports.values.hrPayType_${change.payType}`,
        fromAmount: money(change.fromAmount),
        toAmount: money(change.toAmount),
        changeAmount: money(change.toAmount - change.fromAmount),
        changePercent: change.fromAmount > 0 ? Math.round(((change.toAmount - change.fromAmount) / change.fromAmount) * 10_000) / 100 : null,
        status: `reports.values.hrPayChange_${change.status}`,
        reason: change.reason ?? "",
        decidedBy: change.decidedByName ?? "",
      },
      translate: ["payType", "status"],
      href: `/hr/employees/${change.employeeId}`,
      style: change.status === "rejected" || change.status === "cancelled" ? "muted" : undefined,
    }));
    return {
      ...resultFrame("hr-pay-changes", input, viewer, clock),
      columns: [
        { key: "effectiveFrom", kind: "day" },
        { key: "employee", kind: "text" },
        { key: "employeeCode", kind: "text" },
        { key: "branch", kind: "text" },
        { key: "payType", kind: "text" },
        { key: "fromAmount", kind: "money" },
        { key: "toAmount", kind: "money" },
        { key: "changeAmount", kind: "money" },
        { key: "changePercent", kind: "percent" },
        { key: "status", kind: "text" },
        { key: "reason", kind: "text" },
        { key: "decidedBy", kind: "text" },
      ],
      rows: rows.slice(0, input.limit),
      // Rates of different kinds (a month, a day, an hour) do not add up.
      totals: null,
      notes: [{ key: "reports.notes.hrPayChanges" }],
      totalRows: rows.length,
    };
  },
});

// ---------------------------------------------------------------------------
// Expense claims (§4.18)

/** Where a claim's money stands, as the grouped rows add it up. */
const CLAIM_BUCKET: Record<Exclude<ExpenseClaimStatus, "draft">, "claimWaiting" | "claimApproved" | "paid" | "claimRefused"> = {
  pending: "claimWaiting",
  approved: "claimApproved",
  paid: "paid",
  rejected: "claimRefused",
  cancelled: "claimRefused",
};
const CLAIM_STATUS_ORDER: ReadonlyArray<Exclude<ExpenseClaimStatus, "draft">> = ["pending", "approved", "paid", "rejected", "cancelled"];

type ClaimSums = { claims: number; claimWaiting: number; claimApproved: number; paid: number; claimRefused: number };

/**
 * Claims made for days in the period, at the branch each was made for, one
 * by one or added up by person, expense category or status; a draft not yet
 * sent is left out. Waiting is still to approve; approved is not paid back
 * yet; paid went back through a pay run or as an expense.
 */
export const hrExpenseClaimsReport = defineReport({
  key: "hr-expense-claims",
  params: z.object({ groupBy: z.enum(["claim", "employee", "category", "status"]).default("claim") }),
  run: async (input, viewer, clock): Promise<ReportResult> => {
    const { from, to } = input.period!;
    const groupBy = input.params.groupBy;
    const claims = await getDb()
      .select({
        id: hrExpenseClaims._id,
        number: hrExpenseClaims.number,
        day: hrExpenseClaims.day,
        employeeId: hrExpenseClaims.employeeId,
        name: employees.name,
        code: employees.code,
        locationId: hrExpenseClaims.locationId,
        categoryId: hrExpenseClaims.categoryAccountId,
        category: ledgerAccounts.name,
        status: hrExpenseClaims.status,
        payVia: hrExpenseClaims.payVia,
        amount: hrExpenseClaims.amount,
      })
      .from(hrExpenseClaims)
      .innerJoin(employees, eq(employees._id, hrExpenseClaims.employeeId))
      .leftJoin(ledgerAccounts, eq(ledgerAccounts._id, hrExpenseClaims.categoryAccountId))
      .where(
        and(
          ne(hrExpenseClaims.status, "draft"),
          gte(hrExpenseClaims.day, from),
          lte(hrExpenseClaims.day, to),
          branchCondition(viewer.scope, input.locationId, hrExpenseClaims.locationId),
        ),
      )
      .orderBy(asc(hrExpenseClaims.day), asc(hrExpenseClaims.number));
    const branches = await locationNames(claims.map((claim) => claim.locationId));
    const money = (value: number) => quantizeToCurrency(value, clock.currency);
    const total = money(claims.reduce((sum, claim) => sum + claim.amount, 0));
    const frame = resultFrame("hr-expense-claims", input, viewer, clock);
    const notes = [{ key: "reports.notes.hrExpenseClaims" }];

    if (groupBy === "claim") {
      const rows: ReportRow[] = claims.map((claim) => ({
        cells: {
          number: claim.number,
          day: claim.day,
          employee: claim.name,
          employeeCode: claim.code,
          category: claim.category ?? "",
          branch: branches.get(claim.locationId) ?? "",
          status: `reports.values.hrClaim_${claim.status}`,
          payVia: claim.payVia ? `reports.values.hrClaimVia_${claim.payVia}` : "",
          amount: money(claim.amount),
        },
        translate: claim.payVia ? ["status", "payVia"] : ["status"],
        href: "/hr/claims",
        style: claim.status === "rejected" || claim.status === "cancelled" ? "muted" : undefined,
      }));
      return {
        ...frame,
        columns: [
          { key: "number", kind: "text" },
          { key: "day", kind: "day" },
          { key: "employee", kind: "text" },
          { key: "employeeCode", kind: "text" },
          { key: "category", kind: "text" },
          { key: "branch", kind: "text" },
          { key: "status", kind: "text" },
          { key: "payVia", kind: "text" },
          { key: "amount", kind: "money" },
        ],
        rows: rows.slice(0, input.limit),
        totals: rows.length ? { amount: total } : null,
        notes,
        totalRows: rows.length,
      };
    }

    if (groupBy === "status") {
      const rows: ReportRow[] = CLAIM_STATUS_ORDER.flatMap((status) => {
        const theirs = claims.filter((claim) => claim.status === status);
        if (theirs.length === 0) return [];
        return [{ cells: { status: `reports.values.hrClaim_${status}`, claims: theirs.length, amount: money(theirs.reduce((sum, claim) => sum + claim.amount, 0)) }, translate: ["status"] }];
      });
      return {
        ...frame,
        columns: [
          { key: "status", kind: "text" },
          { key: "claims", kind: "number" },
          { key: "amount", kind: "money" },
        ],
        rows,
        totals: rows.length ? { claims: claims.length, amount: total } : null,
        notes,
        totalRows: rows.length,
      };
    }

    const byPerson = groupBy === "employee";
    const empty = (): ClaimSums => ({ claims: 0, claimWaiting: 0, claimApproved: 0, paid: 0, claimRefused: 0 });
    const groups = new Map<string, { label: string; code: string; employeeId: string; sums: ClaimSums }>();
    const all = empty();
    for (const claim of claims) {
      const key = byPerson ? claim.employeeId : claim.categoryId;
      const group = groups.get(key) ?? { label: byPerson ? claim.name : (claim.category ?? ""), code: claim.code, employeeId: claim.employeeId, sums: empty() };
      const bucket = CLAIM_BUCKET[claim.status as Exclude<ExpenseClaimStatus, "draft">];
      for (const sums of [group.sums, all]) {
        sums.claims += 1;
        sums[bucket] += claim.amount;
      }
      groups.set(key, group);
    }
    const figures = (sums: ClaimSums) => ({
      claims: sums.claims,
      claimWaiting: money(sums.claimWaiting),
      claimApproved: money(sums.claimApproved),
      paid: money(sums.paid),
      claimRefused: money(sums.claimRefused),
    });
    const rows: ReportRow[] = [...groups.values()]
      .sort((a, b) => a.label.localeCompare(b.label) || a.code.localeCompare(b.code))
      .map((group): ReportRow =>
        byPerson
          ? { cells: { employee: group.label, employeeCode: group.code, ...figures(group.sums) }, href: `/hr/employees/${group.employeeId}` }
          : { cells: { category: group.label, ...figures(group.sums) } },
      );
    const labels: ReportColumn[] = byPerson
      ? [
          { key: "employee", kind: "text" },
          { key: "employeeCode", kind: "text" },
        ]
      : [{ key: "category", kind: "text" }];
    return {
      ...frame,
      columns: [
        ...labels,
        { key: "claims", kind: "number" },
        { key: "claimWaiting", kind: "money" },
        { key: "claimApproved", kind: "money" },
        { key: "paid", kind: "money" },
        { key: "claimRefused", kind: "money" },
      ],
      rows: rows.slice(0, input.limit),
      totals: rows.length ? figures(all) : null,
      notes,
      totalRows: rows.length,
    };
  },
});

// ---------------------------------------------------------------------------
// Probation due (§4.10)

/**
 * Everyone still employed and on probation (first or extended), soonest end
 * first, with the days left (below zero once it has passed without a
 * decision). Marked once it ends within Settings → HR's notice days.
 */
export const hrProbationDue = defineReport({
  key: "hr-probation-due",
  params: NoParams,
  run: async (input, viewer, clock): Promise<ReportResult> => {
    const hr = await hrStore();
    const today = clock.today;
    const people = await getDb()
      .select({
        id: employees._id,
        name: employees.name,
        code: employees.code,
        branch: locations.name,
        department: hrDepartments.name,
        hireDate: employees.hireDate,
        endsOn: employees.probationEndsOn,
        status: employees.probationStatus,
      })
      .from(employees)
      .leftJoin(locations, eq(locations._id, employees.homeLocationId))
      .leftJoin(hrDepartments, eq(hrDepartments._id, employees.departmentId))
      .where(and(eq(employees.status, "active"), inArray(employees.probationStatus, [...ON_PROBATION]), peopleCondition(viewer, input.locationId)))
      .orderBy(asc(employees.probationEndsOn), asc(employees.name), asc(employees.code));
    // An end not set yet sorts last.
    const ordered = [...people.filter((person) => person.endsOn), ...people.filter((person) => !person.endsOn)];
    const rows: ReportRow[] = ordered.map((person) => {
      const daysLeft = person.endsOn ? daysFrom(today, person.endsOn) : null;
      return {
        cells: {
          employee: person.name,
          employeeCode: person.code,
          branch: person.branch ?? "",
          department: person.department ?? "",
          hireDate: person.hireDate,
          probationEndsOn: person.endsOn,
          daysLeft,
          status: `reports.values.hrProbation_${person.status}`,
        },
        translate: ["status"],
        href: `/hr/employees/${person.id}`,
        style: daysLeft !== null && daysLeft <= hr.probation.noticeDays ? "warning" : undefined,
      };
    });
    return {
      ...resultFrame("hr-probation-due", input, viewer, clock),
      columns: [
        { key: "employee", kind: "text" },
        { key: "employeeCode", kind: "text" },
        { key: "branch", kind: "text" },
        { key: "department", kind: "text" },
        { key: "hireDate", kind: "day" },
        { key: "probationEndsOn", kind: "day" },
        { key: "daysLeft", kind: "number" },
        { key: "status", kind: "text" },
      ],
      rows: rows.slice(0, input.limit),
      totals: null,
      notes: [{ key: "reports.notes.hrProbationDue", values: { days: hr.probation.noticeDays } }],
      totalRows: rows.length,
    };
  },
});

// ---------------------------------------------------------------------------
// Training compliance (§4.14)

const TRAINING_ORDER = { expired: 0, missing: 1, expiring: 2 } as const;

/**
 * Everyone still employed who misses a training they must have, or whose
 * record has run out or will within Settings → HR's notice days, each
 * person's today on their home branch's clock (as HR → Performance and the
 * reminder count it, lib/hr/trainings.ts).
 */
export const hrTrainingCompliance = defineReport({
  key: "hr-training-compliance",
  params: z.object({ status: z.enum(["all", "missing", "expired", "expiring"]).default("all") }),
  run: async (input, viewer, clock): Promise<ReportResult> => {
    const stored = (await getSettingsLean()) as { hr?: unknown; general?: { timezone?: unknown } };
    const noticeDays = normalizeHrSettings(stored.hr).training.expiryNoticeDays;
    const frame = resultFrame("hr-training-compliance", input, viewer, clock);
    const trainings = await getDb().select().from(hrTrainings).where(eq(hrTrainings.isActive, true)).orderBy(asc(hrTrainings.name));
    const people = trainings.length ? await groupPeople(and(eq(employees.status, "active"), peopleCondition(viewer, input.locationId))) : [];
    const ids = people.map((person) => person._id);
    const [records, zones, branches] = await Promise.all([
      ids.length ? getDb().select().from(employeeTrainings).where(inArray(employeeTrainings.employeeId, ids)) : [],
      branchTimeZones(
        people.map((person) => person.homeLocationId),
        stored,
      ),
      locationNames(people.map((person) => person.homeLocationId)),
    ]);
    const counts = { people: 0, missing: 0, expired: 0, expiring: 0 };
    const gaps: Array<{ state: keyof typeof TRAINING_ORDER; row: ReportRow; name: string; training: string }> = [];
    for (const person of people) {
      const theirs = trainings.filter((training) => inGroup(training.requiredFor, person));
      if (theirs.length === 0) continue;
      counts.people += 1;
      const today = hrDay(clock.now, zones.get(person.homeLocationId) ?? clock.timezone);
      const latest = latestRecords(records.filter((record) => record.employeeId === person._id));
      for (const training of theirs) {
        const record = latest.get(training._id) ?? null;
        const state = trainingState(record, today, noticeDays);
        if (state === "valid") continue;
        counts[state] += 1;
        if (input.params.status !== "all" && input.params.status !== state) continue;
        gaps.push({
          state,
          name: person.name,
          training: training.name,
          row: {
            cells: {
              employee: person.name,
              employeeCode: person.code,
              branch: branches.get(person.homeLocationId) ?? "",
              training: training.name,
              status: `reports.values.hrTraining_${state}`,
              doneOn: record?.doneOn ?? null,
              expiresOn: record?.expiresOn ?? null,
            },
            translate: ["status"],
            href: `/hr/employees/${person._id}`,
            style: state === "expiring" ? undefined : "warning",
          },
        });
      }
    }
    gaps.sort((a, b) => TRAINING_ORDER[a.state] - TRAINING_ORDER[b.state] || a.name.localeCompare(b.name) || a.training.localeCompare(b.training));
    const rows = gaps.map((gap) => gap.row);
    return {
      ...frame,
      columns: [
        { key: "employee", kind: "text" },
        { key: "employeeCode", kind: "text" },
        { key: "branch", kind: "text" },
        { key: "training", kind: "text" },
        { key: "status", kind: "text" },
        { key: "doneOn", kind: "day" },
        { key: "expiresOn", kind: "day" },
      ],
      rows: rows.slice(0, input.limit),
      totals: null,
      notes: [{ key: "reports.notes.hrTrainingCompliance", values: { ...counts, days: noticeDays } }],
      totalRows: rows.length,
    };
  },
});
