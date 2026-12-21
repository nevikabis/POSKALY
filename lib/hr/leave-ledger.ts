import "server-only";

import { and, asc, eq, inArray, sql } from "drizzle-orm";
import { ValidationError } from "@/lib/api/errors";
import { businessDay } from "@/lib/dates/business-time";
import { branchTimeZones } from "@/lib/hr/hr-time-server";
import type { LeaveLedgerKind, ProbationStatus } from "@/lib/hr/hr-values";
import {
  dueGrants,
  isLimited,
  leaveYearOf,
  rolloverKeys,
  shiftLeaveYear,
  yearEndRollover,
  type Employment,
  type LeaveTypeRule,
  type LeaveYear,
  type LeaveYearRule,
} from "@/lib/hr/leave-rules";
import { leaveHeldByProbation, releasedAfter } from "@/lib/hr/probation-rules";
import { isValidId } from "@/lib/ids";
import { getDb } from "@/lib/pg/client";
import { employees, hrLeaveLedger, hrLeaveTypes } from "@/lib/pg/schema";
import { withTransaction, type Executor, type Tx } from "@/lib/pg/transaction";
import { normalizeHrSettings } from "@/lib/settings/sections/hr";
import { getSettingsLean } from "@/lib/settings/settings-store";

/**
 * The leave ledger (docs/HRM_PLAN.md P20, §4.6): a balance is the sum of its
 * lines for one person, one leave type and one leave year, and nothing else
 * writes a line but `postLeaveEntries` (§7.1 rule 5). Each line has an
 * `entry_key`, so the same grant, the same request taken or cancelled, the
 * same rollover is never written twice whoever writes it first.
 *
 * `ensureLeaveGrants` posts what a year owes so far (the upfront grant, the
 * months accrued) and, once a year has ended, its carry-over and expiry. Every
 * balance read and every request calls it first, so balances are right even
 * on a server where the `hr-leave` job never runs; the job only does the same
 * work ahead of time.
 */

type SettingsLike = { general?: { timezone?: unknown } | null; hr?: unknown };

/** One line for the ledger. */
export interface LeaveEntry {
  employeeId: string;
  leaveTypeId: string;
  /** The first day of the leave year it belongs to. */
  leaveYear: string;
  /** Plus or minus, in half days; never zero. */
  days: number;
  kind: LeaveLedgerKind;
  entryKey: string;
  requestId?: string | null;
  payRunItemId?: string | null;
  note?: string | null;
  byUserId?: string | null;
  byName?: string | null;
}

/**
 * Writes ledger lines in the caller's transaction, each at most once: a line
 * whose `entry_key` is already there is skipped. Returns how many were new.
 */
export async function postLeaveEntries(tx: Tx, entries: readonly LeaveEntry[]): Promise<number> {
  const rows = entries.filter((entry) => entry.days !== 0);
  for (const entry of rows) {
    if (!Number.isFinite(entry.days) || Math.round(entry.days * 2) !== entry.days * 2) {
      throw new ValidationError("Leave is counted in half days");
    }
  }
  if (rows.length === 0) return 0;
  const inserted = await tx
    .insert(hrLeaveLedger)
    .values(
      rows.map((entry) => ({
        employeeId: entry.employeeId,
        leaveTypeId: entry.leaveTypeId,
        leaveYear: entry.leaveYear,
        days: entry.days,
        kind: entry.kind,
        entryKey: entry.entryKey.slice(0, 200),
        requestId: entry.requestId ?? null,
        payRunItemId: entry.payRunItemId ?? null,
        note: entry.note ?? null,
        byUserId: entry.byUserId ?? null,
        byName: entry.byName ?? null,
      })),
    )
    .onConflictDoNothing({ target: hrLeaveLedger.entryKey })
    .returning({ _id: hrLeaveLedger._id });
  return inserted.length;
}

/** One ledger line, at most once; true when it was new. */
export async function postLeaveEntry(tx: Tx, entry: LeaveEntry): Promise<boolean> {
  return (await postLeaveEntries(tx, [entry])) === 1;
}

/** Settings → HR → Leave: how leave years run. */
export function leaveYearRuleOf(settings: SettingsLike): LeaveYearRule {
  const hr = normalizeHrSettings(settings.hr);
  return { leaveYear: hr.leaveYear, startMonth: hr.leaveYearStartMonth };
}

/** Holds the people's rows until the transaction ends, so two writers of one balance take turns. */
export async function lockEmployees(tx: Tx, employeeIds: readonly string[]): Promise<void> {
  const ids = [...new Set(employeeIds)].sort();
  if (ids.length === 0) return;
  await tx.select({ _id: employees._id }).from(employees).where(inArray(employees._id, ids)).orderBy(asc(employees._id)).for("update");
}

/** A person as the ledger needs them. */
export interface LeavePerson extends Employment {
  _id: string;
  homeLocationId: string;
  workDays: number[];
  /** HRM2 §4.10: their probation, which may hold their grants (`leaveHeldByProbation`). */
  probationStatus?: ProbationStatus;
  confirmedOn?: string | null;
}

/** A leave type as the ledger needs it. */
export type LedgerLeaveType = LeaveTypeRule & { isActive: boolean; createdAt: Date };

async function peopleOf(executor: Executor, employeeIds: readonly string[]): Promise<LeavePerson[]> {
  const ids = [...new Set(employeeIds.filter(isValidId))];
  if (ids.length === 0) return [];
  return executor
    .select({
      _id: employees._id,
      homeLocationId: employees.homeLocationId,
      workDays: employees.workDays,
      hireDate: employees.hireDate,
      endDate: employees.endDate,
      probationStatus: employees.probationStatus,
      confirmedOn: employees.confirmedOn,
    })
    .from(employees)
    .where(inArray(employees._id, ids));
}

/** Every leave type, oldest first. */
export async function ledgerLeaveTypes(executor: Executor = getDb()): Promise<LedgerLeaveType[]> {
  return executor
    .select({
      id: hrLeaveTypes._id,
      yearlyDays: hrLeaveTypes.yearlyDays,
      accrual: hrLeaveTypes.accrual,
      carryOverMaxDays: hrLeaveTypes.carryOverMaxDays,
      allowNegative: hrLeaveTypes.allowNegative,
      isActive: hrLeaveTypes.isActive,
      createdAt: hrLeaveTypes.createdAt,
    })
    .from(hrLeaveTypes)
    .orderBy(asc(hrLeaveTypes.position), asc(hrLeaveTypes.createdAt));
}

/** Each person's "today", on their home branch's clock. */
export async function todayOf(people: readonly Pick<LeavePerson, "_id" | "homeLocationId">[], now: Date, settings: SettingsLike): Promise<Map<string, string>> {
  const zones = await branchTimeZones(
    people.map((person) => person.homeLocationId),
    settings,
  );
  return new Map(people.map((person) => [person._id, businessDay(now, zones.get(person.homeLocationId) ?? "UTC")]));
}

const sumKey = (employeeId: string, typeId: string, year: string) => `${employeeId}|${typeId}|${year}`;

/** The ledger's sum per person, type and year, for the given people and years. */
export async function yearSums(executor: Executor, employeeIds: readonly string[], years: readonly string[]): Promise<Map<string, number>> {
  const sums = new Map<string, number>();
  if (employeeIds.length === 0 || years.length === 0) return sums;
  const rows = await executor
    .select({
      employeeId: hrLeaveLedger.employeeId,
      leaveTypeId: hrLeaveLedger.leaveTypeId,
      leaveYear: hrLeaveLedger.leaveYear,
      days: sql<string>`sum(${hrLeaveLedger.days})`,
    })
    .from(hrLeaveLedger)
    .where(and(inArray(hrLeaveLedger.employeeId, [...new Set(employeeIds)]), inArray(hrLeaveLedger.leaveYear, [...new Set(years)])))
    .groupBy(hrLeaveLedger.employeeId, hrLeaveLedger.leaveTypeId, hrLeaveLedger.leaveYear);
  for (const row of rows) sums.set(sumKey(row.employeeId, row.leaveTypeId, row.leaveYear), Number(row.days));
  return sums;
}

/** The day a type was made, as a day: a year that ended before it owes nothing. */
const madeOn = (type: LedgerLeaveType) => type.createdAt.toISOString().slice(0, 10);

export interface EnsureLeaveGrantsOptions {
  /** A day in the leave year to settle; each person's today when left out. */
  day?: string;
  now?: Date;
  /** The caller's transaction; otherwise one of its own. */
  tx?: Tx;
  settings?: SettingsLike;
}

/**
 * Posts what the leave year of `day` owes each person so far, and closes the
 * year before it when that has ended: its grants made whole, then its
 * carry-over and expiry (P20). Writes nothing twice, so it is safe to call on
 * every read. Returns how many lines were new.
 */
export async function ensureLeaveGrants(employeeIds: string | readonly string[], options: EnsureLeaveGrantsOptions = {}): Promise<number> {
  const ids = typeof employeeIds === "string" ? [employeeIds] : employeeIds;
  if (ids.length === 0) return 0;
  const settings = options.settings ?? (await getSettingsLean());
  const work = async (tx: Tx) => {
    await lockEmployees(tx, ids);
    return postDueGrants(tx, await peopleOf(tx, ids), await ledgerLeaveTypes(tx), leaveYearRuleOf(settings), options, settings);
  };
  return options.tx ? work(options.tx) : withTransaction("hr.leave-grants", work);
}

async function postDueGrants(
  tx: Tx,
  allPeople: readonly LeavePerson[],
  allTypes: readonly LedgerLeaveType[],
  rule: LeaveYearRule,
  options: EnsureLeaveGrantsOptions,
  settings: SettingsLike,
): Promise<number> {
  const types = allTypes.filter((type) => type.isActive && isLimited(type));
  // HRM2 §4.10: with Settings → HR "Leave builds up during probation" off, nothing is granted while
  // someone is on probation (or failed it). Once confirmed, the next call posts all they earned
  // meanwhile: the grants are worked out from their first day, under the same entry keys.
  const hr = normalizeHrSettings(settings.hr);
  const people = allPeople.filter((person) => !leaveHeldByProbation(hr, { probationStatus: person.probationStatus ?? "none" }));
  if (people.length === 0 || types.length === 0) return 0;
  const todays = await todayOf(people, options.now ?? new Date(), settings);
  let posted = 0;

  // The year asked for, and the one before it when that has ended.
  const plans = people.map((person) => {
    const today = todays.get(person._id)!;
    const year = leaveYearOf(options.day ?? today, rule, person.hireDate);
    const previous = shiftLeaveYear(year, -1);
    return { person, today, year, previous, closePrevious: previous.end < today && person.hireDate <= previous.end };
  });

  // 1. The ended year's grants, made whole. Only a year leave was kept in:
  // one with no line at all (before HR was set up, or a type made later) is
  // left alone rather than granted and carried over after the fact.
  const used = await yearSums(
    tx,
    plans.filter((plan) => plan.closePrevious).map((plan) => plan.person._id),
    plans.filter((plan) => plan.closePrevious).map((plan) => plan.previous.start),
  );
  // A year probation held has no line either: confirmed after it began, it is granted after all.
  const keptIn = (plan: (typeof plans)[number], type: LedgerLeaveType) =>
    plan.closePrevious &&
    madeOn(type) <= plan.previous.end &&
    (used.has(sumKey(plan.person._id, type.id, plan.previous.start)) ||
      releasedAfter(hr, { probationStatus: plan.person.probationStatus ?? "none", confirmedOn: plan.person.confirmedOn ?? null }, plan.previous.start));
  const closing: LeaveEntry[] = [];
  for (const plan of plans) {
    for (const type of types) {
      if (!keptIn(plan, type)) continue;
      for (const due of dueGrants(plan.person._id, type, plan.previous, plan.person, plan.previous.end)) {
        closing.push({ employeeId: plan.person._id, leaveTypeId: type.id, leaveYear: plan.previous.start, days: due.days, kind: due.kind, entryKey: due.entryKey });
      }
    }
  }
  posted += await postLeaveEntries(tx, closing);

  // 2. Its carry-over and expiry, from what it ended with.
  const toClose = plans.filter((plan) => plan.closePrevious);
  if (toClose.length > 0) {
    const sums = await yearSums(
      tx,
      toClose.map((plan) => plan.person._id),
      toClose.map((plan) => plan.previous.start),
    );
    const rollovers: LeaveEntry[] = [];
    for (const plan of toClose) {
      for (const type of types) {
        if (!keptIn(plan, type)) continue;
        const balance = sums.get(sumKey(plan.person._id, type.id, plan.previous.start)) ?? 0;
        if (balance === 0) continue;
        const { carry, expire } = yearEndRollover(balance, type.carryOverMaxDays);
        const keys = rolloverKeys(plan.person._id, type.id, plan.previous, plan.year);
        const base = { employeeId: plan.person._id, leaveTypeId: type.id };
        rollovers.push(
          { ...base, leaveYear: plan.previous.start, days: -carry, kind: "carry_over", entryKey: keys.out },
          { ...base, leaveYear: plan.year.start, days: carry, kind: "carry_over", entryKey: keys.in },
          { ...base, leaveYear: plan.previous.start, days: -expire, kind: "expire", entryKey: keys.expire },
        );
      }
    }
    posted += await postLeaveEntries(tx, rollovers);
  }

  // 3. The year asked for, as far as today.
  const current: LeaveEntry[] = [];
  for (const plan of plans) {
    for (const type of types) {
      const asOf = plan.today < plan.year.end ? plan.today : plan.year.end;
      for (const due of dueGrants(plan.person._id, type, plan.year, plan.person, asOf)) {
        current.push({ employeeId: plan.person._id, leaveTypeId: type.id, leaveYear: plan.year.start, days: due.days, kind: due.kind, entryKey: due.entryKey });
      }
    }
  }
  posted += await postLeaveEntries(tx, current);
  return posted;
}

/** What is still to come for a request's year by its last day: the grants and accruals not posted yet. */
export async function stillToAccrue(executor: Executor, person: LeavePerson, type: LeaveTypeRule, year: LeaveYear, upTo: string): Promise<number> {
  const due = dueGrants(person._id, type, year, person, upTo < year.end ? upTo : year.end);
  if (due.length === 0) return 0;
  const posted = await executor
    .select({ entryKey: hrLeaveLedger.entryKey })
    .from(hrLeaveLedger)
    .where(inArray(hrLeaveLedger.entryKey, due.map((line) => line.entryKey)));
  const done = new Set(posted.map((row) => row.entryKey));
  return due.filter((line) => !done.has(line.entryKey)).reduce((sum, line) => sum + line.days, 0);
}

/** One person's ledger for one type and year, by kind of line. */
export interface LeaveYearFigures {
  balance: number;
  /** Granted and accrued. */
  granted: number;
  /** Carried in from the year before (or out, as a minus). */
  carried: number;
  /** Taken, less what cancellations gave back. */
  taken: number;
  adjusted: number;
  expired: number;
  encashed: number;
}

const EMPTY_FIGURES: LeaveYearFigures = { balance: 0, granted: 0, carried: 0, taken: 0, adjusted: 0, expired: 0, encashed: 0 };

/**
 * The figures of each person's leave year (the one `yearOf` names), per type.
 * Reads only: call `ensureLeaveGrants` first.
 */
export async function ledgerFigures(
  executor: Executor,
  rows: readonly { employeeId: string; leaveYear: string }[],
): Promise<Map<string, Map<string, LeaveYearFigures>>> {
  const result = new Map<string, Map<string, LeaveYearFigures>>();
  if (rows.length === 0) return result;
  const wanted = new Map(rows.map((row) => [row.employeeId, row.leaveYear]));
  const lines = await executor
    .select({
      employeeId: hrLeaveLedger.employeeId,
      leaveTypeId: hrLeaveLedger.leaveTypeId,
      leaveYear: hrLeaveLedger.leaveYear,
      kind: hrLeaveLedger.kind,
      days: sql<string>`sum(${hrLeaveLedger.days})`,
    })
    .from(hrLeaveLedger)
    .where(and(inArray(hrLeaveLedger.employeeId, [...wanted.keys()]), inArray(hrLeaveLedger.leaveYear, [...new Set(wanted.values())])))
    .groupBy(hrLeaveLedger.employeeId, hrLeaveLedger.leaveTypeId, hrLeaveLedger.leaveYear, hrLeaveLedger.kind);
  for (const line of lines) {
    if (wanted.get(line.employeeId) !== line.leaveYear) continue;
    const byType = result.get(line.employeeId) ?? new Map<string, LeaveYearFigures>();
    const figures = { ...(byType.get(line.leaveTypeId) ?? EMPTY_FIGURES) };
    const days = Number(line.days);
    figures.balance += days;
    if (line.kind === "grant" || line.kind === "accrual") figures.granted += days;
    else if (line.kind === "carry_over") figures.carried += days;
    else if (line.kind === "taken" || line.kind === "cancel") figures.taken -= days;
    else if (line.kind === "adjust") figures.adjusted += days;
    else if (line.kind === "expire") figures.expired -= days;
    else if (line.kind === "encash") figures.encashed -= days;
    byType.set(line.leaveTypeId, figures);
    result.set(line.employeeId, byType);
  }
  return result;
}

/** Empty figures, for a type nobody has a line of yet. */
export function emptyFigures(): LeaveYearFigures {
  return { ...EMPTY_FIGURES };
}

/** A person's row, read with the ledger's fields; null when there is none. */
export async function leavePerson(executor: Executor, employeeId: string): Promise<LeavePerson | null> {
  return (await peopleOf(executor, [employeeId]))[0] ?? null;
}

/** The people's rows the ledger reads, by id. */
export async function leavePeople(executor: Executor, employeeIds: readonly string[]): Promise<LeavePerson[]> {
  return peopleOf(executor, employeeIds);
}

/** The ids of every employee still employed, for the daily job. */
export async function activeEmployeeIds(executor: Executor = getDb()): Promise<string[]> {
  const rows = await executor.select({ _id: employees._id }).from(employees).where(eq(employees.status, "active")).orderBy(asc(employees._id));
  return rows.map((row) => row._id);
}
