import "server-only";

import { and, count, desc, eq, gt, gte, inArray, lt, ne, or, sql, type SQL } from "drizzle-orm";
import { postRegisterCashEventSafely, postRegisterCloseSafely } from "@/lib/accounting/post-events";
import { idOf, inBranches, isDuplicateKeyError } from "@/lib/accounting/books-db";
import { ApiError, AuthorizationError, ConflictError, NotFoundError, ValidationError } from "@/lib/api/errors";
import { hasPermission } from "@/lib/access/permissions";
import { canAccessLocation, canAccessRegister, type LocationScope } from "@/lib/access/scope";
import { isValidId, newId } from "@/lib/ids";
import { quantizeToCurrency } from "@/lib/intl/money";
import { nextDocumentNumber } from "@/lib/numbering";
import { db } from "@/lib/pg/client";
import { coreDepositEvents, ctrEventReceipts, customerReceipts, hotelMoneyEvents, locations, registers, registerSessionClosings, registerSessions, saleReturns, sales, saleTenders } from "@/lib/pg/schema";
import { withTransaction, type Executor, type Tx } from "@/lib/pg/transaction";
import { countTotal, normalizeCashCount, type CashCountLine } from "@/lib/pos/denominations";
import { assertOperatorAt, verifyOperatorPin, type PosOperator } from "@/lib/pos/operator";
import { cashApprovalNeeds, NO_TILL_LIMITS } from "@/lib/access/role-limits";
import { requireManagerApproval, tillSeatAt, type ManagerApprovalInput } from "@/lib/pos/manager-approval";
import { verifiedOfflineTime } from "@/lib/pos/offline-pass-registry";
import {
  appendCashEvent,
  insertRegisterSession,
  insertSessionClosing,
  readOpenRegisterSession,
  readRegisterSession,
  readRegisterSessionByOpenKey,
  registerSessionsOf,
  type CashEventRecord,
  type CashierTotalsRecord,
  type RegisterSessionClosingRecord,
  type RegisterSessionRecord,
  type TenderTotalsRecord,
} from "@/lib/pos/register-session-record";
import { startsWithIgnoringCase } from "@/lib/sales/sale-db";
import type { ManagerApprovalRecord } from "@/lib/sales/sale-record";
import { normalizePosSettings, offlineWindowMs } from "@/lib/settings/sections/pos";
import { getSettingsLean } from "@/lib/settings/settings-store";
import { CLIENT_REQUEST_ID_PATTERN, type CashEventKind, type SessionCountResult } from "@/lib/sales/sale-types";
import { drawerMoneyTender, NON_MONEY_DRAWER_TENDERS, TENDER_KINDS, type TenderKind } from "@/lib/settings/sections/tenders";

/**
 * Register sessions (main-app F5, re-homed on M2's Register): a till's drawer
 * from opening to closing, with what it should hold worked out from the
 * sales and cash movements tagged with it. The rows are
 * lib/pg/schema/sales.ts's `register_sessions`, `register_cash_events` and
 * `register_session_closings`, read as records
 * (lib/pos/register-session-record.ts).
 *
 * Every write takes the operator (the switched-in cashier, D-E14) and checks
 * their permission and that they work this register. Opening, cash events
 * and closing are idempotent on the till's request keys, so the same events
 * replayed from the offline outbox change nothing twice; a close replayed
 * from the outbox carries the counted tenders and the expected side is
 * worked out here, at replay time, from what the server holds.
 *
 * Accounting (D-E20): `// accounting: register_cash_event` and
 * `// accounting: register_close` mark where G1 posts.
 */

export const REGISTER_SESSION_NUMBER_PREFIX = "REG-";

export type { RegisterSessionRecord };

function assertRequestKey(value: string | undefined, what = "The request key"): string {
  const key = String(value ?? "").trim();
  if (!CLIENT_REQUEST_ID_PATTERN.test(key)) throw new ValidationError(`${what} is missing or malformed`);
  return key;
}

/**
 * Shift R2: a note-by-note count, kept only when it adds up to the figure it
 * was entered for (the till sends both, and "Use this total" makes them one).
 * Undefined when nothing was counted that way.
 */
function checkedCashCount(lines: unknown, amount: number, currency: string, what: string): CashCountLine[] | undefined {
  let count: CashCountLine[] | null;
  try {
    count = normalizeCashCount(lines, currency);
  } catch (error) {
    throw new ValidationError(error instanceof Error ? error.message : "The count by notes and coins is malformed");
  }
  if (!count) return undefined;
  if (quantizeToCurrency(countTotal(count, currency), currency) !== amount) {
    throw new ValidationError(`The count by notes and coins does not add up to the ${what}`);
  }
  return count;
}

/** A register as the till reads it (models/register.model.ts's lean shape). */
export interface TillRegisterRecord {
  _id: string;
  locationId: string;
  name: string;
  code: string;
  receiptPrefix?: string;
  printerProfile?: string;
  drawerKick: boolean;
  isActive: boolean;
  createdAt: Date;
  updatedAt: Date;
}

/** The register and its branch, both active and able to sell. 404 when not; 403 when the operator does not work there. */
export async function loadTillRegister(
  registerId: string,
  operator: PosOperator,
): Promise<{ register: TillRegisterRecord; locationId: string }> {
  if (!isValidId(registerId)) throw new NotFoundError("Register");
  const [row] = await db.select().from(registers).where(eq(registers._id, idOf(registerId))).limit(1);
  if (!row || !row.isActive) throw new NotFoundError("Register");
  const [branch] = await db
    .select({ isActive: locations.isActive, sellsAtCounter: locations.sellsAtCounter })
    .from(locations)
    .where(eq(locations._id, row.locationId))
    .limit(1);
  if (!branch || branch.isActive === false || branch.sellsAtCounter === false) throw new NotFoundError("Register");
  const locationId = row.locationId;
  assertOperatorAt(operator, { locationId, registerId });
  return {
    register: {
      _id: row._id,
      locationId: row.locationId,
      name: row.name,
      code: row.code,
      ...(row.receiptPrefix !== null ? { receiptPrefix: row.receiptPrefix } : {}),
      ...(row.printerProfile !== null ? { printerProfile: row.printerProfile } : {}),
      drawerKick: row.drawerKick,
      isActive: row.isActive,
      createdAt: row.createdAt,
      updatedAt: row.updatedAt,
    },
    locationId,
  };
}

/** A path id: a session id, or the till's open key for a session opened offline. */
export function sessionRef(id: string): { sessionId?: string; sessionKey?: string } {
  return isValidId(id) ? { sessionId: id } : { sessionKey: id };
}

export async function findOpenSession(registerId: string, executor: Executor = db): Promise<RegisterSessionRecord | null> {
  if (!isValidId(registerId)) return null;
  return readOpenRegisterSession(idOf(registerId), executor);
}

/**
 * A session by id, or by the till's open key (a session opened offline is
 * known to the till by that key until the replay answers). 404 outside the
 * scope.
 */
export async function loadSession(
  ref: { sessionId?: string | null; sessionKey?: string | null },
  scope: LocationScope,
  executor: Executor = db,
): Promise<RegisterSessionRecord> {
  const id = String(ref.sessionId ?? "").trim();
  const key = String(ref.sessionKey ?? "").trim();
  const session = isValidId(id) ? await readRegisterSession(id, executor) : key ? await readRegisterSessionByOpenKey(key, executor) : null;
  if (!session) throw new NotFoundError("Register session");
  if (!canAccessLocation(scope, String(session.locationId)) || !canAccessRegister(scope, String(session.registerId))) {
    throw new NotFoundError("Register session");
  }
  return session;
}

/** Shift R3: what the register's last shift left in the drawer for the next one. */
export interface CarryOver {
  sessionId: string;
  number: string;
  closedAt: string;
  cashLeft: number;
}

/**
 * The register's last closed drawer and what it left in it (shift R3, G4).
 * Null when it never closed, or closed before the till asked (no
 * `closing.cashLeft`): then nothing is expected of the next float.
 */
export async function lastCarryOver(registerId: string): Promise<CarryOver | null> {
  if (!isValidId(registerId)) return null;
  const [last] = await db
    .select({ _id: registerSessions._id, number: registerSessions.number, closedAt: registerSessions.closedAt, cashLeft: registerSessionClosings.cashLeft })
    .from(registerSessions)
    .leftJoin(registerSessionClosings, eq(registerSessionClosings.registerSessionId, registerSessions._id))
    .where(and(eq(registerSessions.registerId, idOf(registerId)), eq(registerSessions.status, "closed")))
    .orderBy(desc(registerSessions.openedAt))
    .limit(1);
  const cashLeft = last?.cashLeft;
  if (!last || typeof cashLeft !== "number") return null;
  return { sessionId: last._id, number: last.number, closedAt: new Date(last.closedAt ?? 0).toISOString(), cashLeft };
}

/**
 * Open the register's drawer with a float. Idempotent on the request key; a
 * register that already has an open drawer gets that one back rather than a
 * second, so two taps on "Open register" cannot split the takings.
 */
export async function openRegisterSession(params: {
  registerId: string;
  openingFloat: number;
  /** Shift R2: the float note by note; it must add up to `openingFloat`. */
  count?: unknown;
  /** Shift R3: needed when the float is not what the last shift left. */
  note?: string | null;
  requestId: string;
  operator: PosOperator;
  /** When the drawer was opened, for a caller that knows (the demo's history); a replay's comes from its pass. */
  openedAt?: Date;
  /**
   * A drawer the till opened offline and replays now (it never shares another open drawer). Believed only
   * with the server's pass for this register (lib/pos/offline-pass-registry.ts); without it the opening is
   * checked as one made online.
   */
  offline?: boolean;
  /** Offline replay only: the server's pass the till queued the opening with. */
  offlinePass?: string | null;
  /** Offline replay only: when the till says the drawer was opened; believed inside a valid pass's window. */
  claimedOpenedAt?: string | null;
  now?: Date;
}): Promise<{ session: RegisterSessionRecord; created: boolean }> {
  const requestId = assertRequestKey(params.requestId);
  const replay = await readRegisterSessionByOpenKey(requestId);
  if (replay) return { session: replay, created: false };

  // At the till first: the right is read as this branch's till role has it (G6).
  const { register, locationId } = await loadTillRegister(params.registerId, params.operator);
  if (!hasPermission(params.operator.permissions, "pos.open_register")) {
    throw new AuthorizationError("You cannot open a register");
  }
  const settings = await getSettingsLean();
  const vouched = params.offline
    ? await verifiedOfflineTime({
        registerId: String(register._id),
        pass: params.offlinePass,
        claimedAt: params.claimedOpenedAt,
        now: params.now ?? new Date(),
        windowMs: offlineWindowMs(normalizePosSettings(settings.pos)),
      })
    : null;
  const offlineReplay = vouched !== null;
  const currency = settings.general?.defaultCurrency || "USD";
  const openingFloat = quantizeToCurrency(Number(params.openingFloat) || 0, currency);
  if (!(openingFloat >= 0)) throw new ValidationError("The opening float cannot be negative");
  const openingCount = checkedCashCount(params.count, openingFloat, currency, "opening float");

  const open = await findOpenSession(params.registerId);
  if (open) {
    // Online, a second tap gets the open drawer back. A drawer opened offline is its own: its
    // float and its sales were counted at the counter apart from the one still open here, so
    // it goes to review until that one is closed rather than being merged into it.
    if (offlineReplay) {
      throw new ConflictError(`${register.name} still has drawer ${open.number} open. Close it, then send this drawer again.`);
    }
    return { session: open, created: false };
  }

  // Shift R3: the float against what the last shift left. A difference needs its reason, except
  // on an offline replay: that drawer was opened at the counter and its money is already in it.
  const carry = await lastCarryOver(params.registerId);
  const openingNote = String(params.note ?? "").trim().slice(0, 1000) || undefined;
  if (carry && quantizeToCurrency(carry.cashLeft, currency) !== openingFloat && !openingNote && !offlineReplay) {
    throw new ValidationError("The float is not what the last shift left in the drawer: say why in the note");
  }
  // Shift R6 (G9): more than Settings → POS lets a drawer open with needs its reason too.
  const maxFloat = normalizePosSettings(settings.pos).maxFloat;
  if (maxFloat > 0 && openingFloat > maxFloat && !openingNote && !offlineReplay) {
    throw new ValidationError(`The float is more than the ${maxFloat} a drawer opens with: say why in the note`);
  }

  const number = await nextDocumentNumber({
    kind: "register_session",
    prefix: REGISTER_SESSION_NUMBER_PREFIX,
    seedFrom: { column: registerSessions.number },
  });
  const sessionId = newId();
  try {
    await insertRegisterSession(db, {
      _id: sessionId,
      number,
      registerId: register._id,
      locationId,
      currency,
      status: "open",
      openedBy: params.operator.id,
      openedAt: params.openedAt ?? vouched?.at ?? params.now ?? new Date(),
      openingFloat,
      ...(openingCount ? { openingCount } : {}),
      ...(carry ? { openingExpected: carry.cashLeft } : {}),
      ...(openingNote ? { openingNote } : {}),
      openRequestId: requestId,
    });
  } catch (error) {
    // Another tap won the race to open this register's drawer.
    if (isDuplicateKeyError(error)) {
      const winner = (await readRegisterSessionByOpenKey(requestId)) ?? (await findOpenSession(params.registerId));
      if (winner) return { session: winner, created: false };
    }
    throw error;
  }
  return { session: (await readRegisterSession(sessionId))!, created: true };
}

/**
 * Notes in or out of an open drawer, the drawer opened with nothing moving,
 * or (from a return or a void) cash handed back. In/out/no_sale need
 * `pos.cash_in_out`; a refund is the return's own and skips that check.
 * Idempotent on the request key. Inside a caller's unit of work (`tx`: a
 * void's, a return's, an exchange payout's) the event commits with it.
 */
export async function addCashEvent(params: {
  sessionId?: string | null;
  sessionKey?: string | null;
  kind: CashEventKind;
  amount: number;
  reason?: string;
  operator: PosOperator;
  requestId: string;
  saleId?: string | null;
  returnId?: string | null;
  returnNumber?: string;
  at?: Date;
  now?: Date;
  tx?: Tx | null;
  /** Roles review 10: a colleague's PIN approving a movement the operator may not make alone. */
  approval?: ManagerApprovalInput | null;
  /** Set by the till on a movement queued offline and replayed now: nobody can approve it, so it is held to the limit as it stands. */
  offline?: boolean;
  /** Offline replay only: the server's pass the till queued it with (lib/pos/offline-pass.ts). */
  offlinePass?: string | null;
  /** Offline replay only: when the till says it happened; believed only inside the window of a valid pass. */
  claimedAt?: string | null;
  /** Told what was approved, for the caller's Activity log row. */
  onApproval?: (result: { approval: ManagerApprovalRecord | null }) => void;
}): Promise<RegisterSessionRecord> {
  const requestId = assertRequestKey(params.requestId);
  const scope = scopeOfOperator(params.operator);
  const reader = params.tx ?? db;
  const session = await loadSession(params, scope, reader);
  if (session.cashEvents.some((event) => event.requestId === requestId)) return session;
  if (session.status !== "open") throw new ValidationError("This register is closed");
  if (params.kind !== "refund") {
    // At the till first: the right is read as this branch's till role has it (G6).
    assertOperatorAt(params.operator, { locationId: String(session.locationId), registerId: String(session.registerId) });
  }
  const noSale = params.kind === "no_sale";
  const amount = noSale ? 0 : quantizeToCurrency(Number(params.amount) || 0, session.currency);
  if (!noSale && !(amount > 0)) throw new ValidationError("Enter an amount more than zero");
  const reason = String(params.reason || "").trim().slice(0, 300);
  if (params.kind !== "refund" && !reason) {
    throw new ValidationError(noSale ? "Say why the drawer is opening" : "Say why the cash is moving");
  }
  // Roles review 10/11: `pos.cash_in_out` as this branch's till role has it, and a cash-out within the
  // role's limit; past either, a colleague's PIN approves this one movement. A movement queued offline is
  // held to both as well: nobody can approve at an offline till, so past them it is refused and goes to
  // the till's review list.
  let approval: ManagerApprovalRecord | null = null;
  const pos = normalizePosSettings((await getSettingsLean()).pos);
  // When it happened: the till's time only for a movement the server's pass vouches for (lib/pos/offline-pass-registry.ts).
  const vouched = params.offline
    ? await verifiedOfflineTime({ registerId: String(session.registerId), pass: params.offlinePass, claimedAt: params.claimedAt, now: params.now ?? new Date(), windowMs: offlineWindowMs(pos) })
    : null;
  // Never before the drawer was opened.
  const offlineAt = vouched && vouched.at.getTime() >= new Date(session.openedAt).getTime() ? vouched.at : null;
  if (params.kind !== "refund") {
    const seat =
      params.kind === "out"
        ? await tillSeatAt(params.operator, String(session.locationId), pos)
        : { isOwner: params.operator.isOwner, permissions: params.operator.permissions, limits: NO_TILL_LIMITS(pos.discountCapPercent) };
    const needs = cashApprovalNeeds(seat, { kind: params.kind as "in" | "out" | "no_sale", amount, currency: session.currency });
    approval = await requireManagerApproval({
      needs,
      approval: params.approval,
      operator: params.operator,
      place: { locationId: String(session.locationId), registerId: String(session.registerId) },
      canApprove: params.offline !== true,
      defaults: pos,
      now: params.now,
    });
  }
  if (approval) params.onApproval?.({ approval });
  const idOrNone = (value: unknown) => (value && isValidId(String(value)) ? idOf(value) : undefined);
  const event: CashEventRecord = {
    kind: params.kind,
    amount,
    ...(reason ? { reason } : {}),
    by: params.operator.id,
    at: params.at ?? offlineAt ?? params.now ?? new Date(),
    ...(idOrNone(params.saleId) ? { saleId: idOrNone(params.saleId) } : {}),
    ...(idOrNone(params.returnId) ? { returnId: idOrNone(params.returnId) } : {}),
    ...(params.returnNumber ? { returnNumber: params.returnNumber } : {}),
    ...(approval ? { approval } : {}),
    requestId,
  };

  const outcome = params.tx
    ? await appendCashEvent(params.tx, session._id, event)
    : await withTransaction("register.cash_event", (tx) => appendCashEvent(tx, session._id, event));
  // accounting: register_cash_event (kind in/out; a refund posts with its return, a no_sale posts nothing)
  if (outcome === "added") {
    // Inside a caller's transaction (a void's or a return's refund) nothing posts here: that
    // document's journal carries the cash.
    if (!params.tx && (params.kind === "in" || params.kind === "out")) {
      await postRegisterCashEventSafely(session._id, requestId);
    }
    return (await readRegisterSession(session._id, reader))!;
  }
  // Nothing written: the same request got there first (its event is in), or the drawer was
  // closed after it was read. A refund or an exchange payout inside a caller's transaction
  // must not go on as if the cash came out of a drawer whose Z never counted it.
  const current = await readRegisterSession(session._id, reader);
  if (outcome === "present" && current) return current;
  throw new ConflictError("This drawer was closed meanwhile: choose an open drawer and try again");
}

function scopeOfOperator(operator: PosOperator): LocationScope {
  if (operator.isOwner) return { locationIds: null, registerIds: null };
  return {
    locationIds: operator.locationIds.length ? operator.locationIds : null,
    registerIds: operator.registerIds.length ? operator.registerIds : null,
  };
}

export interface RegisterSessionTotals {
  /** What the drawer took per tender kind (amounts paid, not notes handed over); `cash` is the expected cash. */
  expected: TenderTotalsRecord;
  informational: Partial<TenderTotalsRecord>;
  /** The cash tenders alone, before the float and the events. */
  cashTaken: number;
  salesCount: number;
  grossSales: number;
  cashIn: number;
  cashOut: number;
  refunds: number;
  /** G2: what customers paid toward their dues at this till, every method (in `expected` by tender). */
  receipts: number;
  /** G2: the cash part of it (in `expectedCash`). */
  receiptsCash: number;
  coreDepositsIn: number;
  coreDepositsOut: number;
  /**
   * HC lane B (D-811, HC-03): the front desk's money in this drawer (`hotel_money_events` naming the session): guests'
   * deposits and folio payments taken, refunds given (a deposit's, a settlement's), every method; and their cash parts, in
   * `expectedCash`. Card and wallets count in their tender's expected; a deposit applied to its folio moves no money.
   */
  hotelDeposits: number;
  hotelDepositsCash: number;
  hotelPayments: number;
  hotelPaymentsCash: number;
  hotelRefunds: number;
  hotelRefundsCash: number;
  /**
   * Posmic D-817 (catering C6): catering advances paid back by a person out of this drawer (`ctr_event_receipts`
   * `refund_register_session_id`), every method, and the cash part (out of `expectedCash`). A catering payment and the final
   * bill's tenders count already, as a customer receipt and a sale's tenders naming the session.
   */
  cateringRefunds: number;
  cateringRefundsCash: number;
  /** Float + cash taken − change + in − out − refunded + dues received in cash − tips paid out (RST15) + rental cash in − out (P3B). */
  expectedCash: number;
  /** Shift R5 (G6): who took what in this drawer, when cashiers switched in and out of it. */
  byCashier: CashierTotalsRecord[];
}

export function zeroTenderTotals(): TenderTotalsRecord {
  return Object.fromEntries(TENDER_KINDS.map((kind) => [kind, 0])) as TenderTotalsRecord;
}

/**
 * What `registerSessionTotals` reads of a session: its record, by shape.
 */
export interface SessionForTotals {
  _id: unknown;
  currency: string;
  openingFloat: number;
  cashEvents: ReadonlyArray<{ kind: CashEventKind; amount: number; by: unknown; saleId?: unknown; returnId?: unknown }>;
}

const sumOf = (column: SQL | typeof saleTenders.amount) => sql<number>`coalesce(sum(${column}), 0)`.mapWith(Number);

/**
 * What a session took and should hold, worked out now (the X report). A
 * voided sale's tenders are left out: its money went back to the customer.
 */
export async function registerSessionTotals(session: SessionForTotals, executor: Executor = db): Promise<RegisterSessionTotals> {
  const id = idOf(session._id);
  const live = and(eq(sales.registerSessionId, id), ne(sales.status, "voided"));
  // Each sale's cash tenders that went into this drawer.
  const cashHere = executor
    .select({ saleId: saleTenders.saleId, cash: sql<number>`sum(${saleTenders.amount})`.as("cash") })
    .from(saleTenders)
    .where(and(eq(saleTenders.sessionId, id), eq(saleTenders.method, "cash")))
    .groupBy(saleTenders.saleId)
    .as("cash_here");
  const [byTender, salesRows, receiptsByMethod, salesByCashier, coreByKind, nonCashRefunds, hotelByKind, cateringRefundRows] = await Promise.all([
    executor
      .select({ method: saleTenders.method, amount: sumOf(saleTenders.amount) })
      .from(saleTenders)
      .innerJoin(sales, eq(sales._id, saleTenders.saleId))
      .where(and(
        eq(saleTenders.sessionId, id),
        ne(sales.status, "voided"),
        sql`jsonb_typeof(${saleTenders.meta} -> 'exchangeReturnId') is distinct from 'string'`,
      ))
      .groupBy(saleTenders.method),
    executor.select({ count: count(), gross: sumOf(sql`${sales.total}`) }).from(sales).where(live),
    // G2: dues customers paid at this till (the counter dialog); a reversed one is left out.
    executor
      .select({ method: customerReceipts.method, amount: sumOf(sql`${customerReceipts.amount}`) })
      .from(customerReceipts)
      .where(and(eq(customerReceipts.registerSessionId, id), eq(customerReceipts.status, "posted")))
      .groupBy(customerReceipts.method),
    // Shift R5: each cashier's sales here, and the cash their tenders put in this drawer.
    executor
      .select({ cashierId: sales.cashierId, count: count(), gross: sumOf(sql`${sales.total}`), cash: sumOf(sql`${cashHere.cash}`) })
      .from(sales)
      .leftJoin(cashHere, eq(cashHere.saleId, sales._id))
      .where(live)
      .groupBy(sales.cashierId),
    executor.select({ kind: coreDepositEvents.kind, method: coreDepositEvents.method, amount: sumOf(sql`${coreDepositEvents.amount}`) })
      .from(coreDepositEvents)
      .where(and(eq(coreDepositEvents.registerSessionId, id), inArray(coreDepositEvents.kind, ["charge", "refund"])))
      .groupBy(coreDepositEvents.kind, coreDepositEvents.method),
    executor.select({ method: saleReturns.refundMethod, amount: sumOf(sql`${saleReturns.refundAmount}`) })
      .from(saleReturns)
      .where(and(eq(saleReturns.registerSessionId, id), ne(saleReturns.refundMethod, "cash")))
      .groupBy(saleReturns.refundMethod),
    // HC lane B (D-811, HC-03): the front desk's money taken into and given back out of this drawer.
    executor
      .select({ kind: hotelMoneyEvents.kind, method: hotelMoneyEvents.method, amount: sumOf(sql`${hotelMoneyEvents.amount}`) })
      .from(hotelMoneyEvents)
      .where(and(eq(hotelMoneyEvents.registerSessionId, id), inArray(hotelMoneyEvents.kind, ["deposit_charge", "folio_payment", "deposit_refund", "folio_refund"])))
      .groupBy(hotelMoneyEvents.kind, hotelMoneyEvents.method),
    // Posmic D-817 (catering C6): catering advances paid back out of this drawer.
    executor
      .select({ method: ctrEventReceipts.refundMethod, amount: sumOf(sql`${ctrEventReceipts.refundedAmount}`) })
      .from(ctrEventReceipts)
      .where(and(eq(ctrEventReceipts.refundRegisterSessionId, id), eq(ctrEventReceipts.refundStatus, "done")))
      .groupBy(ctrEventReceipts.refundMethod),
  ]);
  const q = (value: number) => quantizeToCurrency(value, session.currency);
  const expected = zeroTenderTotals();
  for (const row of byTender) {
    if ((TENDER_KINDS as readonly string[]).includes(row.method)) expected[row.method] = q(row.amount);
  }
  const sum = (kind: CashEventKind) =>
    q(session.cashEvents.filter((event) => event.kind === kind).reduce((total, event) => total + event.amount, 0));
  const cashIn = sum("in");
  const cashOut = sum("out");
  // A void's cash-back (a refund event naming the sale but no return) nets against the cash
  // that sale put into THIS drawer: its tenders are already left out above, and counting both
  // took its cash off the drawer twice (a voided 13.00 cash sale left an empty drawer
  // "expecting" −13). What it paid out beyond that is a refund here: a back-office void pays
  // the cash of a sale whose own drawer had closed out of another one.
  let refunded = 0;
  const voidCashBack = new Map<string, number>();
  for (const event of session.cashEvents) {
    if (event.kind !== "refund") continue;
    if (event.saleId && !event.returnId) voidCashBack.set(idOf(event.saleId), (voidCashBack.get(idOf(event.saleId)) ?? 0) + event.amount);
    else refunded += event.amount;
  }
  if (voidCashBack.size > 0) {
    const voided = await executor
      .select({ saleId: saleTenders.saleId, amount: sumOf(saleTenders.amount) })
      .from(saleTenders)
      .innerJoin(sales, eq(sales._id, saleTenders.saleId))
      .where(
        and(inArray(saleTenders.saleId, [...voidCashBack.keys()]), eq(sales.status, "voided"), eq(saleTenders.method, "cash"), eq(saleTenders.sessionId, id)),
      )
      .groupBy(saleTenders.saleId);
    const takenHere = new Map(voided.map((row) => [row.saleId, row.amount]));
    for (const [saleId, amount] of voidCashBack) refunded += Math.max(0, amount - (takenHere.get(saleId) ?? 0));
  }
  const refunds = q(refunded);
  const cashTaken = expected.cash;
  let receiptsCash = 0;
  for (const row of receiptsByMethod) {
    if (row.method === "cash") receiptsCash = q(row.amount);
    else if ((TENDER_KINDS as readonly string[]).includes(row.method)) expected[row.method as TenderKind] = q(expected[row.method as TenderKind] + row.amount);
  }
  const receipts = q(receiptsByMethod.reduce((total, row) => total + row.amount, 0));
  const coreDepositsIn = q(coreByKind.find((row) => row.kind === "charge" && row.method === "cash")?.amount ?? 0);
  const coreDepositsOut = q(coreByKind.find((row) => row.kind === "refund" && row.method === "cash")?.amount ?? 0);
  for (const row of coreByKind) {
    const method = row.method as TenderKind | null;
    if (method === null || method === "cash" || !(method in expected) || !drawerMoneyTender(method)) continue;
    expected[method] = q(expected[method] + (row.kind === "charge" ? row.amount : -row.amount));
  }
  for (const row of nonCashRefunds) {
    const method = row.method as TenderKind;
    if (method in expected && drawerMoneyTender(method)) expected[method] = q(expected[method] - row.amount);
  }
  // HC lane B (D-811, HC-03): the desk's cash in and out of the drawer; card and wallets in their own tender's expected.
  const hotel = hotelDrawerMoney(hotelByKind, q);
  for (const row of hotelByKind) {
    if (row.method === null || row.method === "cash" || !(row.method in expected) || !drawerMoneyTender(row.method as TenderKind)) continue;
    const method = row.method as TenderKind;
    const inward = row.kind === "deposit_charge" || row.kind === "folio_payment";
    expected[method] = q(expected[method] + (inward ? row.amount : -row.amount));
  }
  // Posmic D-817 (catering C6): catering refunds paid out of the drawer: cash out of the expected cash, the rest out of their tender's.
  const cateringRefunds = q(cateringRefundRows.reduce((total, row) => total + row.amount, 0));
  const cateringRefundsCash = q(cateringRefundRows.filter((row) => row.method === "cash").reduce((total, row) => total + row.amount, 0));
  for (const row of cateringRefundRows) {
    if (row.method === null || row.method === "cash" || !(row.method in expected) || !drawerMoneyTender(row.method as TenderKind)) continue;
    expected[row.method as TenderKind] = q(expected[row.method as TenderKind] - row.amount);
  }
  const expectedCash = q(session.openingFloat + cashTaken + cashIn - cashOut - refunds + receiptsCash + coreDepositsIn - coreDepositsOut + hotel.hotelDepositsCash + hotel.hotelPaymentsCash - hotel.hotelRefundsCash - cateringRefundsCash);
  expected.cash = expectedCash;
  const informational: Partial<TenderTotalsRecord> = {};
  for (const kind of NON_MONEY_DRAWER_TENDERS) {
    if (expected[kind] > 0) informational[kind] = expected[kind];
    expected[kind] = 0;
  }
  return {
    expected,
    informational,
    cashTaken,
    salesCount: salesRows[0]?.count ?? 0,
    grossSales: q(salesRows[0]?.gross ?? 0),
    cashIn,
    cashOut,
    refunds,
    receipts,
    receiptsCash,
    coreDepositsIn,
    coreDepositsOut,
    ...hotel,
    cateringRefunds,
    cateringRefundsCash,
    expectedCash,
    byCashier: cashierTotals(session, salesByCashier, q),
  };
}

/**
 * HC lane B (D-811, HC-03): a drawer's front desk money by line of the X and Z (pure): deposits and folio payments taken,
 * refunds given, every method, and the cash part of each.
 */
export function hotelDrawerMoney(
  rows: ReadonlyArray<{ kind: string; method: string | null; amount: number }>,
  q: (value: number) => number,
): Pick<RegisterSessionTotals, "hotelDeposits" | "hotelDepositsCash" | "hotelPayments" | "hotelPaymentsCash" | "hotelRefunds" | "hotelRefundsCash"> {
  const total = (kinds: readonly string[], cashOnly: boolean) => q(rows.filter((row) => kinds.includes(row.kind) && (!cashOnly || row.method === "cash")).reduce((sum, row) => sum + row.amount, 0));
  return {
    hotelDeposits: total(["deposit_charge"], false),
    hotelDepositsCash: total(["deposit_charge"], true),
    hotelPayments: total(["folio_payment"], false),
    hotelPaymentsCash: total(["folio_payment"], true),
    hotelRefunds: total(["deposit_refund", "folio_refund"], false),
    hotelRefundsCash: total(["deposit_refund", "folio_refund"], true),
  };
}

/**
 * Shift R5: one row per person who sold or moved cash in the drawer: their
 * sales, gross, the cash their sales put in, and their cash in and out.
 * Largest gross first.
 */
function cashierTotals(
  session: Pick<SessionForTotals, "cashEvents">,
  sales: Array<{ cashierId: string; count: number; gross: number; cash: number }>,
  q: (value: number) => number,
): CashierTotalsRecord[] {
  const rows = new Map<string, CashierTotalsRecord>();
  const row = (id: string) => {
    let found = rows.get(id);
    if (!found) {
      found = { cashierId: id, salesCount: 0, grossSales: 0, cashTaken: 0, cashIn: 0, cashOut: 0 };
      rows.set(id, found);
    }
    return found;
  };
  for (const sale of sales) {
    if (!sale.cashierId) continue;
    const entry = row(sale.cashierId);
    entry.salesCount = sale.count;
    entry.grossSales = q(sale.gross);
    entry.cashTaken = q(sale.cash);
  }
  for (const event of session.cashEvents) {
    if (event.kind !== "in" && event.kind !== "out") continue;
    const entry = row(idOf(event.by));
    if (event.kind === "in") entry.cashIn = q(entry.cashIn + event.amount);
    else entry.cashOut = q(entry.cashOut + event.amount);
  }
  return [...rows.values()].sort((a, b) => b.grossSales - a.grossSales);
}

/** Shift R4: the code a close past the variance limit is refused with, so the till asks for the note and the PIN. */
export const VARIANCE_APPROVAL_REQUIRED = "VARIANCE_APPROVAL_REQUIRED";

/**
 * Shift R4 (G8): a count off by more than Settings → POS's limit needs a note
 * and someone holding `pos.approve_variance`: the closer, or a colleague's
 * PIN. A close replayed from offline is never refused for it (the drawer was
 * counted and emptied at the counter); it is kept, marked for approval.
 */
async function varianceApproval(params: {
  totalVariance: number;
  currency: string;
  note?: string;
  operator: PosOperator;
  approval?: { userId: string; pin: string } | null;
  offline: boolean;
  registerId: string;
}): Promise<{ approvedBy?: string; needsApproval?: boolean }> {
  const settings = await getSettingsLean();
  const limit = normalizePosSettings(settings.pos).varianceApprovalLimit;
  if (!(limit > 0) || Math.abs(params.totalVariance) <= limit) return {};
  const noted = String(params.note ?? "").trim().length > 0;
  let approver: PosOperator | null = hasPermission(params.operator.permissions, "pos.approve_variance") ? params.operator : null;
  if (!approver && params.approval?.userId) {
    const colleague = await verifyOperatorPin({ operatorId: params.approval.userId, pin: params.approval.pin, registerId: params.registerId });
    if (!hasPermission(colleague.permissions, "pos.approve_variance")) {
      throw new AuthorizationError(`${colleague.name || "That colleague"} may not approve a count that is off`);
    }
    approver = colleague;
  }
  if (approver && noted) return { approvedBy: approver.id };
  if (params.offline) return { needsApproval: true };
  throw new ApiError(
    `The count is ${Math.abs(params.totalVariance)} ${params.currency} off, more than the ${limit} allowed: say why, and someone who may approve it enters their PIN`,
    409,
    VARIANCE_APPROVAL_REQUIRED,
  );
}

/**
 * Shift R4: approve, from the back office, a close replayed from offline
 * whose count was off past the limit (`closing.needsApproval`). The route
 * holds `pos.approve_variance`; the session must be in the viewer's scope.
 */
export async function approveClosedVariance(params: {
  sessionId: string;
  userId: string;
  scope: LocationScope;
  /** Called when this call gave the approval, for the Activity log. */
  onApproved?: (approved: RegisterSessionRecord) => void;
  now?: Date;
}): Promise<RegisterSessionRecord> {
  const session = await loadSession({ sessionId: params.sessionId }, params.scope);
  if (session.status !== "closed" || session.closing?.needsApproval !== true) {
    throw new ValidationError("This drawer's count is not waiting for approval");
  }
  const approved = await withTransaction("register.approve_variance", async (tx) => {
    const rows = await tx
      .update(registerSessionClosings)
      .set({ approvedBy: idOf(params.userId), approvedAt: params.now ?? new Date(), needsApproval: false })
      .where(and(eq(registerSessionClosings.registerSessionId, session._id), eq(registerSessionClosings.needsApproval, true)))
      .returning({ id: registerSessionClosings.registerSessionId });
    if (rows.length === 0) return false;
    await tx.update(registerSessions).set({ updatedAt: new Date() }).where(eq(registerSessions._id, session._id));
    return true;
  });
  if (approved) {
    const updated = (await readRegisterSession(session._id))!;
    params.onApproved?.(updated);
    return updated;
  }
  // Someone else approved it meanwhile: hand back what is there.
  return loadSession({ sessionId: params.sessionId }, params.scope);
}

/** Shift R4 (G7): whether this seat may see what an open drawer should hold (Settings → POS "Blind close"). */
export async function seesExpectedCash(operator: { permissions: readonly string[] }): Promise<boolean> {
  const settings = await getSettingsLean();
  return !normalizePosSettings(settings.pos).blindClose || hasPermission(operator.permissions, "pos.view_expected_cash");
}

/**
 * Who reads the Register sessions screens, and which drawers. Every drawer at
 * the viewer's branches takes a manager's eye on the counts (`pos.view_expected_cash`)
 * or the sales figures (`reports.sales`); anyone else, a cashier, reads the
 * drawers they opened, closed or sold in.
 */
export interface DrawerReader {
  scope: LocationScope;
  /** The one person whose drawers are read; null for every drawer in scope. */
  onlyOf: string | null;
  /** An open drawer's running totals: not under a blind count (`seesExpectedCash`). */
  seesExpected: boolean;
}

export async function drawerReaderOf(viewer: { userId: string; scope: LocationScope; permissions: readonly string[] }): Promise<DrawerReader> {
  const every = hasPermission(viewer.permissions, ["pos.view_expected_cash", "reports.sales"]);
  return { scope: viewer.scope, onlyOf: every ? null : viewer.userId, seesExpected: await seesExpectedCash(viewer) };
}

/** The drawers a cashier worked: opened, closed, or rang a sale into (their row in the closing's `byCashier`). */
function drawersOf(userId: string): SQL {
  const id = idOf(userId);
  return or(
    eq(registerSessions.openedBy, id),
    eq(registerSessions.closedBy, id),
    sql`exists (select 1 from ${registerSessionClosings} where ${registerSessionClosings.registerSessionId} = ${registerSessions._id} and ${registerSessionClosings.byCashier} @> ${JSON.stringify([{ cashierId: id }])}::jsonb)`,
  )!;
}

/** One drawer for the Register sessions screens, or 404: outside the reader's branches, or not theirs. */
export async function loadReadableSession(id: string, reader: DrawerReader): Promise<RegisterSessionRecord> {
  const session = await loadSession(sessionRef(id), reader.scope);
  if (reader.onlyOf) {
    const [mine] = await db
      .select({ id: registerSessions._id })
      .from(registerSessions)
      .where(and(eq(registerSessions._id, session._id), drawersOf(reader.onlyOf)))
      .limit(1);
    if (!mine) throw new NotFoundError("Register session");
  }
  return session;
}

/**
 * Close the drawer with what the cashier counted, tender by tender. The
 * expected figures, the count and the variance are written down: the Z
 * report stays as it was. Idempotent on `requestId`; an already-closed
 * session is handed back as it is.
 */
export async function closeRegisterSession(params: {
  sessionId?: string | null;
  sessionKey?: string | null;
  counted: Partial<Record<TenderKind, number>>;
  /** Shift R2: the counted cash note by note; it must add up to `counted.cash`. */
  cashCount?: unknown;
  /** Shift R3: of the counted cash, what stays in the drawer for the next shift; the rest went to the safe or bank. Not recorded when not said. */
  cashLeft?: number | null;
  /** Shift R4: a colleague holding `pos.approve_variance` approves a count off past the limit with their PIN. */
  approval?: { userId: string; pin: string } | null;
  /**
   * Shift R4: a close replayed from the offline queue; past the limit with no approval it is kept, marked
   * for approval. Believed only with the server's pass for this register (lib/pos/offline-pass-registry.ts);
   * without it the close is checked as one made online.
   */
  offline?: boolean;
  /** Offline replay only: the server's pass the till queued the close with. */
  offlinePass?: string | null;
  /** Offline replay only: when the till says the drawer was closed; believed inside a valid pass's window. */
  claimedClosedAt?: string | null;
  note?: string;
  operator: PosOperator;
  requestId?: string;
  /** When the drawer was closed, for a caller that knows (the demo's history); a replay's comes from its pass. */
  closedAt?: Date;
  /** Called when this call closed the drawer (not a retry of a close already made), for the Activity log. */
  onClosed?: (closed: RegisterSessionRecord) => void;
  now?: Date;
}): Promise<RegisterSessionRecord> {
  const scope = scopeOfOperator(params.operator);
  const session = await loadSession(params, scope);
  if (session.status === "closed") return session;
  // At the till first: the right is read as this branch's till role has it (G6).
  assertOperatorAt(params.operator, { locationId: String(session.locationId), registerId: String(session.registerId) });
  if (!hasPermission(params.operator.permissions, "pos.close_register")) {
    throw new AuthorizationError("You cannot close a register");
  }
  const requestId = params.requestId ? assertRequestKey(params.requestId) : undefined;
  // A close from the offline queue is believed (its time, a count off kept for approval) only with the server's
  // pass, and only for a time after the drawer was opened.
  const passed = params.offline
    ? await verifiedOfflineTime({
        registerId: String(session.registerId),
        pass: params.offlinePass,
        claimedAt: params.claimedClosedAt,
        now: params.now ?? new Date(),
        windowMs: offlineWindowMs(normalizePosSettings((await getSettingsLean()).pos)),
      })
    : null;
  const vouched = passed && passed.at.getTime() >= new Date(session.openedAt).getTime() ? passed : null;

  const counted = zeroTenderTotals();
  for (const kind of TENDER_KINDS.filter(drawerMoneyTender)) {
    const value = params.counted[kind];
    if (value === undefined || value === null) continue;
    const amount = quantizeToCurrency(Number(value), session.currency);
    if (!Number.isFinite(amount) || amount < 0) throw new ValidationError(`Enter what was counted for ${kind}`);
    counted[kind] = amount;
  }
  if (params.counted.cash === undefined || params.counted.cash === null) {
    throw new ValidationError("Enter the cash counted in the drawer");
  }
  const cashCount = checkedCashCount(params.cashCount, counted.cash, session.currency, "cash counted");
  // Shift R3: recorded only when the till says it (its close always does); a close that does not
  // (an older till's replay, the API) leaves the next float with nothing to be checked against.
  const leftSaid = params.cashLeft !== undefined && params.cashLeft !== null;
  const cashLeft = leftSaid ? quantizeToCurrency(Number(params.cashLeft), session.currency) : undefined;
  if (cashLeft !== undefined && (!Number.isFinite(cashLeft) || cashLeft < 0 || cashLeft > counted.cash)) {
    throw new ValidationError("What stays in the drawer must be between nothing and the cash counted");
  }
  const split = cashLeft === undefined ? {} : { cashLeft, cashDropped: quantizeToCurrency(counted.cash - cashLeft, session.currency) };
  const closedAt = params.closedAt ?? vouched?.at ?? params.now ?? new Date();
  const closed = await withTransaction("register.close", async (tx) => {
    const rows = await tx
      .update(registerSessions)
      .set({ status: "closed", closedBy: params.operator.id, closedAt, ...(requestId ? { closeRequestId: requestId } : {}) })
      .where(and(eq(registerSessions._id, session._id), eq(registerSessions.status, "open")))
      .returning({ id: registerSessions._id });
    if (rows.length === 0) return false;
    const current = (await readRegisterSession(session._id, tx))!;
    const totals = await registerSessionTotals(current, tx);
    const variance = zeroTenderTotals();
    let totalVariance = 0;
    for (const kind of TENDER_KINDS.filter(drawerMoneyTender)) {
      // Only what was really counted is compared: a tender left blank reads as "as expected".
      const wasCounted = params.counted[kind] !== undefined && params.counted[kind] !== null;
      const value = wasCounted ? counted[kind] : totals.expected[kind];
      counted[kind] = value;
      variance[kind] = quantizeToCurrency(value - totals.expected[kind], session.currency);
      totalVariance += variance[kind];
    }
    const approval = await varianceApproval({
      totalVariance: quantizeToCurrency(totalVariance, session.currency),
      currency: session.currency,
      note: params.note,
      operator: params.operator,
      approval: params.approval,
      offline: vouched !== null,
      registerId: String(session.registerId),
    });
    const note = String(params.note || "").trim().slice(0, 1000);
    const closing: RegisterSessionClosingRecord = {
      expected: totals.expected,
      informational: totals.informational,
      counted,
      variance,
      totalVariance: quantizeToCurrency(totalVariance, session.currency),
      salesCount: totals.salesCount,
      grossSales: totals.grossSales,
      refunds: totals.refunds,
      cashIn: totals.cashIn,
      cashOut: totals.cashOut,
      receipts: totals.receipts,
      receiptsCash: totals.receiptsCash,
      coreDepositsIn: totals.coreDepositsIn,
      coreDepositsOut: totals.coreDepositsOut,
      hotelDeposits: totals.hotelDeposits,
      hotelDepositsCash: totals.hotelDepositsCash,
      hotelPayments: totals.hotelPayments,
      hotelPaymentsCash: totals.hotelPaymentsCash,
      hotelRefunds: totals.hotelRefunds,
      hotelRefundsCash: totals.hotelRefundsCash,
      byCashier: totals.byCashier,
      ...(note ? { note } : {}),
      ...(cashCount ? { cashCount } : {}),
      ...split,
      ...approval,
    };
    await insertSessionClosing(tx, session._id, closing);
    return true;
  });
  // accounting: register_close (closing.variance per tender is the over/short; cashOut/cashIn are the cash events already posted)
  if (closed) {
    const updated = (await readRegisterSession(session._id))!;
    await postRegisterCloseSafely(updated._id);
    params.onClosed?.(updated);
    return updated;
  }
  return loadSession({ sessionId: String(session._id) }, scope);
}

/**
 * The session a sale (or a balance payment) goes into.
 *
 * - With an id or key: it must be this register's. Open, it is used. Closed,
 *   it is used only for a sale replayed from the offline queue that was taken
 *   while it was open; a live sale against a closed drawer is refused, because
 *   the cashier is looking at a stale screen.
 * - Without one: none, unless Settings → POS requires an open drawer to sell,
 *   in which case the sale is refused, offline as online: a till that must
 *   open its drawer first names it on every sale it queues.
 */
export async function resolveSaleSession(params: {
  registerId: string | null;
  registerSessionId?: string | null;
  registerSessionKey?: string | null;
  required: boolean;
  isReplay: boolean;
  soldAt?: Date;
}): Promise<string | null> {
  const id = String(params.registerSessionId || "").trim();
  const key = String(params.registerSessionKey || "").trim();
  if (!id && !key) {
    if (params.required) {
      throw new ValidationError("Open the register before taking a sale");
    }
    return null;
  }
  const where = isValidId(id) ? eq(registerSessions._id, idOf(id)) : key ? eq(registerSessions.openRequestId, key) : null;
  const [session] = where
    ? await db
        .select({
          _id: registerSessions._id,
          registerId: registerSessions.registerId,
          status: registerSessions.status,
          openedAt: registerSessions.openedAt,
          closedAt: registerSessions.closedAt,
        })
        .from(registerSessions)
        .where(where)
        .limit(1)
    : [];
  if (!session || (params.registerId && String(session.registerId) !== idOf(params.registerId))) {
    if (params.isReplay) return null;
    throw new ValidationError("This register session was not found");
  }
  if (session.status === "open") return session._id;
  const soldAt = params.soldAt?.getTime();
  const tookPlaceWhileOpen =
    soldAt !== undefined &&
    soldAt >= new Date(session.openedAt).getTime() &&
    (!session.closedAt || soldAt <= new Date(session.closedAt).getTime());
  if (params.isReplay && tookPlaceWhileOpen) return session._id;
  if (params.isReplay) return null;
  throw new ValidationError("This register was closed. Open it again to keep selling.");
}

export interface RegisterSessionListQuery {
  locationId?: string;
  registerId?: string;
  status?: "open" | "closed";
  from?: Date;
  to?: Date;
  /** Who opened, and who closed, the drawer. */
  openedBy?: string;
  closedBy?: string;
  /** A closed drawer's count: `balanced` is no difference, `short` and `over` the two ways it can miss. An open drawer has no count. */
  result?: SessionCountResult;
  /** The start of the session number (the Z number). */
  search?: string;
  page?: number;
  limit?: number;
}

/** What each count result asks of a session's total variance, which is rounded to the currency when the drawer closes. */
function countResultCondition(result: SessionCountResult): SQL {
  const variance =
    result === "balanced"
      ? eq(registerSessionClosings.totalVariance, 0)
      : result === "short"
        ? lt(registerSessionClosings.totalVariance, 0)
        : gt(registerSessionClosings.totalVariance, 0);
  return sql`${registerSessions._id} in (select ${registerSessionClosings.registerSessionId} from ${registerSessionClosings} where ${variance})`;
}

/**
 * What the sessions list and its export both read: the viewer's branches and
 * registers, then the branch, register, status, opened-on range, who opened
 * and closed it, the count and the session number, as one condition on
 * `register_sessions`. `null` when the branch asked for is outside the
 * viewer's scope, so nothing can match.
 */
export function registerSessionListFilter(
  query: Pick<RegisterSessionListQuery, "locationId" | "registerId" | "status" | "from" | "to" | "openedBy" | "closedBy" | "result" | "search">,
  scope: LocationScope,
  /** A cashier's own drawers only (`drawerReaderOf`). */
  onlyOf?: string | null,
): SQL | null {
  const conditions: Array<SQL | undefined> = [onlyOf ? drawersOf(onlyOf) : undefined];
  if (query.locationId && isValidId(query.locationId)) {
    if (!canAccessLocation(scope, query.locationId)) return null;
    conditions.push(eq(registerSessions.locationId, idOf(query.locationId)));
  } else {
    conditions.push(inBranches(scope, registerSessions.locationId));
  }
  // Like the branch: a register outside the scope matches nothing, never replaces the scope's list.
  if (query.registerId && isValidId(query.registerId)) {
    if (!canAccessRegister(scope, query.registerId)) return null;
    conditions.push(eq(registerSessions.registerId, idOf(query.registerId)));
  } else if (scope.registerIds) {
    conditions.push(scope.registerIds.length ? inArray(registerSessions.registerId, scope.registerIds.map(idOf)) : sql`false`);
  }
  if (query.status) conditions.push(eq(registerSessions.status, query.status));
  if (query.from) conditions.push(gte(registerSessions.openedAt, query.from));
  if (query.to) conditions.push(lt(registerSessions.openedAt, query.to));
  if (query.openedBy && isValidId(query.openedBy)) conditions.push(eq(registerSessions.openedBy, idOf(query.openedBy)));
  if (query.closedBy && isValidId(query.closedBy)) conditions.push(eq(registerSessions.closedBy, idOf(query.closedBy)));
  if (query.result) conditions.push(countResultCondition(query.result));
  const term = String(query.search || "").trim();
  if (term) conditions.push(startsWithIgnoringCase(registerSessions.number, term));
  return and(...conditions) ?? sql`true`;
}

/** Sessions the reader may read, newest first. */
export async function listRegisterSessions(
  query: RegisterSessionListQuery,
  reader: DrawerReader,
): Promise<{ sessions: RegisterSessionRecord[]; total: number; page: number; limit: number }> {
  const filter = registerSessionListFilter(query, reader.scope, reader.onlyOf);
  if (!filter) return { sessions: [], total: 0, page: 1, limit: query.limit ?? 20 };
  const page = Math.max(1, Math.trunc(query.page ?? 1));
  const limit = Math.min(100, Math.max(1, Math.trunc(query.limit ?? 20)));
  const [rows, [counted]] = await Promise.all([
    db
      .select()
      .from(registerSessions)
      .where(filter)
      .orderBy(desc(registerSessions.openedAt), desc(registerSessions._id))
      .offset((page - 1) * limit)
      .limit(limit),
    db.select({ total: count() }).from(registerSessions).where(filter),
  ]);
  return { sessions: await registerSessionsOf(rows), total: counted?.total ?? 0, page, limit };
}
