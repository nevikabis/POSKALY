import "server-only";

import { asc, eq, inArray } from "drizzle-orm";
import type { PayRunLike, PayRunPaymentLike, PayrollLiabilityPaymentLike } from "@/lib/accounting/payroll-postings";
import { dayEnd } from "@/lib/dates/business-time";
import { instantOfDay } from "@/lib/hr/advance-records";
import { isValidId } from "@/lib/ids";
import { getDb } from "@/lib/pg/client";
import { payRunItems, payRunLines, payRunPayments, payRuns, payrollLiabilityPayments } from "@/lib/pg/schema";
import type { Executor } from "@/lib/pg/transaction";

/**
 * Pay runs as read from the database (docs/HRM_PLAN.md §4.7): a run with its
 * lines and their payslip lines, a payment with the line it paid, a payment
 * of the payroll deductions. What lib/hr/pay-runs.ts shows and what the
 * `pay_run`, `pay_run_payment` and `payroll_liability_payment` accounting
 * events post from; apart from the services so the events
 * (lib/accounting/post-events.ts) read them without importing what calls them.
 */

export type PayRunRow = typeof payRuns.$inferSelect;
export type PayRunLineRow = typeof payRunLines.$inferSelect;
export type PayRunItemRow = typeof payRunItems.$inferSelect;
export type PayRunPaymentRow = typeof payRunPayments.$inferSelect;
export type PayrollLiabilityPaymentRow = typeof payrollLiabilityPayments.$inferSelect;

export interface PayRunLineRecord extends PayRunLineRow {
  items: PayRunItemRow[];
}

export interface PayRunRecord extends PayRunRow {
  /** When its journals are dated (`payRunPostedAt`). */
  postedAt: Date;
  lines: PayRunLineRecord[];
  payments: PayRunPaymentRow[];
}

/** A record is what the posting rules read (checked here, where both shapes are known). */
export const asPayRunLike = (record: PayRunRecord): PayRunLike => record;

/** The lines of runs, each with its payslip lines in order. */
export async function payRunLinesOf(runIds: readonly string[], executor: Executor = getDb()): Promise<Map<string, PayRunLineRecord[]>> {
  const byRun = new Map<string, PayRunLineRecord[]>(runIds.map((id) => [id, []]));
  if (runIds.length === 0) return byRun;
  const lines = await executor
    .select()
    .from(payRunLines)
    .where(inArray(payRunLines.payRunId, [...runIds]))
    .orderBy(asc(payRunLines.position), asc(payRunLines.employeeName), asc(payRunLines._id));
  const items = lines.length
    ? await executor
        .select()
        .from(payRunItems)
        .where(inArray(payRunItems.payRunLineId, lines.map((line) => line._id)))
        .orderBy(asc(payRunItems.position), asc(payRunItems._id))
    : [];
  const itemsOf = new Map<string, PayRunItemRow[]>();
  for (const item of items) itemsOf.set(item.payRunLineId, [...(itemsOf.get(item.payRunLineId) ?? []), item]);
  for (const line of lines) byRun.get(line.payRunId)?.push({ ...line, items: itemsOf.get(line._id) ?? [] });
  return byRun;
}

/**
 * The instant a run's journals carry: the end of its period's last day, or
 * the moment it was approved when that came first (a run approved before its
 * period ends never posts ahead of time).
 */
export function payRunPostedAt(run: Pick<PayRunRow, "periodEnd" | "approvedAt">, timezone: string): Date {
  const end = dayEnd(run.periodEnd, timezone);
  return run.approvedAt && run.approvedAt.getTime() < end.getTime() ? new Date(run.approvedAt) : end;
}

/** One run with its lines, payslip lines and payments, or null. */
export async function payRunRecordById(id: string, timezone: string, executor: Executor = getDb()): Promise<PayRunRecord | null> {
  if (!isValidId(id)) return null;
  const [run] = await executor.select().from(payRuns).where(eq(payRuns._id, id)).limit(1);
  if (!run) return null;
  const [lines, payments] = await Promise.all([
    payRunLinesOf([run._id], executor),
    executor.select().from(payRunPayments).where(eq(payRunPayments.payRunId, run._id)).orderBy(asc(payRunPayments.seq)),
  ]);
  return { ...run, postedAt: payRunPostedAt(run, timezone), lines: lines.get(run._id) ?? [], payments };
}

/** A payment of one person's net pay, as its journal needs it. */
export async function payRunPaymentRecordById(id: string, timezone: string, executor: Executor = getDb()): Promise<PayRunPaymentLike | null> {
  if (!isValidId(id)) return null;
  const [row] = await executor
    .select({
      payment: payRunPayments,
      runNumber: payRuns.number,
      employeeId: payRunLines.employeeId,
      employeeName: payRunLines.employeeName,
      lineLocationId: payRunLines.locationId,
    })
    .from(payRunPayments)
    .innerJoin(payRuns, eq(payRuns._id, payRunPayments.payRunId))
    .innerJoin(payRunLines, eq(payRunLines._id, payRunPayments.payRunLineId))
    .where(eq(payRunPayments._id, id))
    .limit(1);
  if (!row) return null;
  const { payment } = row;
  return {
    _id: payment._id,
    seq: payment.seq,
    runId: payment.payRunId,
    runNumber: row.runNumber,
    employeeId: row.employeeId,
    employeeName: row.employeeName,
    lineLocationId: row.lineLocationId,
    at: instantOfDay(payment.day, payment.createdAt, timezone),
    amount: payment.amount,
    accountId: payment.accountId,
    accountLocationId: payment.accountLocationId ?? null,
    reference: payment.reference ?? null,
    status: payment.status,
    reversedAt: payment.reversedAt ?? null,
    reversalReason: payment.reversalReason ?? null,
  };
}

/** A payment of the payroll deductions owed, as its journal needs it. */
export function liabilityPaymentRecordOf(row: PayrollLiabilityPaymentRow, timezone: string): PayrollLiabilityPaymentLike {
  return {
    _id: row._id,
    number: row.number,
    at: instantOfDay(row.day, row.createdAt, timezone),
    amount: row.amount,
    accountId: row.accountId,
    accountLocationId: row.accountLocationId ?? null,
    liabilityAccountId: row.liabilityAccountId ?? null,
    reference: row.reference ?? null,
    note: row.note ?? null,
    status: row.status,
    reversedAt: row.reversedAt ?? null,
    reversalReason: row.reversalReason ?? null,
  };
}

export async function liabilityPaymentRecordById(id: string, timezone: string, executor: Executor = getDb()): Promise<PayrollLiabilityPaymentLike | null> {
  if (!isValidId(id)) return null;
  const [row] = await executor.select().from(payrollLiabilityPayments).where(eq(payrollLiabilityPayments._id, id)).limit(1);
  return row ? liabilityPaymentRecordOf(row, timezone) : null;
}
