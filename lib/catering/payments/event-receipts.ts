import { and, desc, eq, inArray, or } from "drizzle-orm";
import { db } from "@/lib/pg/client";
import { newId } from "@/lib/ids";
import { ctrEventReceipts, ctrEvents, customerReceipts, sales, type CtrEventReceiptRow, type CtrInstalmentStatus } from "@/lib/pg/schema";
import { withTransaction } from "@/lib/pg/transaction";
import { canAccessLocation } from "@/lib/access/scope";
import { ConflictError, NotFoundError, ValidationError } from "@/lib/api/errors";
import { audit } from "@/lib/audit";
import type { MoneyMethod } from "@/lib/accounting/money-methods";
import { recordCustomerReceipt, refundCustomerAdvance } from "@/lib/receivables/customer-receipts";
import type { CateringActor } from "../catering-actor";
import { readCateringSettings } from "../catering-settings";
import { lockEventInTx } from "../events/event-read";
import { cateringDrawerOf, type CateringDrawerInput } from "./catering-drawer";
import { CATERING_MONEY_KEYS, eventInScope, holdsKey, isLiveEventStatus, positiveMoney, receiptActorOf, requestKeyOf, requireKey, shopClock, textOrNull, type CateringEventRecord } from "./payment-access";
import { activeSchedule, ensureSchedule, eventReceiptRows, instalmentForPaymentInTx, instalmentStatus, receivedByInstalment } from "./payment-schedule";

/**
 * Catering C2 (D-806; 19-catering.md §২ row 5, §৫): the payments of an event taken at the desk, a refund owed after a
 * cancellation paid back by a person, and the event's money tab.
 *
 * - **A payment** (`takeEventPayment`): a customer receipt for the event's customer, by any of the shop's ways to take money
 *   (cash, card, bank, bKash, Nagad, other), paying no due: all of it is the customer's advance (`recordCustomerReceipt`, no
 *   new money path, as restaurant/booking-deposits.ts). Under the event's lock it is counted for its instalment (the one
 *   named, else the next with money left). One instalment takes several (part cash, the rest bKash). The person's key makes a
 *   second press record nothing. The event's open links are called off with it (§২ row 6): a link paid afterwards is kept as
 *   the customer's advance, unlinked.
 * - **A refund paid back** (`payBackEventRefund`): what a cancellation left owed on a receipt (`refund_status` pending, or an
 *   online refund that failed) given back by the person through the advance's refund (`refundCustomerAdvance`: out of a cash
 *   or bank account), then marked `done`.
 */

// Catering port: Posify's receipt methods (bKash and Nagad are recorded as bank or other, by the shop's tender settings).
const TAKE_METHODS: readonly MoneyMethod[] = ["cash", "card", "bank", "manual"];

export interface TakeEventPaymentInput extends CateringDrawerInput {
  instalmentId?: string | null;
  amount: number;
  method: MoneyMethod;
  reference?: string | null;
  /** A cash or bank account; none = where this method's money lands at the branch. */
  accountId?: string | null;
  /** The business day it was received; none = today. */
  day?: string | null;
  note?: string | null;
  clientRequestId: string;
}

export async function takeEventPayment(eventId: string, input: TakeEventPaymentInput, actor: CateringActor): Promise<EventPaymentsView> {
  requireKey(actor, CATERING_MONEY_KEYS.payments, "You cannot take an event's payments");
  const event = await eventInScope(eventId, actor);
  const key = requestKeyOf(input.clientRequestId);
  const requestKey = `${actor.operator.id}:${key}`;
  const [already] = await db.select({ id: ctrEventReceipts._id }).from(ctrEventReceipts).where(eq(ctrEventReceipts.requestKey, requestKey)).limit(1);
  if (already) return readEventPayments(event._id, actor);
  if (!isLiveEventStatus(event.status)) throw new ConflictError(`Event ${event.number} is ${event.status}: it takes no payment`, { status: event.status });
  if (!event.customerId) throw new ValidationError({ customerId: ["Name the event's customer first: the advance is theirs"] });
  if (!TAKE_METHODS.includes(input.method)) throw new ValidationError({ method: ["Cash, card, bank or other"] });
  const clock = await shopClock();
  const amount = clock.q(positiveMoney(input.amount, "amount"));
  // The instalment is chosen (and the plan built) before the money is taken, so a payment for an event with no plan is refused first.
  // Posmic D-817 (C6): the drawer the money goes into (open, the event's branch), checked before anything moves.
  const drawer = await cateringDrawerOf(input, event.locationId);
  const picked = await withTransaction("catering.payments.take.pick", async (tx) => instalmentForPaymentInTx(tx, (await lockEventInTx(tx, event._id)) as CateringEventRecord, input.instalmentId ?? null, clock.q));
  const receipt = await recordCustomerReceipt(
    {
      customerId: event.customerId,
      locationId: event.locationId,
      method: input.method,
      // In a drawer the money lands where the drawer counts it (the method's account at the branch), taken now.
      accountId: drawer ? null : (input.accountId ?? null),
      amount,
      day: drawer ? null : (input.day ?? null),
      ...(drawer ? { till: { registerId: drawer.registerId, registerSessionId: drawer.registerSessionId } } : {}),
      reference: textOrNull(input.reference, 120),
      note: `Advance for catering event ${event.number} (${picked.row.label})`,
      allocations: [],
      autoAllocate: false,
      requestKey,
    },
    receiptActorOf(actor, { drawer: Boolean(drawer) }),
  );
  if (receipt.allocations.length > 0) throw new ConflictError("The payment went to the customer's dues, not the event's advance");
  await withTransaction("catering.payments.take", async (tx) => {
    const locked = (await lockEventInTx(tx, event._id)) as CateringEventRecord;
    const [mine] = await tx.select({ id: ctrEventReceipts._id }).from(ctrEventReceipts).where(eq(ctrEventReceipts.receiptId, receipt.id)).limit(1);
    if (mine) return;
    // The event changed meanwhile (cancelled, closed): the money stays the customer's advance, listed for the manager.
    const linked = isLiveEventStatus(locked.status);
    await tx.insert(ctrEventReceipts).values({
      _id: newId(),
      eventId: locked._id,
      instalmentId: picked.row._id,
      kind: "receipt",
      status: linked ? "received" : "unlinked",
      customerId: event.customerId!,
      locationId: event.locationId,
      receiptId: receipt.id,
      receiptNumber: receipt.number,
      amount: receipt.amount,
      method: input.method,
      reference: textOrNull(input.reference, 120),
      note: linked ? textOrNull(input.note, 500) : `Taken while the event was ${locked.status}: kept as the customer's advance`,
      requestKey,
      createdBy: actor.operator.id,
    });
    await audit(
      actor.audit,
      {
        action: "PAYMENT",
        resource: "cateringPayment",
        resourceId: locked._id,
        resourceName: locked.number,
        metadata: { event: linked ? "payment_taken" : "payment_unlinked", instalment: picked.row.label, amount: receipt.amount, method: input.method, receiptId: receipt.id, receiptNumber: receipt.number },
      },
      { tx },
    );
  });
  return readEventPayments(event._id, actor);
}

export interface PayBackRefundInput extends CateringDrawerInput {
  method: MoneyMethod;
  accountId?: string | null;
  reference?: string | null;
  allowOverdraw?: boolean;
  clientRequestId: string;
}

/** A refund a cancellation left owed (or an online one that failed) paid back by the person; once per row. */
export async function payBackEventRefund(eventId: string, rowId: string, input: PayBackRefundInput, actor: CateringActor): Promise<EventPaymentsView> {
  requireKey(actor, CATERING_MONEY_KEYS.payments, "You cannot pay an event's refund back");
  const event = await eventInScope(eventId, actor);
  requestKeyOf(input.clientRequestId);
  const [row] = await db.select().from(ctrEventReceipts).where(and(eq(ctrEventReceipts._id, rowId), eq(ctrEventReceipts.eventId, event._id))).limit(1);
  if (!row || !row.receiptId) throw new NotFoundError("Payment");
  if (row.refundStatus === "done") return readEventPayments(event._id, actor);
  if (row.refundStatus !== "pending" && row.refundStatus !== "failed") throw new ConflictError("Nothing is owed back on this payment");
  if (!TAKE_METHODS.includes(input.method)) throw new ValidationError({ method: ["Cash, card, bank or other"] });
  const clock = await shopClock();
  const owed = clock.q(Number(row.refundAmount) - Number(row.refundedAmount));
  if (!(owed > 0)) throw new ConflictError("Nothing is owed back on this payment");
  // Posmic D-817 (C6): the cash goes out of the person's open drawer at the event's branch, when one is named.
  const drawer = await cateringDrawerOf(input, event.locationId);
  const receipt = await refundCustomerAdvance(
    row.receiptId,
    { amount: owed, method: input.method, accountId: drawer ? null : (input.accountId ?? null), reference: textOrNull(input.reference, 120), reason: `Catering event ${event.number} cancelled: advance paid back`, ...(input.allowOverdraw ? { allowOverdraw: true } : {}) },
    receiptActorOf(actor, { refund: true }),
    `catering-refund:${row._id}`,
  );
  const now = new Date();
  await withTransaction("catering.payments.refund.paid-back", async (tx) => {
    await tx
      .update(ctrEventReceipts)
      .set({
        refundStatus: "done",
        refundedAmount: clock.q(Number(row.refundedAmount) + owed),
        refundError: null,
        refundedAt: now,
        refundMethod: input.method,
        refundRegisterSessionId: drawer?.registerSessionId ?? null,
        updatedAt: now,
      })
      .where(and(eq(ctrEventReceipts._id, row._id), inArray(ctrEventReceipts.refundStatus, ["pending", "failed"])));
    await audit(actor.audit, { action: "REFUND", resource: "cateringPayment", resourceId: event._id, resourceName: event.number, metadata: { event: "refund_paid_back", amount: owed, method: input.method, receiptNumber: receipt.number, registerSessionId: drawer?.registerSessionId ?? null } }, { tx });
  });
  return readEventPayments(event._id, actor);
}

// ── The money tab ──────────────────────────────────────────────────────────────────────────────

export interface InstalmentView {
  id: string;
  seq: number;
  label: string;
  dueDay: string;
  amount: number;
  received: number;
  left: number;
  /** Posmic D-817 (C8): `closed` or `cancelled` once the event is: what was left is no longer asked for. */
  status: CtrInstalmentStatus | "closed" | "cancelled";
  overdue: boolean;
  waivedReason: string | null;
  remindedAt: string | null;
}

export interface EventReceiptView {
  id: string;
  instalmentId: string | null;
  kind: "receipt" | "link";
  status: "open" | "received" | "cancelled" | "unlinked";
  amount: number;
  method: string | null;
  reference: string | null;
  receiptId: string | null;
  receiptNumber: string | null;
  requestId: string | null;
  payUrl: string | null;
  linkStatus: string | null;
  linkExpiresAt: string | null;
  applied: number;
  kept: number;
  refundAmount: number;
  refunded: number;
  refundStatus: "pending" | "done" | "failed" | null;
  refundError: string | null;
  note: string | null;
  createdAt: string;
}

export interface EventPaymentsView {
  eventId: string;
  number: string;
  status: string;
  currency: string;
  contractTotal: number;
  /** Counted for the instalments. */
  received: number;
  /** Of it, still the customer's advance for this event (not applied, kept or owed back). */
  held: number;
  /** The contract less what was received; posmic D-817 (C8): once closed, the final bill's due; once cancelled, nothing. */
  left: number;
  /** The final bill's due once the event is closed, else null. */
  billDue: number | null;
  minAdvancePercent: number;
  minAdvance: number;
  advanceMet: boolean;
  saleId: string | null;
  instalments: InstalmentView[];
  receipts: EventReceiptView[];
  /** Money that came by a called-off link or after a cancel: the customer's advance, joined to nothing. */
  unlinked: EventReceiptView[];
  /** Refunds a cancellation left owed, or that failed online. */
  refundsOwed: EventReceiptView[];
  can: { take: boolean; link: boolean; waive: boolean; plan: boolean; cancel: boolean; close: boolean };
}

/** What a receipt row still holds for the event (not applied to the sale, kept or owed back). */
export function heldOf(row: Pick<CtrEventReceiptRow, "status" | "amount" | "appliedAmount" | "keptAmount" | "refundAmount">): number {
  if (row.status !== "received") return 0;
  return Math.max(0, Number(row.amount) - Number(row.appliedAmount) - Number(row.keptAmount) - Number(row.refundAmount));
}

// Catering port: no pay links (online payments are not ported): payUrl, linkStatus and linkExpiresAt are always null.
function receiptView(row: CtrEventReceiptRow): EventReceiptView {
  return {
    id: row._id,
    instalmentId: row.instalmentId ?? null,
    kind: row.kind,
    status: row.status,
    amount: Number(row.amount),
    method: row.method ?? null,
    reference: row.reference ?? null,
    receiptId: row.receiptId ?? null,
    receiptNumber: row.receiptNumber ?? null,
    requestId: row.requestId ?? null,
    payUrl: null,
    linkStatus: null,
    linkExpiresAt: null,
    applied: Number(row.appliedAmount),
    kept: Number(row.keptAmount),
    refundAmount: Number(row.refundAmount),
    refunded: Number(row.refundedAmount),
    refundStatus: row.refundStatus ?? null,
    refundError: row.refundError ?? null,
    note: row.note ?? null,
    createdAt: (row.createdAt instanceof Date ? row.createdAt : new Date(row.createdAt as unknown as string)).toISOString(),
  };
}

export async function readEventPayments(eventId: string, actor: CateringActor): Promise<EventPaymentsView> {
  requireKey(actor, CATERING_MONEY_KEYS.view, "You cannot see catering events");
  const event = await eventInScope(eventId, actor);
  if (event.termsId && !(await activeSchedule(event._id)).length && isLiveEventStatus(event.status)) await ensureSchedule(event._id);
  const clock = await shopClock();
  const settings = await readCateringSettings();
  const plan = await activeSchedule(event._id);
  const rows = await eventReceiptRows(event._id);
  const byInstalment = receivedByInstalment(rows);
  // Posmic D-817 (C8): a closed or cancelled event asks for no instalment any more: the final bill (or the cancellation) settled it.
  const ended = event.status === "closed" || event.status === "cancelled" ? (event.status as "closed" | "cancelled") : null;
  const instalments: InstalmentView[] = plan.map((row) => {
    const received = clock.q(byInstalment.get(row._id) ?? 0);
    const own = instalmentStatus(row, received, clock.q);
    const status = ended && (own === "due" || own === "part_paid") ? ended : own;
    return {
      id: row._id,
      seq: row.seq,
      label: row.label,
      dueDay: String(row.dueDay),
      amount: Number(row.amount),
      received,
      left: ended ? 0 : Math.max(0, clock.q(Number(row.amount) - received)),
      status,
      overdue: (status === "due" || status === "part_paid") && String(row.dueDay) < clock.today,
      waivedReason: row.waivedReason ?? null,
      remindedAt: row.remindedAt ? row.remindedAt.toISOString() : null,
    };
  });
  const views = rows.map((row) => receiptView(row));
  const received = clock.q(rows.filter((row) => row.status === "received").reduce((sum, row) => sum + Number(row.amount), 0));
  const held = clock.q(rows.reduce((sum, row) => sum + heldOf(row), 0));
  const contractTotal = clock.q(Number(event.contractTotal ?? 0));
  const minAdvancePercent = Number(settings.minAdvancePercent ?? 30);
  const minAdvance = clock.q((contractTotal * minAdvancePercent) / 100);
  const [bill] = event.status === "closed" && event.saleId ? await db.select({ due: sales.due }).from(sales).where(eq(sales._id, event.saleId)).limit(1) : [];
  const billDue = bill ? clock.q(Math.max(0, Number(bill.due ?? 0))) : null;
  return {
    eventId: event._id,
    number: event.number,
    status: event.status,
    currency: clock.currency,
    contractTotal,
    received,
    held,
    left: ended === "cancelled" ? 0 : ended === "closed" ? (billDue ?? 0) : Math.max(0, clock.q(contractTotal - received)),
    billDue,
    minAdvancePercent,
    minAdvance,
    // Nothing is met before there is a contract to ask an advance of.
    advanceMet: contractTotal > 0 && received >= minAdvance,
    saleId: event.saleId ?? null,
    instalments,
    receipts: views.filter((view) => view.status !== "unlinked"),
    unlinked: views.filter((view) => view.status === "unlinked"),
    refundsOwed: views.filter((view) => view.refundStatus === "pending" || view.refundStatus === "failed"),
    can: {
      take: holdsKey(actor, CATERING_MONEY_KEYS.payments) && isLiveEventStatus(event.status),
      link: false,
      waive: holdsKey(actor, CATERING_MONEY_KEYS.payments) && isLiveEventStatus(event.status),
      plan: holdsKey(actor, CATERING_MONEY_KEYS.payments) && isLiveEventStatus(event.status),
      cancel: holdsKey(actor, CATERING_MONEY_KEYS.cancel) && event.status !== "closed" && event.status !== "cancelled",
      close: holdsKey(actor, CATERING_MONEY_KEYS.close) && event.status === "served",
    },
  };
}

export interface CateringMoneyAttentionRow extends EventReceiptView {
  eventId: string;
  eventNumber: string;
}

/**
 * The manager's list (§২ row 6, §৫ "Cancel"): money that came by a called-off link or after a cancel (the customer's advance,
 * joined to no event), and refunds still owed or failed online. Newest first, in the person's branches.
 */
export async function cateringMoneyAttention(actor: CateringActor): Promise<CateringMoneyAttentionRow[]> {
  requireKey(actor, CATERING_MONEY_KEYS.payments, "You cannot see catering payments");
  const rows = await db
    .select({ row: ctrEventReceipts, number: ctrEvents.number, open: customerReceipts.unallocatedAmount })
    .from(ctrEventReceipts)
    .innerJoin(ctrEvents, eq(ctrEvents._id, ctrEventReceipts.eventId))
    .leftJoin(customerReceipts, eq(customerReceipts._id, ctrEventReceipts.receiptId))
    .where(or(eq(ctrEventReceipts.status, "unlinked"), inArray(ctrEventReceipts.refundStatus, ["pending", "failed"])))
    .orderBy(desc(ctrEventReceipts.updatedAt))
    .limit(200);
  return rows
    .filter(({ row }) => canAccessLocation({ locationIds: actor.scope.locationIds, registerIds: null }, row.locationId))
    // Unlinked money the customer's advance no longer holds (used on another sale, paid back) is off the list.
    .filter(({ row, open }) => row.status !== "unlinked" || Number(open ?? 0) > 0)
    .map(({ row, number }) => ({ ...receiptView(row), eventId: row.eventId, eventNumber: number }));
}
