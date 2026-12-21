import "server-only";

import { and, asc, eq, gte, inArray, isNull, lte, or } from "drizzle-orm";
import { gratuityAmount, gratuityBalance, monthlyBasicOf } from "@/lib/hr/gratuity-rules";
import { rateOn } from "@/lib/hr/pay-rules";
import { serviceSpan } from "@/lib/hr/pf-rules";
import { quantizeToCurrency } from "@/lib/intl/money";
import { getDb } from "@/lib/pg/client";
import { employeeGratuityLedger, employeePayRates, employeePfLedger, employees } from "@/lib/pg/schema";
import { branchCondition } from "@/lib/reports/report-context";
import { defineReport, NoParams, resultFrame } from "@/lib/reports/report-module";
import { locationNames } from "@/lib/reports/report-names";
import type { ReportResult, ReportRow } from "@/lib/reports/report-types";
import { normalizeHrSettings } from "@/lib/settings/sections/hr";
import { getSettingsLean } from "@/lib/settings/settings-store";

/**
 * The provident fund and gratuity reports (docs/HRM2_PLAN.md §4.8, §4.9,
 * §4.21), read from their ledgers (lib/hr/provident-fund.ts and gratuity.ts
 * are the one writer of each). Someone counts at their home branch, where
 * their pay posts, as on the payroll reports. Every figure is pay: the
 * catalogue opens both only with `hr.view_pay` too.
 */

// ---------------------------------------------------------------------------
// Provident fund: the balance brought forward, the period's lines, the balance at its end

type PfSums = { opening: number; employee: number; employer: number; other: number; out: number };

const emptyPf = (): PfSums => ({ opening: 0, employee: 0, employer: 0, other: 0, out: 0 });

/**
 * Each member's fund over the period: what they had before it, what pay kept
 * back from them and what the business paid in on the runs of the period
 * (each ledger line is dated by its run's last day), interest, adjustments
 * and opening balances entered, and what was paid out or forfeited (below
 * zero). The balance at the end is all of it added up.
 */
export const hrProvidentFund = defineReport({
  key: "hr-provident-fund",
  params: NoParams,
  run: async (input, viewer, clock): Promise<ReportResult> => {
    const { from, to } = input.period!;
    const rows = await getDb()
      .select({
        employeeId: employeePfLedger.employeeId,
        day: employeePfLedger.day,
        kind: employeePfLedger.kind,
        amount: employeePfLedger.amount,
        name: employees.name,
        code: employees.code,
        homeLocationId: employees.homeLocationId,
      })
      .from(employeePfLedger)
      .innerJoin(employees, eq(employees._id, employeePfLedger.employeeId))
      .where(and(lte(employeePfLedger.day, to), branchCondition(viewer.scope, input.locationId, employees.homeLocationId)));
    const branches = await locationNames(rows.map((row) => row.homeLocationId));
    const money = (value: number) => quantizeToCurrency(value, clock.currency);

    const people = new Map<string, { name: string; code: string; locationId: string; moved: boolean; sums: PfSums }>();
    const all = emptyPf();
    for (const row of rows) {
      const person = people.get(row.employeeId) ?? { name: row.name, code: row.code, locationId: row.homeLocationId, moved: false, sums: emptyPf() };
      const field: keyof PfSums =
        row.day < from ? "opening" : row.kind === "employee" ? "employee" : row.kind === "employer" ? "employer" : row.kind === "payout" || row.kind === "forfeit" ? "out" : "other";
      if (field !== "opening") person.moved = true;
      person.sums[field] += row.amount;
      all[field] += row.amount;
      people.set(row.employeeId, person);
    }
    const figures = (sums: PfSums) => ({
      pfOpening: money(sums.opening),
      pfEmployee: money(sums.employee),
      pfEmployer: money(sums.employer),
      pfOther: money(sums.other),
      pfOut: money(sums.out),
      pfClosing: money(sums.opening + sums.employee + sums.employer + sums.other + sums.out),
    });
    const result: ReportRow[] = [...people.entries()]
      // Nobody whose fund neither held anything nor moved.
      .filter(([, person]) => person.moved || money(person.sums.opening) !== 0)
      .sort(([, a], [, b]) => a.name.localeCompare(b.name) || a.code.localeCompare(b.code))
      .map(([id, person]) => ({
        cells: { employee: person.name, employeeCode: person.code, branch: branches.get(person.locationId) ?? "", ...figures(person.sums) },
        href: `/hr/employees/${id}`,
      }));
    return {
      ...resultFrame("hr-provident-fund", input, viewer, clock),
      columns: [
        { key: "employee", kind: "text" },
        { key: "employeeCode", kind: "text" },
        { key: "branch", kind: "text" },
        { key: "pfOpening", kind: "money" },
        { key: "pfEmployee", kind: "money" },
        { key: "pfEmployer", kind: "money" },
        { key: "pfOther", kind: "money" },
        { key: "pfOut", kind: "money" },
        { key: "pfClosing", kind: "money" },
      ],
      rows: result.slice(0, input.limit),
      totals: result.length ? figures(all) : null,
      notes: [{ key: "reports.notes.hrProvidentFund" }],
      totalRows: result.length,
    };
  },
});

// ---------------------------------------------------------------------------
// Gratuity liability on a day

/**
 * What gratuity everyone still employed on the day has earned, by Settings →
 * HR's rule (lib/hr/gratuity-rules.ts) and their basic pay that day: what
 * they would be owed leaving then (nothing short of the minimum years), what
 * has built up whatever the minimum (the provision's target), what the
 * provision holds for them, and the part not provided for.
 */
export const hrGratuityLiability = defineReport({
  key: "hr-gratuity-liability",
  params: NoParams,
  run: async (input, viewer, clock): Promise<ReportResult> => {
    const day = input.asOf ?? clock.today;
    const hr = normalizeHrSettings(((await getSettingsLean()) as { hr?: unknown }).hr);
    const people = await getDb()
      .select({
        id: employees._id,
        name: employees.name,
        code: employees.code,
        homeLocationId: employees.homeLocationId,
        hireDate: employees.hireDate,
        workDays: employees.workDays,
      })
      .from(employees)
      .where(
        and(
          lte(employees.hireDate, day),
          or(isNull(employees.endDate), gte(employees.endDate, day)),
          branchCondition(viewer.scope, input.locationId, employees.homeLocationId),
        ),
      )
      .orderBy(asc(employees.name), asc(employees.code));
    const ids = people.map((person) => person.id);
    const [rates, ledger, branches] = await Promise.all([
      ids.length
        ? getDb()
            .select({ employeeId: employeePayRates.employeeId, effectiveFrom: employeePayRates.effectiveFrom, payType: employeePayRates.payType, amount: employeePayRates.amount })
            .from(employeePayRates)
            .where(inArray(employeePayRates.employeeId, ids))
        : [],
      ids.length
        ? getDb()
            .select({ employeeId: employeeGratuityLedger.employeeId, kind: employeeGratuityLedger.kind, amount: employeeGratuityLedger.amount })
            .from(employeeGratuityLedger)
            .where(and(inArray(employeeGratuityLedger.employeeId, ids), lte(employeeGratuityLedger.day, day)))
        : [],
      locationNames(people.map((person) => person.homeLocationId)),
    ]);
    const money = (value: number) => quantizeToCurrency(value, clock.currency);
    const totals = { gratuityOwed: 0, gratuityBuiltUp: 0, gratuityProvided: 0, gratuityUnprovided: 0 };
    const rows: ReportRow[] = people.map((person) => {
      const span = serviceSpan(person.hireDate, day);
      const monthlyBasic = monthlyBasicOf(
        rateOn(
          rates.filter((rate) => rate.employeeId === person.id),
          day,
        ),
        { weeklyHours: hr.weeklyHours, workDaysPerWeek: person.workDays.length },
      );
      const owed = gratuityAmount(span, monthlyBasic, hr.gratuity, clock.currency);
      const builtUp = gratuityAmount(span, monthlyBasic, hr.gratuity, clock.currency, { ignoreMinimum: true });
      const provided = gratuityBalance(
        ledger.filter((row) => row.employeeId === person.id),
        clock.currency,
      );
      const figures = { gratuityOwed: owed, gratuityBuiltUp: builtUp, gratuityProvided: provided, gratuityUnprovided: money(builtUp - provided) };
      for (const key of Object.keys(totals) as Array<keyof typeof totals>) totals[key] += figures[key];
      return {
        cells: {
          employee: person.name,
          employeeCode: person.code,
          branch: branches.get(person.homeLocationId) ?? "",
          hireDate: person.hireDate,
          serviceYears: Math.round(span.totalYears * 100) / 100,
          monthlyBasic: money(monthlyBasic),
          ...figures,
        },
        href: `/hr/employees/${person.id}`,
        style: owed === 0 ? "muted" : undefined,
      };
    });
    return {
      ...resultFrame("hr-gratuity-liability", input, viewer, clock),
      columns: [
        { key: "employee", kind: "text" },
        { key: "employeeCode", kind: "text" },
        { key: "branch", kind: "text" },
        { key: "hireDate", kind: "day" },
        { key: "serviceYears", kind: "number" },
        { key: "monthlyBasic", kind: "money" },
        { key: "gratuityOwed", kind: "money" },
        { key: "gratuityBuiltUp", kind: "money" },
        { key: "gratuityProvided", kind: "money" },
        { key: "gratuityUnprovided", kind: "money" },
      ],
      rows: rows.slice(0, input.limit),
      totals: rows.length
        ? {
            gratuityOwed: money(totals.gratuityOwed),
            gratuityBuiltUp: money(totals.gratuityBuiltUp),
            gratuityProvided: money(totals.gratuityProvided),
            gratuityUnprovided: money(totals.gratuityUnprovided),
          }
        : null,
      notes: [{ key: "reports.notes.hrGratuityLiability", values: { minYears: hr.gratuity.minYears } }],
      totalRows: rows.length,
    };
  },
});
