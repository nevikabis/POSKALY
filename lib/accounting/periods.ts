import "server-only";

import { and, asc, count, desc, eq, gte, lte, ne } from "drizzle-orm";
import { ConflictError, isUniqueViolation, NotFoundError, ValidationError } from "@/lib/api/errors";
import type { LocationScope } from "@/lib/access/scope";
import { auditCreate, auditUpdate, type AuditContext } from "@/lib/audit";
import { quantizeToCurrency } from "@/lib/intl/money";
import {
  addMonths,
  businessDay,
  businessMonth,
  isMonth,
  monthBounds,
  monthDays,
} from "@/lib/dates/business-time";
import { getDb } from "@/lib/pg/client";
import { accountingRecoveries, fiscalPeriods, journals, type FiscalPeriodSnapshot } from "@/lib/pg/schema";
import { accountingContext } from "@/lib/accounting/accounting-context";
import { actorValues, dayBetween } from "@/lib/accounting/books-db";
import { fiscalPeriodRecordOf, type FiscalPeriodRecord } from "@/lib/accounting/books-records";
import { invalidateClosedPeriodCache, type JournalActor } from "@/lib/accounting/journal";
import { reconcileAccounting } from "@/lib/accounting/reconcile";
import { ALL_BRANCHES, trialBalance } from "@/lib/accounting/trial-balance";

/**
 * Fiscal periods: closing a business month (PLAN §4.7).
 *
 * Closing month M closes everything up to M's last instant: from then on a
 * journal dated on or before it is posted on the first instant of the open
 * period instead (`applyPeriodClose`), carrying M's label. Nothing already
 * posted is touched. The close keeps a snapshot: the trial balance as of
 * M's end and M's own income, expenses and net.
 *
 * Only a finished month can be closed, and only one after the last close.
 * Only the latest close can be reopened; journals it redirected meanwhile
 * stay where they landed (they are history now).
 *
 * The line goes down before the snapshot is read (G2): a journal posted while
 * the month is being closed is either in the snapshot or in the open period,
 * never in the month behind its back. Two months closed at the same moment
 * cannot both stand (G3).
 */

/** How long a close waits, after drawing its line, for postings already under way to land. */
const CLOSE_SETTLE_MS = 1_000;
/** Reads of the snapshot before the month is taken as it stands. */
const SNAPSHOT_READS = 3;
/** How long the checks before a close may read the month's documents. */
const CLOSE_CHECK_BUDGET_MS = 20_000;

const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

export interface PeriodActor extends JournalActor {
  audit?: AuditContext;
}

/** The months that can be closed now, newest first (three years back). */
export function closableMonths(now: Date, timezone: string, closedThrough: string | null, count = 36): string[] {
  const current = businessMonth(now, timezone);
  const out: string[] = [];
  for (let i = 1; i <= count; i += 1) {
    const month = addMonths(current, -i);
    if (closedThrough && month <= closedThrough) break;
    out.push(month);
  }
  return out;
}

export async function latestClosedPeriod(): Promise<FiscalPeriodRecord | null> {
  const [row] = await getDb()
    .select()
    .from(fiscalPeriods)
    .where(eq(fiscalPeriods.status, "closed"))
    .orderBy(desc(fiscalPeriods.to))
    .limit(1);
  return row ? fiscalPeriodRecordOf(row) : null;
}

export async function listFiscalPeriods(): Promise<FiscalPeriodRecord[]> {
  const rows = await getDb()
    .select()
    .from(fiscalPeriods)
    .orderBy(desc(fiscalPeriods.to), desc(fiscalPeriods.createdAt))
    .limit(500);
  return rows.map(fiscalPeriodRecordOf);
}

/** Who reopened it, as the row's two columns. */
function reopenedByOf(actor: JournalActor) {
  const { userId, name } = actorValues(actor);
  return { reopenedByUserId: userId, reopenedByName: name };
}

/** The journals dated through `lastDay`, from `fromDay` when given. */
async function journalCount(fromDay: string | null, lastDay: string): Promise<number> {
  const [row] = await getDb().select({ total: count() }).from(journals).where(dayBetween(journals.day, fromDay, lastDay));
  return row?.total ?? 0;
}

/** What the books say about a month: its own result since `fromDay`, and the trial balance at its end. */
async function readSnapshot(fromDay: string, lastDay: string, currency: string): Promise<FiscalPeriodSnapshot> {
  const asOf = await trialBalance(ALL_BRANCHES, { asOf: lastDay });
  const activity = await trialBalance(ALL_BRANCHES, { from: fromDay, asOf: lastDay });
  const income = activity.rows.filter((row) => row.type === "income").reduce((sum, row) => sum + row.balance, 0);
  const expenses = activity.rows.filter((row) => row.type === "expense").reduce((sum, row) => sum + row.balance, 0);
  return {
    currency,
    income: quantizeToCurrency(income, currency),
    expenses: quantizeToCurrency(expenses, currency),
    net: quantizeToCurrency(income - expenses, currency),
    journals: await journalCount(fromDay, lastDay),
    totalDebit: asOf.totals.debit,
    totalCredit: asOf.totals.credit,
    accounts: asOf.rows.map((row) => ({
      accountId: row.accountId,
      code: row.code,
      name: row.name,
      type: row.type,
      debit: row.debit,
      credit: row.credit,
      balance: row.balance,
    })),
  };
}

/**
 * The snapshot once the month has stopped moving: read again while a journal
 * landed on or before its last day during the read (a posting that was under
 * way when the line went down). Journals are never edited or deleted, so an
 * unchanged count is an unchanged month. One still moving after the last read
 * is taken as it stands; the books check names the month if it moves later.
 */
async function settledSnapshot(fromDay: string, lastDay: string, currency: string): Promise<FiscalPeriodSnapshot> {
  let snapshot: FiscalPeriodSnapshot | null = null;
  for (let read = 0; read < SNAPSHOT_READS; read += 1) {
    const before = await journalCount(null, lastDay);
    snapshot = await readSnapshot(fromDay, lastDay, currency);
    if ((await journalCount(null, lastDay)) === before) break;
  }
  return snapshot!;
}

/** A close that did not finish: reopened, for the record. Journals it moved meanwhile stay where they landed. */
async function abandonClose(row: Pick<FiscalPeriodRecord, "_id" | "label">, actor: PeriodActor): Promise<void> {
  await getDb()
    .update(fiscalPeriods)
    .set({ status: "reopened", reopenedAt: new Date(), ...reopenedByOf(actor) })
    .where(and(eq(fiscalPeriods._id, row._id), eq(fiscalPeriods.status, "closed")))
    .catch((error: unknown) => console.error("Accounting: could not reopen an unfinished close", row.label, error));
  invalidateClosedPeriodCache();
}

/** The rules every close keeps: a month, that has ended, after the last close. */
async function closableMonth(month: string, now: Date) {
  if (!isMonth(month)) throw new ValidationError({ month: ["Choose a month as YYYY-MM"] });
  const ctx = await accountingContext();
  const bounds = monthBounds(month, ctx.timezone);
  if (bounds.to.getTime() >= now.getTime()) {
    throw new ValidationError({ month: ["Only a month that has ended can be closed"] });
  }
  const latest = await latestClosedPeriod();
  if (latest && latest.label >= month) {
    throw new ConflictError(`The books are already closed through ${latest.label}`);
  }
  return { ctx, bounds, latest };
}

export type CloseCheckKind = "recoveries" | "missing" | "unchecked" | "unbalanced";

export interface CloseCheck {
  kind: CloseCheckKind;
  count?: number;
}

/**
 * What would leave a month short if it were closed now (G5). Anything posted
 * for it after the close lands in the next open month, so these are fixed
 * first, or the month is closed anyway with a reason:
 *
 * - `recoveries`: postings that failed and wait to be tried again (any
 *   month's: a row does not say which month its document is in);
 * - `missing`: documents dated since the last close, up to the month's end,
 *   whose journal is not on the books or cannot be posted (the reconcile's
 *   dry run over those days);
 * - `unchecked`: that dry run stopped on its time limit before the end;
 * - `unbalanced`: the trial balance at the month's end does not balance.
 *
 * Reads only: nothing is posted.
 */
export async function closeChecks(
  month: string,
  { now = new Date(), budgetMs = CLOSE_CHECK_BUDGET_MS }: { now?: Date; budgetMs?: number } = {},
): Promise<CloseCheck[]> {
  const { ctx, latest } = await closableMonth(month, now);
  const fromDay = latest ? businessDay(new Date(latest.to.getTime() + 1), ctx.timezone) : null;
  const lastDay = monthDays(month).last;
  const [recoveries, report, asOf] = await Promise.all([
    getDb()
      .select({ total: count() })
      .from(accountingRecoveries)
      .then(([row]) => row?.total ?? 0),
    reconcileAccounting({ dryRun: true, fromDay, toDay: lastDay, budgetMs }),
    trialBalance(ALL_BRANCHES, { asOf: lastDay }),
  ]);
  const missing = Object.values(report.kinds).reduce((sum, kind) => sum + kind.missing + kind.failed.length, 0);
  const checks: CloseCheck[] = [];
  if (recoveries > 0) checks.push({ kind: "recoveries", count: recoveries });
  if (missing > 0) checks.push({ kind: "missing", count: missing });
  if (report.stoppedEarly) checks.push({ kind: "unchecked" });
  if (!asOf.balanced) checks.push({ kind: "unbalanced" });
  return checks;
}

/** A close refused by its checks: they travel with it, for the screen to name. */
export class CloseChecksError extends ConflictError {
  constructor(readonly checks: CloseCheck[]) {
    super("Some of the month is not on the books yet: fix it first, or close the month anyway with a reason", { checks });
    this.code = "CLOSE_CHECKS";
  }
}

/**
 * The close as a person asks for it (the screen, the API): the checks first.
 * With any, the month closes only `closeAnyway`, with a reason in the note,
 * and the audit keeps what was waived.
 */
export async function closeFiscalPeriodChecked(
  month: string,
  actor: PeriodActor,
  { note, closeAnyway = false, now = new Date() }: { note?: string | null; closeAnyway?: boolean; now?: Date } = {},
): Promise<FiscalPeriodRecord> {
  const checks = await closeChecks(month, { now });
  if (checks.length > 0) {
    if (!closeAnyway) throw new CloseChecksError(checks);
    if (!note?.trim()) throw new ValidationError({ note: ["Say why the month is closed anyway"] });
  }
  return closeFiscalPeriod(month, actor, { note, now, waived: checks });
}

export async function closeFiscalPeriod(
  month: string,
  actor: PeriodActor,
  {
    note,
    now = new Date(),
    settleMs = CLOSE_SETTLE_MS,
    waived = [],
  }: { note?: string | null; now?: Date; settleMs?: number; waived?: CloseCheck[] } = {},
): Promise<FiscalPeriodRecord> {
  const { ctx, bounds, latest } = await closableMonth(month, now);
  const db = getDb();

  // The close covers everything since the last one, so the rows tile time.
  const [first] = await db.select({ date: journals.date }).from(journals).orderBy(asc(journals.date)).limit(1);
  const from = latest
    ? new Date(latest.to.getTime() + 1)
    : new Date(Math.min(bounds.from.getTime(), first?.date.getTime() ?? bounds.from.getTime()));
  const fromDay = businessDay(from, ctx.timezone);
  const lastDay = monthDays(month).last;

  // 1. The line goes down first: from here on, a journal dated on or before the month's end lands
  //    in the open period. The figures follow once the month has stopped moving.
  let row: FiscalPeriodRecord;
  try {
    const closedBy = actorValues(actor);
    const [created] = await db
      .insert(fiscalPeriods)
      .values({
        label: month,
        from,
        to: bounds.to,
        timezone: ctx.timezone,
        status: "closed",
        closedAt: now,
        closedByUserId: closedBy.userId,
        closedByName: closedBy.name,
        note: note?.trim() || null,
        // Only the currency until the figures are read (3. below), as the MongoDB row held.
        snapshot: { currency: ctx.currency } as FiscalPeriodSnapshot,
        snapshotPending: true,
      })
      .returning();
    row = fiscalPeriodRecordOf(created!);
  } catch (error) {
    if (isUniqueViolation(error)) throw new ConflictError(`${month} is already closed`);
    throw error;
  }
  invalidateClosedPeriodCache();

  // 2. Two months closed at the same moment start from the same last close, so each would cover
  //    the other's days. Whichever sees the other gives way; both may, and are tried again.
  const [overlapping] = await db
    .select({ id: fiscalPeriods._id })
    .from(fiscalPeriods)
    .where(and(ne(fiscalPeriods._id, row._id), eq(fiscalPeriods.status, "closed"), lte(fiscalPeriods.from, row.to), gte(fiscalPeriods.to, row.from)))
    .limit(1);
  if (overlapping) {
    await abandonClose(row, actor);
    throw new ConflictError("Another month was being closed at the same moment: refresh the page and try again");
  }

  // 3. A posting that read the closes just before the line went down lands now; then the snapshot.
  let snapshot: FiscalPeriodSnapshot;
  try {
    if (settleMs > 0) await sleep(settleMs);
    snapshot = await settledSnapshot(fromDay, lastDay, ctx.currency);
  } catch (error) {
    await abandonClose(row, actor);
    throw error;
  }

  const [updated] = await db
    .update(fiscalPeriods)
    .set({ snapshot, snapshotPending: false })
    .where(and(eq(fiscalPeriods._id, row._id), eq(fiscalPeriods.status, "closed")))
    .returning();
  if (!updated) throw new ConflictError(`${month} was reopened while it was being closed`);
  const closed = fiscalPeriodRecordOf(updated);
  if (actor.audit) {
    await auditCreate(actor.audit, "fiscalPeriod", closed._id, {
      label: month,
      net: closed.snapshot.net,
      journals: closed.snapshot.journals,
      ...(waived.length > 0 ? { closedAnyway: waived } : {}),
    }, month);
  }
  return closed;
}

/** Reopens the latest close. Journals redirected by it stay where they landed. */
export async function reopenLatestFiscalPeriod(
  label: string,
  actor: PeriodActor,
  { now = new Date() }: { now?: Date } = {},
): Promise<FiscalPeriodRecord> {
  const latest = await latestClosedPeriod();
  if (!latest) throw new NotFoundError("Closed period");
  if (latest.label !== label) {
    throw new ConflictError(`Only the latest closed period (${latest.label}) can be reopened`);
  }
  const [row] = await getDb()
    .update(fiscalPeriods)
    .set({ status: "reopened", reopenedAt: now, ...reopenedByOf(actor) })
    .where(and(eq(fiscalPeriods._id, latest._id), eq(fiscalPeriods.status, "closed")))
    .returning();
  if (!row) throw new ConflictError(`${label} was reopened meanwhile`);
  const updated = fiscalPeriodRecordOf(row);
  invalidateClosedPeriodCache();
  if (actor.audit) {
    await auditUpdate(actor.audit, "fiscalPeriod", updated._id, { status: "closed" }, { status: "reopened" }, label);
  }
  return updated;
}

export type FiscalPeriodView = Omit<FiscalPeriodRecord, "snapshot"> & { snapshot: FiscalPeriodSnapshot | null };

/**
 * The closes as a viewer may read them: a close's snapshot is the whole
 * business's trial balance and result, so a viewer limited to some branches
 * gets the dates and who closed it, never the figures. A snapshot not yet
 * recorded is no figure either.
 */
export function periodsFor(periods: FiscalPeriodRecord[], scope: LocationScope): FiscalPeriodView[] {
  return periods.map((period) => (scope.locationIds === null && !period.snapshotPending ? period : { ...period, snapshot: null }));
}
