import "server-only";

import { and, asc, eq, inArray, sql } from "drizzle-orm";
import { idOrNull } from "@/lib/accounting/books-db";
import { db } from "@/lib/pg/client";
import { registerCashEvents, registerSessionClosings, registerSessions } from "@/lib/pg/schema";
import type { Executor, Tx } from "@/lib/pg/transaction";
import type { CashEventKind, RegisterSessionStatus } from "@/lib/sales/sale-types";
import { approvalJson, approvalOf, type ManagerApprovalRecord } from "@/lib/sales/sale-record";
import { drawerMoneyTender, NON_MONEY_DRAWER_TENDERS, TENDER_KINDS, type TenderKind } from "@/lib/settings/sections/tenders";

/**
 * Register sessions (drawers) as the services read and write them: the
 * `register_sessions` row with its `register_cash_events` (`cashEvents`, in
 * `position` order) and its `register_session_closings` row (`closing`), in
 * the shape a lean MongoDB read gave the document
 * (models/register-session.model.ts): ids as strings, a NULL column left out.
 *
 * A drawer's cash events are appended while the drawer is open. Two appends
 * at once would both take the same next position, so `appendCashEvent`
 * locks the session row first (`FOR UPDATE`) and works out the position
 * under that lock, as one `$push` was one write on MongoDB.
 */

export type TenderTotalsRecord = Record<TenderKind, number>;

export interface CashCountLineRecord {
  value: number;
  qty: number;
}

export interface CashierTotalsRecord {
  cashierId: string;
  salesCount: number;
  grossSales: number;
  cashTaken: number;
  cashIn: number;
  cashOut: number;
}

export interface CashEventRecord {
  kind: CashEventKind;
  amount: number;
  reason?: string;
  by: string;
  at: Date;
  saleId?: string;
  returnId?: string;
  returnNumber?: string;
  approval?: ManagerApprovalRecord;
  requestId: string;
}

export interface RegisterSessionClosingRecord {
  expected: TenderTotalsRecord;
  informational?: Partial<TenderTotalsRecord>;
  counted: TenderTotalsRecord;
  variance: TenderTotalsRecord;
  totalVariance: number;
  salesCount: number;
  grossSales: number;
  refunds: number;
  cashIn: number;
  cashOut: number;
  receipts?: number;
  receiptsCash?: number;
  coreDepositsIn?: number;
  coreDepositsOut?: number;
  /** HC lane B (D-811, HC-03): the front desk's deposits, folio payments and refunds in the drawer, and their cash parts (in `expected.cash`). */
  hotelDeposits?: number;
  hotelDepositsCash?: number;
  hotelPayments?: number;
  hotelPaymentsCash?: number;
  hotelRefunds?: number;
  hotelRefundsCash?: number;
  note?: string;
  cashCount?: CashCountLineRecord[];
  cashLeft?: number;
  cashDropped?: number;
  byCashier?: CashierTotalsRecord[];
  approvedBy?: string;
  approvedAt?: Date;
  /** Present (true) only while a close replayed from offline waits for approval, as Mongo `$unset` it once approved. */
  needsApproval?: boolean;
}

export interface RegisterSessionRecord {
  _id: string;
  number: string;
  registerId: string;
  locationId: string;
  currency: string;
  status: RegisterSessionStatus;
  openedBy: string;
  openedAt: Date;
  openingFloat: number;
  openingCount?: CashCountLineRecord[];
  openingExpected?: number;
  openingNote?: string;
  openRequestId: string;
  cashEvents: CashEventRecord[];
  closedBy?: string;
  closedAt?: Date;
  closeRequestId?: string;
  closing?: RegisterSessionClosingRecord;
  createdAt: Date;
  updatedAt: Date;
}

export type RegisterSessionRow = typeof registerSessions.$inferSelect;
type CashEventRow = typeof registerCashEvents.$inferSelect;
type ClosingRow = typeof registerSessionClosings.$inferSelect;

function present<K extends string, V>(key: K, value: V | null | undefined): Partial<Record<K, V>> {
  return value === null || value === undefined ? {} : ({ [key]: value } as Record<K, V>);
}

function cashEventRecordOf(row: CashEventRow): CashEventRecord {
  return {
    kind: row.kind,
    amount: row.amount,
    ...present("reason", row.reason),
    by: row.by,
    at: row.at,
    ...present("saleId", row.saleId),
    ...present("returnId", row.returnId),
    ...present("returnNumber", row.returnNumber),
    ...(row.approval ? { approval: approvalOf(row.approval) } : {}),
    requestId: row.requestId,
  };
}

function closingRecordOf(row: ClosingRow): RegisterSessionClosingRecord {
  const countedTotals = (figures: TenderTotalsRecord): TenderTotalsRecord =>
    Object.fromEntries(TENDER_KINDS.map((kind) => [kind, drawerMoneyTender(kind) ? (figures[kind] ?? 0) : 0])) as TenderTotalsRecord;
  return {
    expected: countedTotals(row.expected),
    informational: Object.fromEntries(NON_MONEY_DRAWER_TENDERS
      .filter((kind) => row.expected[kind] > 0).map((kind) => [kind, row.expected[kind]])),
    counted: countedTotals(row.counted),
    variance: countedTotals(row.variance),
    totalVariance: row.totalVariance - NON_MONEY_DRAWER_TENDERS.reduce((sum, kind) => sum + (row.variance[kind] ?? 0), 0),
    salesCount: row.salesCount,
    grossSales: row.grossSales,
    refunds: row.refunds,
    cashIn: row.cashIn,
    cashOut: row.cashOut,
    receipts: row.receipts,
    receiptsCash: row.receiptsCash,
    coreDepositsIn: row.coreDepositsIn,
    coreDepositsOut: row.coreDepositsOut,
    hotelDeposits: row.hotelDeposits,
    hotelDepositsCash: row.hotelDepositsCash,
    hotelPayments: row.hotelPayments,
    hotelPaymentsCash: row.hotelPaymentsCash,
    hotelRefunds: row.hotelRefunds,
    hotelRefundsCash: row.hotelRefundsCash,
    ...present("note", row.note),
    ...present("cashCount", row.cashCount),
    ...present("cashLeft", row.cashLeft),
    ...present("cashDropped", row.cashDropped),
    ...present("byCashier", row.byCashier),
    ...present("approvedBy", row.approvedBy),
    ...present("approvedAt", row.approvedAt),
    ...(row.needsApproval ? { needsApproval: true } : {}),
  };
}

/** The sessions these rows are, with their cash events and closing, in the rows' order. */
export async function registerSessionsOf(rows: readonly RegisterSessionRow[], executor: Executor = db): Promise<RegisterSessionRecord[]> {
  if (rows.length === 0) return [];
  const ids = rows.map((row) => row._id);
  const events = await executor
    .select()
    .from(registerCashEvents)
    .where(inArray(registerCashEvents.registerSessionId, ids))
    .orderBy(asc(registerCashEvents.registerSessionId), asc(registerCashEvents.position));
  const closings = await executor.select().from(registerSessionClosings).where(inArray(registerSessionClosings.registerSessionId, ids));
  const eventsOf = new Map<string, CashEventRecord[]>();
  for (const event of events) {
    const list = eventsOf.get(event.registerSessionId) ?? [];
    list.push(cashEventRecordOf(event));
    eventsOf.set(event.registerSessionId, list);
  }
  const closingOf = new Map(closings.map((row) => [row.registerSessionId, closingRecordOf(row)]));
  return rows.map((row) => ({
    _id: row._id,
    number: row.number,
    registerId: row.registerId,
    locationId: row.locationId,
    currency: row.currency,
    status: row.status,
    openedBy: row.openedBy,
    openedAt: row.openedAt,
    openingFloat: row.openingFloat,
    ...present("openingCount", row.openingCount),
    ...present("openingExpected", row.openingExpected),
    ...present("openingNote", row.openingNote),
    openRequestId: row.openRequestId,
    cashEvents: eventsOf.get(row._id) ?? [],
    ...present("closedBy", row.closedBy),
    ...present("closedAt", row.closedAt),
    ...present("closeRequestId", row.closeRequestId),
    ...present("closing", closingOf.get(row._id)),
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
  }));
}

/** One session by id, or null. */
export async function readRegisterSession(id: unknown, executor: Executor = db): Promise<RegisterSessionRecord | null> {
  const sessionId = idOrNull(id);
  if (!sessionId) return null;
  const rows = await executor.select().from(registerSessions).where(eq(registerSessions._id, sessionId)).limit(1);
  return (await registerSessionsOf(rows, executor))[0] ?? null;
}

/** The session the till opened under this key, or null. */
export async function readRegisterSessionByOpenKey(openRequestId: string, executor: Executor = db): Promise<RegisterSessionRecord | null> {
  const rows = await executor.select().from(registerSessions).where(eq(registerSessions.openRequestId, openRequestId)).limit(1);
  return (await registerSessionsOf(rows, executor))[0] ?? null;
}

/** The register's open session, or null. */
export async function readOpenRegisterSession(registerId: string, executor: Executor = db): Promise<RegisterSessionRecord | null> {
  const rows = await executor
    .select()
    .from(registerSessions)
    .where(and(eq(registerSessions.registerId, registerId), eq(registerSessions.status, "open")))
    .limit(1);
  return (await registerSessionsOf(rows, executor))[0] ?? null;
}

/** A new open session's row (no events, no closing yet). */
export async function insertRegisterSession(
  executor: Executor,
  session: Omit<RegisterSessionRecord, "cashEvents" | "closing" | "createdAt" | "updatedAt" | "closedBy" | "closedAt" | "closeRequestId">,
): Promise<void> {
  await executor.insert(registerSessions).values({
    _id: session._id,
    number: session.number,
    registerId: session.registerId,
    locationId: session.locationId,
    currency: session.currency,
    status: session.status,
    openedBy: session.openedBy,
    openedAt: session.openedAt,
    openingFloat: session.openingFloat,
    openingCount: session.openingCount ?? null,
    openingExpected: session.openingExpected ?? null,
    openingNote: session.openingNote ?? null,
    openRequestId: session.openRequestId,
  });
}

/**
 * Appends a cash event to an OPEN session, unless one with its request key is
 * there already, inside `tx`: the session row is locked first, so a close or
 * another event at the same time waits for this one. Answers what happened:
 * `added`, `present` (the same request got there first), or `closed` (the
 * drawer is not open: nothing was written).
 */
export async function appendCashEvent(tx: Tx, sessionId: string, event: CashEventRecord): Promise<"added" | "present" | "closed"> {
  const [session] = await tx
    .select({ status: registerSessions.status })
    .from(registerSessions)
    .where(eq(registerSessions._id, sessionId))
    .for("update");
  const [already] = await tx
    .select({ id: registerCashEvents._id })
    .from(registerCashEvents)
    .where(and(eq(registerCashEvents.registerSessionId, sessionId), eq(registerCashEvents.requestId, event.requestId)))
    .limit(1);
  if (already) return "present";
  if (!session || session.status !== "open") return "closed";
  const [next] = await tx
    .select({ position: sql<number>`coalesce(max(${registerCashEvents.position}) + 1, 0)`.mapWith(Number) })
    .from(registerCashEvents)
    .where(eq(registerCashEvents.registerSessionId, sessionId));
  await tx.insert(registerCashEvents).values({
    registerSessionId: sessionId,
    position: next?.position ?? 0,
    kind: event.kind,
    amount: event.amount,
    reason: event.reason ?? null,
    by: event.by,
    at: event.at,
    saleId: event.saleId ?? null,
    returnId: event.returnId ?? null,
    returnNumber: event.returnNumber ?? null,
    approval: event.approval ? approvalJson(event.approval) : null,
    requestId: event.requestId,
  });
  // The session moved: its `updated_at`, as Mongo's `$push` moved the document's.
  await tx.update(registerSessions).set({ updatedAt: new Date() }).where(eq(registerSessions._id, sessionId));
  return "added";
}

/** A closing's row, written with the close. */
export async function insertSessionClosing(executor: Executor, sessionId: string, closing: RegisterSessionClosingRecord): Promise<void> {
  await executor.insert(registerSessionClosings).values({
    registerSessionId: sessionId,
    expected: { ...closing.expected, ...closing.informational },
    counted: closing.counted,
    variance: closing.variance,
    totalVariance: closing.totalVariance,
    salesCount: closing.salesCount,
    grossSales: closing.grossSales,
    refunds: closing.refunds,
    cashIn: closing.cashIn,
    cashOut: closing.cashOut,
    receipts: closing.receipts ?? 0,
    receiptsCash: closing.receiptsCash ?? 0,
    coreDepositsIn: closing.coreDepositsIn ?? 0,
    coreDepositsOut: closing.coreDepositsOut ?? 0,
    hotelDeposits: closing.hotelDeposits ?? 0,
    hotelDepositsCash: closing.hotelDepositsCash ?? 0,
    hotelPayments: closing.hotelPayments ?? 0,
    hotelPaymentsCash: closing.hotelPaymentsCash ?? 0,
    hotelRefunds: closing.hotelRefunds ?? 0,
    hotelRefundsCash: closing.hotelRefundsCash ?? 0,
    note: closing.note ?? null,
    cashCount: closing.cashCount ?? null,
    cashLeft: closing.cashLeft ?? null,
    cashDropped: closing.cashDropped ?? null,
    byCashier: closing.byCashier ?? null,
    approvedBy: closing.approvedBy ?? null,
    approvedAt: closing.approvedAt ?? null,
    needsApproval: closing.needsApproval === true,
  });
}
