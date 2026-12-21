import "server-only";

import { and, asc, desc, eq, ne, sql, type SQL } from "drizzle-orm";
import { AuthorizationError, ConflictError, NotFoundError, ValidationError } from "@/lib/api/errors";
import { hasPermission } from "@/lib/access/permissions";
import { audit } from "@/lib/audit";
import { actorValues, dayBetween } from "@/lib/accounting/books-db";
import { accountingContext } from "@/lib/accounting/accounting-context";
import type { AccountingActor, AccountingViewer } from "@/lib/accounting/accounting-actor";
import { checkCashCovers } from "@/lib/accounting/cash-guard";
import { getClosedThrough } from "@/lib/accounting/journal";
import { cashBranchOf, moneyAccountOptions, requireMoneyAccount, type MoneyAccountOption } from "@/lib/accounting/money-accounts";
import { accountLabels, documentInstant, isDuplicateKey, labelOf, type AccountLabel } from "@/lib/accounting/money-docs";
import { advanceBalance, advanceStatusOf } from "@/lib/accounting/payroll-postings";
import { postEmployeeAdvanceSafely } from "@/lib/accounting/post-events";
import { businessDay, dayEnd } from "@/lib/dates/business-time";
import { advanceRecordById, advanceRecordsOf, type EmployeeAdvanceRecord } from "@/lib/hr/advance-records";
import { ADVANCE_RECOVERY_MODES, ADVANCE_STATUSES, type AdvanceRecoveryMode, type AdvanceStatus } from "@/lib/hr/hr-values";
import { employeeInScope, loadPayEmployee } from "@/lib/hr/pay-access";
import { quantizeToCurrency } from "@/lib/intl/money";
import { isValidId } from "@/lib/ids";
import { getDb } from "@/lib/pg/client";
import { parseNumeric } from "@/lib/pg/numeric";
import { employeeAdvanceRecoveries, employeeAdvances, employees } from "@/lib/pg/schema";
import { withTransaction } from "@/lib/pg/transaction";
import { nextDocumentNumberFor } from "@/lib/settings/document-numbers";

/**
 * Advances to employees (docs/HRM_PLAN.md P27, §4.8): money given ahead of
 * pay, taken back from the next pay runs, repaid in cash, or written off.
 *
 *   given          Dr Employee advances (the employee) / Cr cash, bank or Cash in transit
 *   repaid in cash Dr the money account / Cr Employee advances
 *   written off    Dr Bad debts / Cr Employee advances
 *
 * A till's cash out for an advance already moved the drawer's cash to Cash in
 * transit (as today); the advance given "from Cash in transit" names the
 * employee. Money comes out of a cash account only as far as the books say it
 * holds (the cash guard). A pay run takes its recoveries (W2-B): `per_run` a
 * set amount each run, `next_run` all that is left, `manual` none.
 *
 * Never edited: a mistake is reversed with a reason (the mirror journal, dated
 * now; the original stays). An advance is reversed only while nothing is
 * recovered on it; a cash repayment or a write-off is reversed on its own, a
 * pay run's recovery only by voiding that pay run.
 *
 * Who: `hr.view_pay` sees advances; `hr.run_payroll` gives them and takes a
 * repayment; writing one off or reversing anything also needs
 * `accounting.reverse` (it undoes or gives up money in the books). Someone
 * bound to some branches sees the advances of the employees of their
 * branches. The activity log never carries the amounts (P34).
 */

const VIEW_PERMISSION = "hr.view_pay";
const RECORD_PERMISSION = "hr.run_payroll";
const REVERSE_PERMISSION = "accounting.reverse";
/** A list shows this many at most; the totals still count every one that matches. */
const LIST_LIMIT = 500;

export interface AdvanceRecoveryView {
  id: string;
  seq: number;
  source: "pay_run" | "cash" | "write_off";
  day: string;
  amount: number;
  account: AccountLabel | null;
  status: "posted" | "reversed";
  reversedAt: string | null;
  reversedBy: string | null;
  reversalReason: string | null;
  createdBy: string | null;
  can: { reverse: boolean };
}

export interface AdvanceView {
  id: string;
  number: string;
  employee: { id: string; code: string; name: string };
  day: string;
  amount: number;
  currency: string;
  account: AccountLabel;
  recovery: AdvanceRecoveryMode;
  perRunAmount: number | null;
  recovered: number;
  writtenOff: number;
  /** What is still owed (0 once reversed). */
  balance: number;
  status: AdvanceStatus;
  note: string | null;
  recoveries: AdvanceRecoveryView[];
  reversedAt: string | null;
  reversedBy: string | null;
  reversalReason: string | null;
  createdBy: string | null;
  can: { repay: boolean; writeOff: boolean; reverse: boolean };
}

export interface AdvanceList {
  items: AdvanceView[];
  /** Of every advance that matches and is not reversed (not only the ones shown). */
  totals: { given: number; recovered: number; writtenOff: number; balance: number; open: number };
  currency: string;
  truncated: boolean;
  canCreate: boolean;
}

export interface AdvanceFormOptions {
  employees: Array<{ id: string; code: string; name: string }>;
  moneyAccounts: MoneyAccountOption[];
  today: string;
  closedThrough: string | null;
  currency: string;
  /** Whether the person may take a cash account below zero (`accounting.journal`). */
  canOverdraw: boolean;
}

type Viewer = Pick<AccountingViewer, "permissions" | "scope">;

const can = (viewer: Pick<AccountingViewer, "permissions">, key: string) => hasPermission(viewer.permissions, key);
const canRecord = (viewer: Pick<AccountingViewer, "permissions">) => can(viewer, RECORD_PERMISSION);
const canReverse = (viewer: Pick<AccountingViewer, "permissions">) => canRecord(viewer) && can(viewer, REVERSE_PERMISSION);

function assertCanView(viewer: Pick<AccountingViewer, "permissions">): void {
  if (!can(viewer, VIEW_PERMISSION)) throw new AuthorizationError("You cannot see advances");
}

function assertCanRecord(actor: Pick<AccountingViewer, "permissions">): void {
  if (!canRecord(actor)) throw new AuthorizationError("You cannot give or take back advances");
}

function assertCanReverse(actor: Pick<AccountingViewer, "permissions">, what: string): void {
  if (!canReverse(actor)) throw new AuthorizationError(`You cannot ${what}`);
}

/** A day after the last closed period (as owner-loans' rule: a journal there would be moved past the close). */
async function assertOpenDay(day: string, field: string, timezone: string): Promise<void> {
  const closed = await getClosedThrough({ fresh: true });
  if (closed && dayEnd(day, timezone).getTime() <= closed.getTime()) {
    throw new ValidationError({ [field]: [`The books are closed through ${businessDay(closed, timezone)}: choose a later date`] });
  }
}

function actorColumns<P extends string>(prefix: P, actor: { userId: string; name: string }) {
  const { userId, name } = actorValues(actor);
  return { [`${prefix}UserId`]: userId, [`${prefix}Name`]: name } as Record<`${P}UserId` | `${P}Name`, string | null>;
}

const text = (value: string | null | undefined, max = 1000) => value?.trim().slice(0, max) || null;
const iso = (value: Date | null | undefined) => (value ? new Date(value).toISOString() : null);

function reasonOf(input: { reason?: unknown }): string {
  const reason = String(input.reason ?? "").trim().slice(0, 500);
  if (!reason) throw new ValidationError({ reason: ["Say why"] });
  return reason;
}

async function views(docs: EmployeeAdvanceRecord[], viewer: Viewer, currency: string): Promise<AdvanceView[]> {
  const accounts = await accountLabels(docs.flatMap((doc) => [doc.paidAccountId, ...doc.recoveries.map((recovery) => recovery.accountId)]));
  const recordable = canRecord(viewer);
  const reversible = canReverse(viewer);
  return docs.map((doc) => {
    const balance = advanceBalance(doc, currency);
    const live = doc.status !== "reversed";
    const hasLiveRecovery = doc.recoveries.some((recovery) => recovery.status === "posted");
    return {
      id: doc._id,
      number: doc.number,
      employee: { id: doc.employeeId, code: doc.employeeCode, name: doc.employeeName },
      day: doc.day,
      amount: doc.amount,
      currency,
      account: labelOf(accounts, doc.paidAccountId),
      recovery: doc.recovery,
      perRunAmount: doc.perRunAmount,
      recovered: doc.recovered,
      writtenOff: doc.writtenOff,
      balance,
      status: doc.status,
      note: doc.note ?? null,
      recoveries: [...doc.recoveries]
        .sort((a, b) => b.seq - a.seq)
        .map((recovery) => ({
          id: recovery._id,
          seq: recovery.seq,
          source: recovery.source,
          day: recovery.day,
          amount: recovery.amount,
          account: recovery.accountId ? labelOf(accounts, recovery.accountId) : null,
          status: recovery.status,
          reversedAt: iso(recovery.reversedAt),
          reversedBy: recovery.reversedByName,
          reversalReason: recovery.reversalReason,
          createdBy: recovery.byName,
          // A pay run's recovery comes undone only with its pay run.
          can: { reverse: recovery.status === "posted" && recovery.source !== "pay_run" && reversible },
        })),
      reversedAt: iso(doc.reversedAt),
      reversedBy: doc.reversedByName,
      reversalReason: doc.reversalReason,
      createdBy: doc.byName,
      can: {
        repay: live && balance > 0 && recordable,
        writeOff: live && balance > 0 && reversible,
        reverse: live && !hasLiveRecovery && reversible,
      },
    };
  });
}

async function advanceWhere(where: SQL, timezone: string): Promise<EmployeeAdvanceRecord | null> {
  const rows = await getDb().select().from(employeeAdvances).where(where).limit(1);
  return (await advanceRecordsOf(rows, timezone))[0] ?? null;
}

/** The advance when the viewer may see its employee; 404 otherwise. */
async function loadAdvance(id: string, viewer: Viewer, timezone: string): Promise<EmployeeAdvanceRecord> {
  const doc = isValidId(id) ? await advanceWhere(and(eq(employeeAdvances._id, id), employeeInScope(viewer.scope, employeeAdvances.employeeId))!, timezone) : null;
  if (!doc) throw new NotFoundError("Advance");
  return doc;
}

export interface AdvanceListQuery {
  from?: string;
  to?: string;
  status?: AdvanceStatus | "all";
  employeeId?: string;
}

export async function listAdvances(query: AdvanceListQuery, viewer: AccountingViewer): Promise<AdvanceList> {
  assertCanView(viewer);
  const { currency, timezone } = await accountingContext();
  const common: Array<SQL | undefined> = [employeeInScope(viewer.scope, employeeAdvances.employeeId), dayBetween(employeeAdvances.day, query.from, query.to)];
  if (query.employeeId && isValidId(query.employeeId)) common.push(eq(employeeAdvances.employeeId, query.employeeId));
  const conditions = [...common];
  if (query.status && query.status !== "all" && (ADVANCE_STATUSES as readonly string[]).includes(query.status)) conditions.push(eq(employeeAdvances.status, query.status));
  const db = getDb();
  const [rows, [sums]] = await Promise.all([
    db
      .select()
      .from(employeeAdvances)
      .where(and(...conditions))
      .orderBy(desc(employeeAdvances.day), desc(employeeAdvances.createdAt), desc(employeeAdvances._id))
      .limit(LIST_LIMIT + 1),
    db
      .select({
        given: sql<string | null>`sum(${employeeAdvances.amount})`,
        recovered: sql<string | null>`sum(${employeeAdvances.recovered})`,
        writtenOff: sql<string | null>`sum(${employeeAdvances.writtenOff})`,
        open: sql<string>`count(*) filter (where ${employeeAdvances.status} = 'open')`,
      })
      .from(employeeAdvances)
      .where(and(...common, ne(employeeAdvances.status, "reversed"))),
  ]);
  const docs = await advanceRecordsOf(rows.slice(0, LIST_LIMIT), timezone);
  const q = (value: number) => quantizeToCurrency(value, currency);
  const total = (value: string | null | undefined) => (value ? parseNumeric(value) : 0);
  const given = q(total(sums?.given));
  const recovered = q(total(sums?.recovered));
  const writtenOff = q(total(sums?.writtenOff));
  return {
    items: await views(docs, viewer, currency),
    totals: { given, recovered, writtenOff, balance: q(given - recovered - writtenOff), open: Number(sums?.open ?? 0) },
    currency,
    truncated: rows.length > LIST_LIMIT,
    canCreate: canRecord(viewer),
  };
}

export async function getAdvance(id: string, viewer: AccountingViewer): Promise<AdvanceView> {
  assertCanView(viewer);
  const { currency, timezone } = await accountingContext();
  return (await views([await loadAdvance(id, viewer, timezone)], viewer, currency))[0]!;
}

export interface GiveAdvanceInput {
  employeeId: string;
  amount: number;
  day?: string | null;
  accountId: string;
  recovery: AdvanceRecoveryMode;
  perRunAmount?: number | null;
  note?: string | null;
  /** Out of a cash account the books say is short: give it anyway (`accounting.journal`). */
  allowOverdraw?: boolean;
  requestKey?: string;
}

const RECOVERY_WORDS: Record<AdvanceRecoveryMode, string> = {
  next_run: "taken from the next pay run",
  per_run: "taken from each pay run in parts",
  manual: "taken back by hand",
};

export async function giveAdvance(input: GiveAdvanceInput, actor: AccountingActor, now = new Date()): Promise<AdvanceView> {
  assertCanRecord(actor);
  const { currency, timezone } = await accountingContext();
  if (input.requestKey) {
    const existing = await advanceWhere(eq(employeeAdvances.requestKey, input.requestKey), timezone);
    if (existing) return (await views([existing], actor, currency))[0]!;
  }
  const employee = await loadPayEmployee(input.employeeId, actor.scope);
  if (employee.status !== "active") throw new ValidationError({ employeeId: [`${employee.name}'s employment has ended`] });
  const amount = quantizeToCurrency(Number(input.amount), currency);
  if (!(amount > 0)) throw new ValidationError({ amount: ["Enter the amount"] });
  if (!(ADVANCE_RECOVERY_MODES as readonly string[]).includes(input.recovery)) throw new ValidationError({ recovery: ["Choose how it is taken back"] });
  let perRunAmount: number | null = null;
  if (input.recovery === "per_run") {
    perRunAmount = quantizeToCurrency(Number(input.perRunAmount), currency);
    if (!(perRunAmount > 0)) throw new ValidationError({ perRunAmount: ["Enter what each pay run takes back"] });
    if (perRunAmount > amount) throw new ValidationError({ perRunAmount: ["More than the advance itself"] });
  }
  const { day } = documentInstant(input.day, timezone, now);
  await assertOpenDay(day, "day", timezone);
  const account = await requireMoneyAccount(input.accountId, { scope: actor.scope, withTransit: true, field: "accountId" });
  // The advance sits at the branch whose cash paid it, else at the employee's home branch.
  const accountLocationId = (await cashBranchOf(account)) ?? employee.homeLocationId;
  // G2's rule: a cash account gives only what it holds. Cash in transit and banks pass.
  const cash = await checkCashCovers(account, amount, { permissions: actor.permissions, currency, allowOverdraw: input.allowOverdraw });
  const number = await nextDocumentNumberFor("employeeAdvance", { seedFrom: { column: employeeAdvances.number } });
  let savedId: string;
  try {
    const [row] = await getDb()
      .insert(employeeAdvances)
      .values({
        number,
        employeeId: employee._id,
        day,
        amount,
        paidAccountId: account._id,
        accountLocationId,
        recovery: input.recovery,
        perRunAmount,
        note: text(input.note),
        ...actorColumns("by", actor),
        requestKey: input.requestKey ?? null,
      })
      .returning({ _id: employeeAdvances._id });
    savedId = row!._id;
  } catch (error) {
    if (input.requestKey && isDuplicateKey(error)) {
      const winner = await advanceWhere(eq(employeeAdvances.requestKey, input.requestKey), timezone);
      if (winner) return (await views([winner], actor, currency))[0]!;
    }
    throw error;
  }
  // accounting: employee_advance (given: Dr employee_advances / Cr the money account)
  await postEmployeeAdvanceSafely(savedId);
  const saved = (await advanceRecordById(savedId, timezone))!;
  // P34: no amounts in the activity log.
  await audit(actor.audit, {
    action: "CREATE",
    resource: "employeeAdvance",
    resourceId: saved._id,
    resourceName: saved.number,
    changes: {
      summary: `Advance ${saved.number} given to ${employee.name} (${employee.code}) from ${account.code} ${account.name}, ${RECOVERY_WORDS[input.recovery]}${
        cash ? "; given anyway, the cash below zero" : ""
      }`,
      after: { employee: employee.code, day, recovery: input.recovery, account: account.code },
    },
  });
  return (await views([saved], actor, currency))[0]!;
}

export interface RepayAdvanceInput {
  amount: number;
  day?: string | null;
  accountId: string;
  requestKey?: string;
}

interface RecoveryWrite {
  source: "cash" | "write_off";
  amount: number;
  day: string;
  accountId: string | null;
  accountLocationId: string | null;
  requestKey?: string;
}

/**
 * Writes one recovery in a unit: the advance as it was read (no recovery
 * meanwhile, `repayment_seq`), still not reversed, with enough left; then the
 * recovery. False when the advance changed meanwhile.
 */
async function writeRecovery(advance: EmployeeAdvanceRecord, write: RecoveryWrite, actor: AccountingActor, currency: string): Promise<boolean> {
  const recovered = write.source === "cash" ? write.amount : 0;
  const writtenOff = write.source === "write_off" ? write.amount : 0;
  const status = advanceStatusOf({ amount: advance.amount, recovered: advance.recovered + recovered, writtenOff: advance.writtenOff + writtenOff, status: advance.status }, currency);
  return withTransaction("hr.advance.recovery", async (tx) => {
    const [row] = await tx
      .update(employeeAdvances)
      .set({
        recovered: sql`${employeeAdvances.recovered} + ${recovered}`,
        writtenOff: sql`${employeeAdvances.writtenOff} + ${writtenOff}`,
        repaymentSeq: sql`${employeeAdvances.repaymentSeq} + 1`,
        status,
      })
      .where(
        and(
          eq(employeeAdvances._id, advance._id),
          ne(employeeAdvances.status, "reversed"),
          eq(employeeAdvances.repaymentSeq, advance.repaymentSeq),
          sql`${employeeAdvances.recovered} + ${employeeAdvances.writtenOff} <= ${advance.amount - write.amount + 1e-9}`,
        ),
      )
      .returning({ id: employeeAdvances._id });
    if (!row) return false;
    await tx.insert(employeeAdvanceRecoveries).values({
      advanceId: advance._id,
      seq: advance.repaymentSeq + 1,
      source: write.source,
      amount: write.amount,
      day: write.day,
      accountId: write.accountId,
      accountLocationId: write.accountLocationId,
      ...actorColumns("by", actor),
      requestKey: write.requestKey ?? null,
    });
    return true;
  });
}

/** After a recovery that did not land: the same request answered again, else a conflict. */
async function afterLostRecovery(advanceId: string, requestKey: string | undefined, actor: AccountingActor, currency: string, timezone: string): Promise<AdvanceView> {
  const fresh = await advanceRecordById(advanceId, timezone);
  if (fresh && requestKey && fresh.recoveries.some((entry) => entry.requestKey === requestKey)) return (await views([fresh], actor, currency))[0]!;
  throw new ConflictError("This advance changed meanwhile: reload it and try again");
}

function recoveryDay(advance: EmployeeAdvanceRecord, dayInput: string | null | undefined, timezone: string, now: Date): string {
  const { day } = documentInstant(dayInput, timezone, now);
  if (day < advance.day) throw new ValidationError({ day: [`The advance was given on ${advance.day}: choose that day or later`] });
  return day;
}

export async function repayAdvance(id: string, input: RepayAdvanceInput, actor: AccountingActor, now = new Date()): Promise<AdvanceView> {
  assertCanRecord(actor);
  const { currency, timezone } = await accountingContext();
  const advance = await loadAdvance(id, actor, timezone);
  if (input.requestKey && advance.recoveries.some((entry) => entry.requestKey === input.requestKey)) return (await views([advance], actor, currency))[0]!;
  if (advance.status === "reversed") throw new ConflictError("This advance is reversed");
  const amount = quantizeToCurrency(Number(input.amount), currency);
  if (!(amount > 0)) throw new ValidationError({ amount: ["Enter what was paid back"] });
  const balance = advanceBalance(advance, currency);
  if (amount > balance) throw new ValidationError({ amount: [`Only ${balance} ${currency} is left on ${advance.number}`] });
  const day = recoveryDay(advance, input.day, timezone, now);
  await assertOpenDay(day, "day", timezone);
  // Paid back into cash or a bank (never Cash in transit: that is the till's).
  const account = await requireMoneyAccount(input.accountId, { scope: actor.scope, field: "accountId" });
  const accountLocationId = (await cashBranchOf(account)) ?? advance.accountLocationId;
  const landed = await writeRecovery(advance, { source: "cash", amount, day, accountId: account._id, accountLocationId, requestKey: input.requestKey }, actor, currency);
  if (!landed) return afterLostRecovery(advance._id, input.requestKey, actor, currency, timezone);
  // accounting: employee_advance (repaid: Dr the money account / Cr employee_advances)
  await postEmployeeAdvanceSafely(advance._id);
  const saved = (await advanceRecordById(advance._id, timezone))!;
  await audit(actor.audit, {
    action: "UPDATE",
    resource: "employeeAdvance",
    resourceId: saved._id,
    resourceName: saved.number,
    changes: {
      summary: `${saved.employeeName} paid back part of advance ${saved.number} in cash, into ${account.code} ${account.name}`,
      before: { status: advance.status },
      after: { status: saved.status, recovery: saved.repaymentSeq },
    },
  });
  return (await views([saved], actor, currency))[0]!;
}

export interface WriteOffAdvanceInput {
  /** What is given up; empty is all that is left. */
  amount?: number | null;
  day?: string | null;
  reason: string;
  requestKey?: string;
}

export async function writeOffAdvance(id: string, input: WriteOffAdvanceInput, actor: AccountingActor, now = new Date()): Promise<AdvanceView> {
  assertCanReverse(actor, "write advances off");
  const reason = reasonOf(input);
  const { currency, timezone } = await accountingContext();
  const advance = await loadAdvance(id, actor, timezone);
  if (input.requestKey && advance.recoveries.some((entry) => entry.requestKey === input.requestKey)) return (await views([advance], actor, currency))[0]!;
  if (advance.status === "reversed") throw new ConflictError("This advance is reversed");
  const balance = advanceBalance(advance, currency);
  if (!(balance > 0)) throw new ConflictError("Nothing is left on this advance");
  const amount = input.amount === null || input.amount === undefined ? balance : quantizeToCurrency(Number(input.amount), currency);
  if (!(amount > 0)) throw new ValidationError({ amount: ["Enter what is written off"] });
  if (amount > balance) throw new ValidationError({ amount: [`Only ${balance} ${currency} is left on ${advance.number}`] });
  const day = recoveryDay(advance, input.day, timezone, now);
  await assertOpenDay(day, "day", timezone);
  const landed = await writeRecovery(advance, { source: "write_off", amount, day, accountId: null, accountLocationId: null, requestKey: input.requestKey }, actor, currency);
  if (!landed) return afterLostRecovery(advance._id, input.requestKey, actor, currency, timezone);
  // accounting: employee_advance (written off: Dr bad_debts / Cr employee_advances)
  await postEmployeeAdvanceSafely(advance._id);
  const saved = (await advanceRecordById(advance._id, timezone))!;
  await audit(actor.audit, {
    action: "UPDATE",
    resource: "employeeAdvance",
    resourceId: saved._id,
    resourceName: saved.number,
    changes: {
      summary: `${amount === balance ? "Wrote off what was left of" : "Wrote off part of"} advance ${saved.number} (${saved.employeeName}): ${reason}`,
      before: { status: advance.status },
      after: { status: saved.status },
    },
  });
  return (await views([saved], actor, currency))[0]!;
}

export async function reverseAdvance(id: string, input: { reason: string }, actor: AccountingActor): Promise<AdvanceView> {
  assertCanReverse(actor, "reverse advances");
  const reason = reasonOf(input);
  const { currency, timezone } = await accountingContext();
  const advance = await loadAdvance(id, actor, timezone);
  if (advance.status === "reversed") return (await views([advance], actor, currency))[0]!;
  if (advance.recoveries.some((recovery) => recovery.status === "posted")) {
    throw new ConflictError("Something is already taken back on this advance: reverse the repayments and write-offs first (a pay run's, by voiding that pay run)");
  }
  const [row] = await getDb()
    .update(employeeAdvances)
    .set({ status: "reversed", reversedAt: new Date(), ...actorColumns("reversedBy", actor), reversalReason: reason })
    .where(
      and(
        eq(employeeAdvances._id, advance._id),
        ne(employeeAdvances.status, "reversed"),
        sql`not exists (select 1 from ${employeeAdvanceRecoveries} where ${employeeAdvanceRecoveries.advanceId} = ${employeeAdvances._id} and ${employeeAdvanceRecoveries.status} = 'posted')`,
      ),
    )
    .returning({ id: employeeAdvances._id });
  if (!row) throw new ConflictError("This advance changed meanwhile: reload it");
  // accounting: employee_advance (given, reversed: its mirror, dated now)
  await postEmployeeAdvanceSafely(advance._id);
  const saved = (await advanceRecordById(advance._id, timezone))!;
  await audit(actor.audit, {
    action: "STATUS_CHANGE",
    resource: "employeeAdvance",
    resourceId: saved._id,
    resourceName: saved.number,
    changes: { before: { status: advance.status }, after: { status: "reversed" }, summary: `Reversed advance ${saved.number} (${saved.employeeName}): ${reason}` },
  });
  return (await views([saved], actor, currency))[0]!;
}

export async function reverseAdvanceRecovery(id: string, recoveryId: string, input: { reason: string }, actor: AccountingActor): Promise<AdvanceView> {
  assertCanReverse(actor, "reverse repayments or write-offs");
  const reason = reasonOf(input);
  const { currency, timezone } = await accountingContext();
  const advance = await loadAdvance(id, actor, timezone);
  const recovery = advance.recoveries.find((entry) => entry._id === recoveryId);
  if (!recovery) throw new NotFoundError("Repayment");
  if (recovery.status === "reversed") return (await views([advance], actor, currency))[0]!;
  if (recovery.source === "pay_run") throw new ConflictError("A pay run took this back: void that pay run to undo it");
  const undone = await withTransaction("hr.advance.recovery.reverse", async (tx) => {
    const [row] = await tx
      .update(employeeAdvanceRecoveries)
      .set({ status: "reversed", reversedAt: new Date(), ...actorColumns("reversedBy", actor), reversalReason: reason })
      .where(and(eq(employeeAdvanceRecoveries._id, recovery._id), eq(employeeAdvanceRecoveries.advanceId, advance._id), eq(employeeAdvanceRecoveries.status, "posted")))
      .returning({ id: employeeAdvanceRecoveries._id });
    if (!row) return false;
    const recovered = recovery.source === "cash" ? recovery.amount : 0;
    const writtenOff = recovery.source === "write_off" ? recovery.amount : 0;
    await tx
      .update(employeeAdvances)
      .set({
        recovered: sql`${employeeAdvances.recovered} - ${recovered}`,
        writtenOff: sql`${employeeAdvances.writtenOff} - ${writtenOff}`,
        // A recovery written meanwhile read the old figures: its compare-and-set fails and it is tried again.
        repaymentSeq: sql`${employeeAdvances.repaymentSeq} + 1`,
        // Something is owed again; a reversed advance has no recovery left to undo.
        status: sql`case when ${employeeAdvances.status} = 'reversed' then 'reversed' else 'open' end`,
      })
      .where(eq(employeeAdvances._id, advance._id));
    return true;
  });
  if (!undone) throw new ConflictError("This was reversed meanwhile");
  // accounting: employee_advance (the recovery's mirror, dated now)
  await postEmployeeAdvanceSafely(advance._id);
  const saved = (await advanceRecordById(advance._id, timezone))!;
  await audit(actor.audit, {
    action: "STATUS_CHANGE",
    resource: "employeeAdvance",
    resourceId: saved._id,
    resourceName: saved.number,
    changes: {
      before: { recovery: recovery.seq, status: "posted" },
      after: { recovery: recovery.seq, status: "reversed" },
      summary: `Reversed ${recovery.source === "cash" ? "repayment" : "write-off"} ${recovery.seq} of advance ${saved.number} (${saved.employeeName}): ${reason}`,
    },
  });
  return (await views([saved], actor, currency))[0]!;
}

/** What the give-an-advance form offers: the viewer's employees still employed, the money accounts with Cash in transit, today and the last closed day. */
export async function advanceFormOptions(viewer: AccountingViewer, now = new Date()): Promise<AdvanceFormOptions> {
  assertCanView(viewer);
  const { currency, timezone } = await accountingContext();
  const [people, moneyAccounts, closedThrough] = await Promise.all([
    getDb()
      .select({ id: employees._id, code: employees.code, name: employees.name })
      .from(employees)
      .where(and(eq(employees.status, "active"), employeeInScope(viewer.scope)))
      .orderBy(asc(employees.name), asc(employees.code)),
    moneyAccountOptions({ scope: viewer.scope, withTransit: true }),
    getClosedThrough(),
  ]);
  return {
    employees: people,
    moneyAccounts,
    today: businessDay(now, timezone),
    closedThrough: closedThrough ? businessDay(closedThrough, timezone) : null,
    currency,
    canOverdraw: can(viewer, "accounting.journal"),
  };
}

