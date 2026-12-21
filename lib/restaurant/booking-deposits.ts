import "server-only";

import { and, eq, isNull } from "drizzle-orm";
import { ConflictError, ValidationError } from "@/lib/api/errors";
import type { MoneyMethod } from "@/lib/accounting/money-methods";
import { auditInTransaction } from "@/lib/audit";
import { db } from "@/lib/pg/client";
import { customerReceipts, rstBookings } from "@/lib/pg/schema";
import { withTransaction } from "@/lib/pg/transaction";
import { recordCustomerReceipt, refundCustomerAdvance, type ReceiptActor } from "@/lib/receivables/customer-receipts";
import { bookingFacts, emitBookingUpdated, readBooking, requireBooking, type BookingView } from "./bookings";
import type { TabActor } from "./restaurant-actor";
import { scopeOfActor, textOrNull } from "./tab-store";

/**
 * A booking's deposit (CG-18, D-463; docs/client-gap-plan.md). No new money path: each step is the receivables' own.
 *
 * - **Taken**: a customer receipt for the booking's customer (`recordCustomerReceipt`, record-only by any tender kind
 *   the business takes, at the till into the drawer or in the back office), paying no due, so all of it is the
 *   customer's advance (`customer_advances`, the deposit liability); its journal is posted after commit as every
 *   receipt's. The booking then names it (`deposit_receipt_id`, `held`). A booking needs its customer for a deposit.
 *  *   (`keepCustomerAdvanceInTx`: Dr customer_advances / Cr Booking deposits kept) or leaves it owed, as Settings →
 *   Restaurant says (bookings.ts `depositOnClose`).
 * - **Paid back**: an owed (or still held) deposit goes out through the advance's refund (`refundCustomerAdvance`,
 *   `sales.receipt` and `accounting.transfers`, out of a cash or bank account); the booking marks it `refunded`.
 *
 * Every step leaves its Activity-log rows: the receipt's own, and the booking's (`restaurantBooking`).
 */

/** The receipts' actor for the person at hand: an owner holds every key. */
function receiptActorOf(actor: TabActor): ReceiptActor {
  return {
    userId: actor.operator.id,
    name: actor.operator.name,
    scope: scopeOfActor(actor),
    permissions: actor.operator.permissions,
    audit: actor.audit,
  };
}

export interface TakeDepositInput {
  amount: number;
  /** The tender kind it was paid by (cash, card, bank, a wallet, other): record-only. */
  method: MoneyMethod;
  reference?: string | null;
  /** At the till: its register (and its open session), so cash joins the drawer's count; none in the back office. */
  registerId?: string | null;
  registerSessionId?: string | null;
  registerSessionKey?: string | null;
  /** The device's key: the same key again takes nothing twice. */
  clientRequestId: string;
}

const REQUEST_KEY = /^[A-Za-z0-9_-]{8,64}$/;

function keyOf(value: unknown): string {
  const key = typeof value === "string" ? value.trim() : "";
  if (!REQUEST_KEY.test(key)) throw new ValidationError({ clientRequestId: ["Send the request's key"] });
  return key;
}

/** Takes a deposit for a booking still expected: a receipt left as the customer's advance, named by the booking. */
export async function takeBookingDeposit(actor: TabActor, bookingId: string, input: TakeDepositInput, options: { now?: Date } = {}): Promise<BookingView> {
  const now = options.now ?? new Date();
  const booking = await requireBooking(actor, bookingId);
  const key = keyOf(input.clientRequestId);
  if (booking.deposit) {
    // The same take again answers the booking; another is refused.
    const [receipt] = await db.select({ requestKey: customerReceipts.requestKey }).from(customerReceipts).where(eq(customerReceipts._id, booking.deposit.receiptId)).limit(1);
    if (receipt?.requestKey === `${actor.operator.id}:${key}`) return booking;
    throw new ConflictError("This booking already has a deposit", { deposit: booking.deposit.status });
  }
  if (booking.status !== "booked") throw new ConflictError(`A deposit is taken while the booking is expected; it is ${booking.status}`, { status: booking.status });
  if (!booking.customerId) throw new ValidationError({ customerId: ["Name the booking's customer first: a deposit is theirs"] });
  if (typeof input.amount !== "number" || !Number.isFinite(input.amount) || input.amount <= 0) throw new ValidationError({ amount: ["A deposit is more than nothing"] });
  const receipt = await recordCustomerReceipt(
    {
      customerId: booking.customerId,
      locationId: booking.locationId,
      method: input.method,
      amount: input.amount,
      reference: input.reference ?? null,
      note: `Deposit for the booking of ${booking.name} on ${booking.startsAt.toISOString().slice(0, 16).replace("T", " ")} UTC`,
      allocations: [],
      autoAllocate: false,
      till: input.registerId ? { registerId: input.registerId, registerSessionId: input.registerSessionId ?? null, registerSessionKey: input.registerSessionKey ?? null } : null,
      requestKey: `${actor.operator.id}:${key}`,
    },
    receiptActorOf(actor),
  );
  if (receipt.unallocatedAmount <= 0 || receipt.allocations.length > 0) throw new ConflictError("The payment went to the customer's dues, not a deposit");
  const linked = await withTransaction("restaurant.booking.deposit", async (tx) => {
    const [row] = await tx
      .update(rstBookings)
      .set({ depositAmount: receipt.amount, depositReceiptId: receipt.id, depositStatus: "held", depositSaleId: null, depositSettledAt: null, updatedAt: now })
      .where(and(eq(rstBookings._id, booking.id), eq(rstBookings.status, "booked"), isNull(rstBookings.depositReceiptId)))
      .returning();
    if (!row) return false;
    await auditInTransaction(tx, actor.audit, {
        action: "UPDATE",
        resource: "restaurantBooking",
        resourceId: row._id,
        resourceName: row.name,
        metadata: { ...bookingFacts(row), event: "deposit_taken", deposit: { amount: receipt.amount, receiptId: receipt.id, receiptNumber: receipt.number, method: receipt.method } },
      });
    await emitBookingUpdated(tx, { id: row._id, locationId: row.locationId, tableId: row.tableId ?? null, status: row.status, startsAt: row.startsAt }, now);
    return true;
  });
  // The booking changed meanwhile (seated, cancelled, another deposit): the money stays the customer's advance.
  if (!linked) throw new ConflictError(`The booking changed meanwhile: the money is kept as ${receipt.customer.name}'s advance on ${receipt.number}`, { receiptId: receipt.id });
  return (await readBooking(booking.id))!;
}

export interface RefundDepositInput {
  method: MoneyMethod;
  /** The cash or bank account it leaves; none = where this method's money lands at the receipt's branch. */
  accountId?: string | null;
  reference?: string | null;
  reason: string;
  allowOverdraw?: boolean;
  clientRequestId: string;
}

/**
 * Pays a deposit back (owed after a cancellation, or held on a booking not seated): the advance's refund
 * (`refundCustomerAdvance`: `sales.receipt` and `accounting.transfers`), then the booking marks it `refunded`. The
 * same key again pays nothing twice.
 */
export async function refundBookingDeposit(actor: TabActor, bookingId: string, input: RefundDepositInput, options: { now?: Date } = {}): Promise<BookingView> {
  const now = options.now ?? new Date();
  const booking = await requireBooking(actor, bookingId);
  const key = keyOf(input.clientRequestId);
  const deposit = booking.deposit;
  if (!deposit) throw new ValidationError("This booking has no deposit");
  if (deposit.status === "refunded") return booking;
  const payable = deposit.status === "owed" || (deposit.status === "held" && booking.status !== "seated");
  if (!payable) throw new ConflictError(`This deposit is ${deposit.status}: nothing is owed back`, { deposit: deposit.status });
  const reason = textOrNull(input.reason, 500);
  if (!reason) throw new ValidationError({ reason: ["Say why the deposit is paid back"] });
  const receipt = await refundCustomerAdvance(
    deposit.receiptId,
    { amount: deposit.amount, method: input.method, accountId: input.accountId ?? null, reference: input.reference ?? null, reason, allowOverdraw: input.allowOverdraw },
    receiptActorOf(actor),
    `booking-deposit-refund-${key}`,
  );
  await withTransaction("restaurant.booking.deposit.refund", async (tx) => {
    const [row] = await tx
      .update(rstBookings)
      .set({ depositStatus: "refunded", depositSettledAt: now, updatedAt: now })
      .where(and(eq(rstBookings._id, booking.id), eq(rstBookings.depositReceiptId, deposit.receiptId)))
      .returning();
    if (!row) return;
    await auditInTransaction(tx, actor.audit, {
        action: "REFUND",
        resource: "restaurantBooking",
        resourceId: row._id,
        resourceName: row.name,
        changes: { before: { deposit: deposit.status }, after: { deposit: "refunded" } },
        metadata: { ...bookingFacts(row), event: "deposit_refunded", deposit: { amount: deposit.amount, receiptId: deposit.receiptId, receiptNumber: receipt.number, method: input.method }, reason },
      });
    await emitBookingUpdated(tx, { id: row._id, locationId: row.locationId, tableId: row.tableId ?? null, status: row.status, startsAt: row.startsAt }, now);
  });
  return (await readBooking(booking.id))!;
}

// Applying a held deposit to the tab's payment (posmic heldDepositOfTab / applyDepositToSale) is not ported:
// posify has no applyAdvanceToSaleInTx yet. A held deposit stays the customer's advance, usable at the till.
