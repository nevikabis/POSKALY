import "server-only";

import { and, asc, desc, eq, inArray, like, or, sql } from "drizzle-orm";
import { AuthorizationError, ValidationError } from "@/lib/api/errors";
import { accountingContext } from "@/lib/accounting/accounting-context";
import { audit } from "@/lib/audit";
import { parseCsv } from "@/lib/catalog/csv";
import { isDay } from "@/lib/dates/business-time";
import { loadVisibleEmployee } from "@/lib/hr/employees";
import { gratuityLedgerOf, reverseGratuityLedgerForRun, writeGratuityLedgerForRun } from "@/lib/hr/gratuity";
import { gratuityAmount, gratuityBalance, gratuityYears, monthlyBasicOf } from "@/lib/hr/gratuity-rules";
import { hrCan, type HrActor } from "@/lib/hr/hr-actor";
import { HrFeatureOffError } from "@/lib/hr/hr-switch";
import { hrDay } from "@/lib/hr/hr-time";
import { branchTimeZone } from "@/lib/hr/hr-time-server";
import type { GratuityLedgerKind, PfLedgerKind } from "@/lib/hr/hr-values";
import { employeeInScope } from "@/lib/hr/pay-access";
import { payLockedThrough } from "@/lib/hr/pay-rates";
import { rateOn } from "@/lib/hr/pay-rules";
import { GRATUITY_LINE_NAMES } from "@/lib/hr/pay-steps/gratuity";
import { PF_LINE_NAMES } from "@/lib/hr/pay-steps/pf";
import {
  gratuityOpeningKey,
  pfBalances,
  pfMemberFrom,
  pfOpeningKey,
  pfSettlement,
  pfVestedPercent,
  serviceSpan,
  type PfShare,
} from "@/lib/hr/pf-rules";
import { mirrorPfRows, openEndRows, pfLedgerOf, reversePfLedgerForRun, writePfLedgerForRun, type LedgerBy, type StatutoryRun } from "@/lib/hr/provident-fund";
import type { PfMemberFromInput, StatutoryOpeningImportInput, StatutoryOpeningRowInput } from "@/lib/hr/statutory-schemas";
import { quantizeToCurrency } from "@/lib/intl/money";
import { getDb } from "@/lib/pg/client";
import { employeeGratuityLedger, employeeOneOffItems, employeePayRates, employeePfLedger, employees, ledgerAccounts } from "@/lib/pg/schema";
import { withTransaction, type Executor, type Tx } from "@/lib/pg/transaction";
import { normalizeHrSettings, type HrSettings } from "@/lib/settings/sections/hr";
import { getSettingsLean } from "@/lib/settings/settings-store";

/**
 * The provident fund and gratuity as the rest of posify meets them
 * (docs/HRM2_PLAN.md §4.8, §4.9, Q19, Q20):
 *
 * - the pay run service calls `writeStatutoryLedgers` while approving and
 *   `reverseStatutoryLedgers` while voiding, in its own transaction;
 * - End employment shows `statutoryEndPreview` and calls `settleStatutoryOnEnd`:
 *   a fund the business holds and gratuity become one-offs ("Provident fund
 *   paid out", "Gratuity") the final pay run takes; a separate trust's
 *   settlement is recorded in the ledger. "Hire again" undoes both
 *   (`undoStatutoryOnRehire`);
 * - the employee's Pay tab cards, HR → Payroll → Provident fund and the
 *   opening balances read and write here.
 *
 * Reading takes `hr.view_pay`; setting membership by hand and opening
 * balances take `hr.manage_statutory`. Amounts never go to the activity log.
 */

const MANAGE = "hr.manage_statutory";
const VIEW_PAY = "hr.view_pay";
const HISTORY = 60;
const STATUTORY_ITEM_KINDS = new Set(["pf_employee", "pf_employer", "pf_payout", "gratuity", "gratuity_provision"]);

const byOf = (actor: { id: string; name: string }): LedgerBy => ({ userId: actor.id, name: actor.name });

async function hrSettings(): Promise<HrSettings> {
  return normalizeHrSettings((await getSettingsLean()).hr);
}

async function systemAccountId(executor: Executor, key: "provident_fund_payable" | "gratuity_provision"): Promise<string | null> {
  const [row] = await executor.select({ _id: ledgerAccounts._id }).from(ledgerAccounts).where(eq(ledgerAccounts.systemKey, key)).limit(1);
  return row?._id ?? null;
}

/** Refuses while both the provident fund and gratuity are off (or HR itself). */
function assertStatutoryOn(hr: HrSettings): void {
  if (!hr.featureEnabled || (!hr.pf.enabled && !hr.gratuity.enabled)) throw new HrFeatureOffError("pf");
}

// ---------------------------------------------------------------------------
// The pay run's hooks

/** Writes the fund's and gratuity's ledger lines of a run being approved (lib/hr/pay-runs.ts `approvePayRun`). */
export async function writeStatutoryLedgers(tx: Tx, run: StatutoryRun, by: { userId: string; name: string }): Promise<void> {
  const hasLines = run.lines.some((line) => line.items.some((item) => STATUTORY_ITEM_KINDS.has(item.kind)));
  const hr = await hrSettings();
  const fundSettles = hr.featureEnabled && hr.pf.enabled && hr.pf.heldBy === "fund";
  if (!hasLines && !fundSettles) return;
  const { currency } = await accountingContext();
  await writePfLedgerForRun(tx, run, hr, by, currency);
  if (run.lines.some((line) => line.items.some((item) => item.kind === "gratuity" || item.kind === "gratuity_provision"))) {
    await writeGratuityLedgerForRun(tx, run, await systemAccountId(tx, "gratuity_provision"), by);
  }
}

/** Mirrors them when the run is voided (lib/hr/pay-runs.ts `voidPayRun`). */
export async function reverseStatutoryLedgers(tx: Tx, run: StatutoryRun, by: { userId: string; name: string }, reason: string): Promise<void> {
  await reversePfLedgerForRun(tx, run, by, reason);
  await reverseGratuityLedgerForRun(tx, run, by, reason);
}

// ---------------------------------------------------------------------------
// The figures

interface PersonRow {
  _id: string;
  hireDate: string;
  endDate: string | null;
  confirmedOn: string | null;
  pfMemberFrom: string | null;
  workDays: number[];
  homeLocationId: string;
  version: number;
}

const personColumns = {
  _id: employees._id,
  hireDate: employees.hireDate,
  endDate: employees.endDate,
  confirmedOn: employees.confirmedOn,
  pfMemberFrom: employees.pfMemberFrom,
  workDays: employees.workDays,
  homeLocationId: employees.homeLocationId,
  version: employees.version,
};

export interface PfFigures {
  heldBy: HrSettings["pf"]["heldBy"];
  /** Their first day as a member, and whether it was set by hand on the file. */
  memberFrom: string | null;
  memberFromSetByHand: boolean;
  /** What the rule alone gives. */
  ruleMemberFrom: string | null;
  employee: number;
  employer: number;
  total: number;
  serviceYears: number;
  vestedPercent: number;
  /** What leaving on the day would pay out and forfeit. */
  payout: number;
  forfeit: number;
}

export interface GratuityFigures {
  serviceYears: number;
  countedYears: number;
  monthlyBasic: number;
  /** What they would be owed leaving on the day (0 short of the minimum). */
  amount: number;
  /** What has built up, the minimum left out (the provision's target). */
  builtUp: number;
  minYears: number;
  /** What Gratuity provision holds for them. */
  provided: number;
}

async function pfFiguresOf(executor: Executor, person: PersonRow, day: string, hr: HrSettings, currency: string): Promise<PfFigures> {
  const ledger = (await pfLedgerOf(executor, [person._id])).get(person._id) ?? [];
  const balance = pfBalances(ledger, currency);
  const serviceYears = serviceSpan(person.hireDate, day).totalYears;
  const vestedPercent = pfVestedPercent(hr.pf.vesting, serviceYears);
  const settled = pfSettlement(balance, vestedPercent, currency);
  return {
    heldBy: hr.pf.heldBy,
    memberFrom: pfMemberFrom(person, hr.pf),
    memberFromSetByHand: person.pfMemberFrom !== null,
    ruleMemberFrom: pfMemberFrom({ ...person, pfMemberFrom: null }, hr.pf),
    ...balance,
    serviceYears,
    vestedPercent,
    payout: settled.payout,
    forfeit: settled.forfeit,
  };
}

async function gratuityFiguresOf(executor: Executor, person: PersonRow, day: string, hr: HrSettings, currency: string, weeklyHours: number): Promise<GratuityFigures> {
  const [rates, ledger] = await Promise.all([
    executor
      .select({ effectiveFrom: employeePayRates.effectiveFrom, payType: employeePayRates.payType, amount: employeePayRates.amount })
      .from(employeePayRates)
      .where(eq(employeePayRates.employeeId, person._id)),
    gratuityLedgerOf(executor, [person._id]),
  ]);
  const span = serviceSpan(person.hireDate, day);
  const monthlyBasic = monthlyBasicOf(rateOn(rates, day), { weeklyHours, workDaysPerWeek: person.workDays.length });
  return {
    serviceYears: span.totalYears,
    countedYears: gratuityYears(span, hr.gratuity.partialYear),
    monthlyBasic,
    amount: gratuityAmount(span, monthlyBasic, hr.gratuity, currency),
    builtUp: gratuityAmount(span, monthlyBasic, hr.gratuity, currency, { ignoreMinimum: true }),
    minYears: hr.gratuity.minYears,
    provided: gratuityBalance(ledger.get(person._id) ?? [], currency),
  };
}

async function personOf(executor: Executor, employeeId: string): Promise<PersonRow> {
  const [row] = await executor.select(personColumns).from(employees).where(eq(employees._id, employeeId)).limit(1);
  return row!;
}

// ---------------------------------------------------------------------------
// Ending employment

export interface StatutoryEndPreview {
  endDate: string;
  currency: string;
  /** A pay run already paid their last day: nothing more can be paid on one, so no payout is made. */
  paidThrough: string | null;
  pf: PfFigures | null;
  gratuity: GratuityFigures | null;
}

/** What leaving on `endDate` settles (the end-of-employment dialog), as the ledger stands today; the final run adds its own period. */
export async function statutoryEndPreview(actor: HrActor, employeeId: string, endDate: string): Promise<StatutoryEndPreview> {
  if (!hrCan(actor, VIEW_PAY)) throw new AuthorizationError("You cannot see pay");
  const hr = await hrSettings();
  assertStatutoryOn(hr);
  const employee = await loadVisibleEmployee(actor, employeeId);
  const [{ currency }, person, paidThrough] = await Promise.all([accountingContext(), personOf(getDb(), employee.id), payLockedThrough(employee.id)]);
  return {
    endDate,
    currency,
    paidThrough: paidThrough && paidThrough >= endDate ? paidThrough : null,
    pf: hr.pf.enabled ? await pfFiguresOf(getDb(), person, endDate, hr, currency) : null,
    gratuity: hr.gratuity.enabled ? await gratuityFiguresOf(getDb(), person, endDate, hr, currency, hr.weeklyHours) : null,
  };
}

export interface StatutoryEndResult {
  pfPayoutId: string | null;
  gratuityId: string | null;
  /** A separate trust's settlement recorded in the ledger. */
  fundRecorded: boolean;
}

/**
 * Settles the fund and gratuity of someone whose employment just ended
 * (lib/hr/employment.ts `endEmployment`, after its own transaction): amounts
 * the rules give, so no choice and no permission beyond ending it. A fund the
 * business holds and gratuity become pending one-offs for the final pay run
 * (which also settles that run's own fund lines, ./pay-steps/pf.ts); a
 * separate trust's payout and forfeit are recorded now. Nothing goes on a run
 * when one already paid their last day.
 */
export async function settleStatutoryOnEnd(actor: Pick<HrActor, "id" | "name">, employeeId: string, endDate: string): Promise<StatutoryEndResult> {
  const result: StatutoryEndResult = { pfPayoutId: null, gratuityId: null, fundRecorded: false };
  const hr = await hrSettings();
  if (!hr.featureEnabled || (!hr.pf.enabled && !hr.gratuity.enabled)) return result;
  const { currency } = await accountingContext();
  const paidThrough = await payLockedThrough(employeeId);
  const runLeft = !paidThrough || paidThrough < endDate;
  const note = `Employment ended on ${endDate}`;
  const made = { createdByUserId: actor.id, createdByName: actor.name, sourceId: employeeId, note, pfBase: false };
  await withTransaction("hr.statutory.end", async (tx) => {
    const person = await personOf(tx, employeeId);
    if (hr.pf.enabled) {
      const pf = await pfFiguresOf(tx, person, endDate, hr, currency);
      if (hr.pf.heldBy === "business" && runLeft && pf.payout > 0) {
        const [row] = await tx
          .insert(employeeOneOffItems)
          .values({ ...made, employeeId, section: "earning", name: PF_LINE_NAMES.payout, amount: pf.payout, accountId: await systemAccountId(tx, "provident_fund_payable"), kind: "pf_payout", taxable: false })
          .returning({ _id: employeeOneOffItems._id });
        result.pfPayoutId = row!._id;
      } else if (hr.pf.heldBy === "fund" && pf.total !== 0) {
        const [{ count }] = (await tx
          .select({ count: sql<number>`count(*)::int` })
          .from(employeePfLedger)
          .where(and(eq(employeePfLedger.employeeId, employeeId), like(employeePfLedger.entryKey, `pf:end:${employeeId}:%:payout`)))) as [{ count: number }];
        const key = `pf:end:${employeeId}:${count + 1}`;
        const stamp = { employeeId, day: endDate, byUserId: actor.id, byName: actor.name };
        const rows: Array<typeof employeePfLedger.$inferInsert> = [];
        if (pf.payout !== 0) rows.push({ ...stamp, kind: "payout", amount: -pf.payout, entryKey: `${key}:payout`, note: `Paid out by the fund on leaving (${endDate})` });
        if (pf.forfeit !== 0) rows.push({ ...stamp, kind: "forfeit", amount: -pf.forfeit, entryKey: `${key}:forfeit`, note: `Not vested on leaving (${endDate})` });
        if (rows.length) await tx.insert(employeePfLedger).values(rows).onConflictDoNothing({ target: employeePfLedger.entryKey });
        result.fundRecorded = rows.length > 0;
      }
    }
    if (hr.gratuity.enabled && runLeft) {
      const gratuity = await gratuityFiguresOf(tx, person, endDate, hr, currency, hr.weeklyHours);
      if (gratuity.amount > 0) {
        // Out of the provision when there is one (the final run provides any shortfall), else straight to the expense.
        const fromProvision = hr.gratuity.provision || gratuity.provided > 0;
        const [row] = await tx
          .insert(employeeOneOffItems)
          .values({
            ...made,
            employeeId,
            section: "earning",
            name: GRATUITY_LINE_NAMES.payout,
            amount: gratuity.amount,
            accountId: fromProvision ? await systemAccountId(tx, "gratuity_provision") : null,
            kind: "gratuity",
            taxable: true,
          })
          .returning({ _id: employeeOneOffItems._id });
        result.gratuityId = row!._id;
      }
    }
  });
  return result;
}

/** Hiring them again: the payouts no run took yet cancelled, and a trust's settlement recorded on leaving mirrored (lib/hr/employment.ts `rehireEmployee`). */
export async function undoStatutoryOnRehire(tx: Tx, actor: Pick<HrActor, "id" | "name">, employeeId: string): Promise<void> {
  await tx
    .update(employeeOneOffItems)
    .set({ status: "cancelled" })
    .where(and(eq(employeeOneOffItems.employeeId, employeeId), eq(employeeOneOffItems.status, "pending"), inArray(employeeOneOffItems.kind, ["pf_payout", "gratuity"])));
  await mirrorPfRows(tx, await openEndRows(tx, employeeId), byOf(actor), "Hired again");
}

// ---------------------------------------------------------------------------
// The employee's cards

export interface PfLedgerView {
  id: string;
  day: string;
  kind: PfLedgerKind;
  /** For an opening balance, the share it is. */
  share: PfShare | null;
  amount: number;
  note: string | null;
  by: string | null;
}

export interface GratuityLedgerView {
  id: string;
  day: string;
  kind: GratuityLedgerKind;
  amount: number;
  note: string | null;
  by: string | null;
}

export interface EmployeeStatutory {
  currency: string;
  today: string;
  canManage: boolean;
  pf: (PfFigures & { history: PfLedgerView[] }) | null;
  gratuity: (GratuityFigures & { provision: boolean; history: GratuityLedgerView[] }) | null;
}

/** The provident fund and gratuity cards of an employee's Pay tab, as of today on their branch's clock. */
export async function employeeStatutory(actor: HrActor, employeeId: string, now = new Date()): Promise<EmployeeStatutory> {
  if (!hrCan(actor, VIEW_PAY)) throw new AuthorizationError("You cannot see pay");
  const hr = await hrSettings();
  assertStatutoryOn(hr);
  const employee = await loadVisibleEmployee(actor, employeeId);
  const db = getDb();
  const [{ currency }, person, zone] = await Promise.all([accountingContext(), personOf(db, employee.id), branchTimeZone(employee.homeLocationId)]);
  const today = hrDay(now, zone);
  const asOf = person.endDate && person.endDate < today ? person.endDate : today;
  const [pf, gratuity, pfRows, gratuityRows] = await Promise.all([
    hr.pf.enabled ? pfFiguresOf(db, person, asOf, hr, currency) : null,
    hr.gratuity.enabled ? gratuityFiguresOf(db, person, asOf, hr, currency, hr.weeklyHours) : null,
    hr.pf.enabled
      ? db.select().from(employeePfLedger).where(eq(employeePfLedger.employeeId, person._id)).orderBy(desc(employeePfLedger.day), desc(employeePfLedger.createdAt)).limit(HISTORY)
      : [],
    hr.gratuity.enabled
      ? db
          .select()
          .from(employeeGratuityLedger)
          .where(eq(employeeGratuityLedger.employeeId, person._id))
          .orderBy(desc(employeeGratuityLedger.day), desc(employeeGratuityLedger.createdAt))
          .limit(HISTORY)
      : [],
  ]);
  return {
    currency,
    today,
    canManage: hrCan(actor, MANAGE),
    pf: pf
      ? {
          ...pf,
          history: pfRows.map((row) => ({
            id: row._id,
            day: row.day,
            kind: row.kind,
            share: row.kind === "opening" ? (row.entryKey.includes(":employer") ? "employer" : "employee") : null,
            amount: row.amount,
            note: row.note ?? null,
            by: row.byName ?? null,
          })),
        }
      : null,
    gratuity: gratuity
      ? {
          ...gratuity,
          provision: hr.gratuity.provision,
          history: gratuityRows.map((row) => ({ id: row._id, day: row.day, kind: row.kind, amount: row.amount, note: row.note ?? null, by: row.byName ?? null })),
        }
      : null,
  };
}

/** Sets a member's first day by hand, or clears it back to the rule. */
export async function setPfMemberFrom(actor: HrActor, employeeId: string, input: PfMemberFromInput): Promise<void> {
  if (!hrCan(actor, MANAGE)) throw new AuthorizationError("You cannot change the provident fund");
  const hr = await hrSettings();
  if (!hr.featureEnabled || !hr.pf.enabled) throw new HrFeatureOffError("pf");
  const employee = await loadVisibleEmployee(actor, employeeId);
  if (input.memberFrom && input.memberFrom < employee.hireDate) throw new ValidationError({ memberFrom: ["Membership cannot start before they did"] });
  const person = await personOf(getDb(), employee.id);
  if (person.pfMemberFrom === input.memberFrom) return;
  await getDb()
    .update(employees)
    .set({ pfMemberFrom: input.memberFrom, version: sql`${employees.version} + 1`, updatedAt: new Date() })
    .where(eq(employees._id, employee.id));
  await audit(actor.audit, {
    action: "UPDATE",
    resource: "employee",
    resourceId: employee.id,
    resourceName: `${employee.code} ${employee.name}`,
    changes: {
      before: { pfMemberFrom: person.pfMemberFrom },
      after: { pfMemberFrom: input.memberFrom },
      fields: ["pfMemberFrom"],
      summary: input.memberFrom
        ? `Set ${employee.code} ${employee.name}'s provident fund membership from ${input.memberFrom}`
        : `Put ${employee.code} ${employee.name}'s provident fund membership back to the rule`,
    },
  });
}

// ---------------------------------------------------------------------------
// HR → Payroll → Provident fund

export interface PfRegisterRow {
  employeeId: string;
  code: string;
  name: string;
  status: "active" | "ended";
  memberFrom: string | null;
  employee: number;
  employer: number;
  total: number;
  /** What Gratuity provision holds for them; null while gratuity is off. */
  gratuityProvided: number | null;
}

export interface PfRegister {
  currency: string;
  heldBy: HrSettings["pf"]["heldBy"];
  gratuityOn: boolean;
  canManage: boolean;
  rows: PfRegisterRow[];
  totals: { members: number; employee: number; employer: number; total: number; gratuityProvided: number | null };
}

/** Everyone the viewer may see who is still working or has something in a ledger, with their balances. */
export async function pfRegister(actor: HrActor): Promise<PfRegister> {
  if (!hrCan(actor, VIEW_PAY)) throw new AuthorizationError("You cannot see pay");
  const hr = await hrSettings();
  if (!hr.featureEnabled || !hr.pf.enabled) throw new HrFeatureOffError("pf");
  const db = getDb();
  const { currency } = await accountingContext();
  const people = await db
    .select({ ...personColumns, code: employees.code, name: employees.name, status: employees.status })
    .from(employees)
    .where(
      and(
        employeeInScope(actor.scope),
        or(
          eq(employees.status, "active"),
          sql`exists (select 1 from ${employeePfLedger} where ${employeePfLedger.employeeId} = ${employees._id})`,
          sql`exists (select 1 from ${employeeGratuityLedger} where ${employeeGratuityLedger.employeeId} = ${employees._id})`,
        ),
      ),
    )
    .orderBy(asc(employees.name), asc(employees.code));
  const ids = people.map((person) => person._id);
  const [pfLedger, gratuityLedger] = await Promise.all([pfLedgerOf(db, ids), hr.gratuity.enabled ? gratuityLedgerOf(db, ids) : null]);
  const q = (value: number) => quantizeToCurrency(value, currency);
  const rows = people.map((person) => {
    const balance = pfBalances(pfLedger.get(person._id) ?? [], currency);
    return {
      employeeId: person._id,
      code: person.code,
      name: person.name,
      status: person.status,
      memberFrom: pfMemberFrom(person, hr.pf),
      ...balance,
      gratuityProvided: gratuityLedger ? gratuityBalance(gratuityLedger.get(person._id) ?? [], currency) : null,
    };
  });
  const sum = (pick: (row: PfRegisterRow) => number) => q(rows.reduce((total, row) => total + pick(row), 0));
  return {
    currency,
    heldBy: hr.pf.heldBy,
    gratuityOn: hr.gratuity.enabled,
    canManage: hrCan(actor, MANAGE),
    rows,
    totals: {
      members: rows.filter((row) => row.memberFrom !== null && row.status === "active").length,
      employee: sum((row) => row.employee),
      employer: sum((row) => row.employer),
      total: sum((row) => row.total),
      gratuityProvided: gratuityLedger ? sum((row) => row.gratuityProvided ?? 0) : null,
    },
  };
}

// ---------------------------------------------------------------------------
// Opening balances

export type OpeningProblem = "unknownCode" | "notAllowed" | "badDay" | "badAmount" | "nothing" | "repeated" | "gratuityOff";

export interface OpeningImportRow {
  row: number;
  code: string;
  name: string | null;
  day: string;
  pfEmployee: number | null;
  pfEmployer: number | null;
  gratuity: number | null;
  problem?: OpeningProblem;
}

export interface OpeningImportResult {
  rows: OpeningImportRow[];
  /** How many people's balances were recorded; 0 on a dry run. */
  saved: number;
  ready: number;
}

function openingField(header: string): "code" | "day" | "pfEmployee" | "pfEmployer" | "gratuity" | null {
  const key = header.trim().toLowerCase().replace(/[\s_-]+/g, "");
  if (key === "code" || key === "employeecode" || key === "employee") return "code";
  if (key === "day" || key === "date" || key === "asof") return "day";
  if (key === "pfemployee" || key === "employeeshare" || key === "ownshare") return "pfEmployee";
  if (key === "pfemployer" || key === "employershare" || key === "businessshare") return "pfEmployer";
  if (key === "gratuity" || key === "gratuityprovision") return "gratuity";
  return null;
}

function amountOf(text: string): number | null | "bad" {
  const value = text.replace(/[\s,]/g, "");
  if (!value) return null;
  const amount = Number(value);
  return Number.isFinite(amount) && amount >= 0 && amount <= 1_000_000_000 ? amount : "bad";
}

function rowsFromCsv(text: string): Array<StatutoryOpeningRowInput & { row: number; problem?: OpeningProblem }> {
  const parsed = parseCsv(text);
  const fields = new Map(parsed.headers.map((header) => [header, openingField(header)]));
  const named = new Set(fields.values());
  if (!named.has("code") || !named.has("day")) throw new ValidationError("The file needs a code column and a day column");
  return parsed.records.map((record) => {
    const value = (field: string) => {
      for (const [header, name] of fields) if (name === field) return (record.values[header] ?? "").trim();
      return "";
    };
    const amounts = { pfEmployee: amountOf(value("pfEmployee")), pfEmployer: amountOf(value("pfEmployer")), gratuity: amountOf(value("gratuity")) };
    const bad = Object.values(amounts).includes("bad");
    const clean = (amount: number | null | "bad") => (amount === "bad" ? null : amount);
    return {
      row: record.row,
      code: value("code"),
      day: value("day"),
      pfEmployee: clean(amounts.pfEmployee),
      pfEmployer: clean(amounts.pfEmployer),
      gratuity: clean(amounts.gratuity),
      ...(bad ? { problem: "badAmount" as const } : {}),
    };
  });
}

/**
 * Records opening balances from a CSV file or from rows: the fund's two
 * shares and gratuity's provision as they stood on a day before posify. A dry
 * run only reads and marks them; a real one records every row without a
 * problem, replacing what an earlier import recorded, in one transaction.
 * The ledger only: the matching opening balance in the books is entered in
 * Accounting.
 */
export async function importStatutoryOpenings(actor: HrActor, input: StatutoryOpeningImportInput): Promise<OpeningImportResult> {
  if (!hrCan(actor, MANAGE)) throw new AuthorizationError("You cannot change the provident fund");
  const hr = await hrSettings();
  if (!hr.featureEnabled || !hr.pf.enabled) throw new HrFeatureOffError("pf");
  let raw: Array<StatutoryOpeningRowInput & { row: number; problem?: OpeningProblem }>;
  if (input.csv !== undefined) raw = rowsFromCsv(input.csv);
  else if (input.rows) raw = input.rows.map((row, index) => ({ ...row, row: index + 1 }));
  else throw new ValidationError("Send a CSV file or the rows to record");

  const codes = [...new Set(raw.map((row) => row.code.trim()).filter(Boolean))];
  const people = codes.length
    ? await getDb()
        .select({ _id: employees._id, code: employees.code, name: employees.name, hireDate: employees.hireDate })
        .from(employees)
        .where(inArray(employees.code, codes))
    : [];
  const visible = codes.length
    ? new Set(
        (
          await getDb()
            .select({ _id: employees._id })
            .from(employees)
            .where(and(inArray(employees.code, codes), employeeInScope(actor.scope)))
        ).map((row) => row._id),
      )
    : new Set<string>();
  const byCode = new Map(people.map((person) => [person.code.toLowerCase(), person]));
  const seen = new Set<string>();
  const rows: Array<OpeningImportRow & { employeeId?: string }> = raw.map((entry) => {
    const person = byCode.get(entry.code.trim().toLowerCase());
    const row: OpeningImportRow & { employeeId?: string } = {
      row: entry.row,
      code: entry.code.trim(),
      name: person?.name ?? null,
      day: entry.day,
      pfEmployee: entry.pfEmployee ?? null,
      pfEmployer: entry.pfEmployer ?? null,
      gratuity: entry.gratuity ?? null,
      employeeId: person?._id,
      ...(entry.problem ? { problem: entry.problem } : {}),
    };
    if (row.problem) return row;
    if (!person) row.problem = "unknownCode";
    else if (!visible.has(person._id)) row.problem = "notAllowed";
    else if (!isDay(row.day)) row.problem = "badDay";
    else if (row.pfEmployee === null && row.pfEmployer === null && row.gratuity === null) row.problem = "nothing";
    else if (row.gratuity !== null && !hr.gratuity.enabled) row.problem = "gratuityOff";
    else if (seen.has(person._id)) row.problem = "repeated";
    if (person) seen.add(person._id);
    return row;
  });
  const good = rows.filter((row) => !row.problem && row.employeeId);
  const marked = rows.map(({ employeeId: _id, ...row }) => row);
  if (input.dryRun || good.length === 0) return { rows: marked, saved: 0, ready: good.length };

  const stamp = { byUserId: actor.id, byName: actor.name, note: "Opening balance" };
  await withTransaction("hr.statutory.openings", async (tx) => {
    for (const row of good) {
      const employeeId = row.employeeId!;
      const pfLines: Array<[PfShare, number | null]> = [
        ["employee", row.pfEmployee],
        ["employer", row.pfEmployer],
      ];
      for (const [share, amount] of pfLines) {
        if (amount === null) continue;
        await tx
          .insert(employeePfLedger)
          .values({ ...stamp, employeeId, day: row.day, kind: "opening", amount, entryKey: pfOpeningKey(employeeId, share) })
          .onConflictDoUpdate({ target: employeePfLedger.entryKey, set: { amount, day: row.day, byUserId: actor.id, byName: actor.name } });
      }
      if (row.gratuity !== null) {
        await tx
          .insert(employeeGratuityLedger)
          .values({ ...stamp, employeeId, day: row.day, kind: "opening", amount: row.gratuity, entryKey: gratuityOpeningKey(employeeId) })
          .onConflictDoUpdate({ target: employeeGratuityLedger.entryKey, set: { amount: row.gratuity, day: row.day, byUserId: actor.id, byName: actor.name } });
      }
    }
  });
  await audit(actor.audit, {
    action: "UPDATE",
    resource: "employee",
    resourceName: `${good.length} employees`,
    changes: {
      after: { count: good.length, employees: good.map((row) => row.code).slice(0, 50) },
      summary: `Recorded provident fund and gratuity opening balances for ${good.length} ${good.length === 1 ? "person" : "people"}`,
    },
  });
  return { rows: marked, saved: good.length, ready: good.length };
}
