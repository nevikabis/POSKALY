import { sql } from "drizzle-orm";
import { check, date, foreignKey, index, smallint, text, uniqueIndex, varchar } from "drizzle-orm/pg-core";
import { at, idPk, idRef, money, timestamps , table } from "../columns";
import { ctrEvents } from "./catering";
import { customers } from "./parties";

/**
 * Catering lane C2 (D-806; docs/business-types/19-catering.md §২ rows 5–7 and 15, §৪, §৫, §৯). An event's money: its
 * instalments and every payment that came in for them. No new money path: each payment is a customer receipt
 * (`recordCustomerReceipt`, the customer's advance, a liability) and these rows only say which instalment it counts for.
 *
 * - `ctr_payment_schedule`: the instalments of an event, built from its accepted terms (`ctr_event_terms`): a due day, an
 *   amount, a label, a waiver with its reason. Its status is worked out from the receipts (`due / part_paid / paid / waived`),
 *   never stored. A new accepted revision rebuilds the plan: the old rows are voided (`state = 'void'`), never deleted.
 * - `ctr_event_receipts`: one row per payment for the event: a receipt taken at the desk, or a pay link (a payment request
 *   of kind `catering_event`) and then the receipt its money became. `status`: `open` (a link waiting), `received` (counted
 *   for its instalment), `cancelled` (a link called off: cash was taken, the event was cancelled), `unlinked` (money that
 *   came by an old link or after a cancel: it stays the customer's advance, joined to nothing, listed for the manager).
 *   What happened to the money after: applied to the final sale, kept on a cancellation, refunded (`refund_status`
 *   `pending / done / failed`: an online refund that fails stays the customer's advance and is listed).
 */

export const CTR_SCHEDULE_STATES = ["active", "void"] as const;
export type CtrScheduleState = (typeof CTR_SCHEDULE_STATES)[number];
/** Worked out from the receipts, never stored (the contract and the screens show it). */
export const CTR_INSTALMENT_STATUSES = ["due", "part_paid", "paid", "waived"] as const;
export type CtrInstalmentStatus = (typeof CTR_INSTALMENT_STATUSES)[number];
export const CTR_RECEIPT_KINDS = ["receipt", "link"] as const;
export type CtrReceiptKind = (typeof CTR_RECEIPT_KINDS)[number];
export const CTR_RECEIPT_STATUSES = ["open", "received", "cancelled", "unlinked"] as const;
export type CtrReceiptStatus = (typeof CTR_RECEIPT_STATUSES)[number];
export const CTR_REFUND_STATUSES = ["pending", "done", "failed"] as const;
export type CtrRefundStatus = (typeof CTR_REFUND_STATUSES)[number];

const oneOf = (column: unknown, values: readonly string[]) => sql`${column} in (${sql.raw(values.map((value) => `'${value}'`).join(", "))})`;
const nullOrOneOf = (column: unknown, values: readonly string[]) => sql`${column} is null or ${column} in (${sql.raw(values.map((value) => `'${value}'`).join(", "))})`;

export const ctrPaymentSchedule = table(
  "ctr_payment_schedule",
  {
    _id: idPk(),
    eventId: idRef().notNull(),
    /** The accepted terms the plan was built from (`ctr_event_terms._id`). */
    termsId: idRef(),
    /** 1, 2, 3 … in the order they fall due. */
    seq: smallint().notNull(),
    label: varchar({ length: 120 }).notNull(),
    dueDay: date({ mode: "string" }).notNull(),
    amount: money().notNull(),
    waivedAt: at(),
    waivedReason: varchar({ length: 500 }),
    waivedBy: idRef(),
    /** The reminder SMS went for this instalment (once). */
    remindedAt: at(),
    state: text().$type<CtrScheduleState>().notNull().default("active"),
    createdBy: idRef(),
    ...timestamps(),
  },
  (t) => [
    check("ctr_payment_schedule_state_check", oneOf(t.state, CTR_SCHEDULE_STATES)),
    check("ctr_payment_schedule_amount_check", sql`${t.amount} >= 0`),
    check("ctr_payment_schedule_seq_check", sql`${t.seq} >= 1`),
    check("ctr_payment_schedule_waived_check", sql`(${t.waivedAt} is null) = (${t.waivedReason} is null)`),
    uniqueIndex("ctr_payment_schedule_seq_key").on(t.eventId, t.seq).where(sql`${t.state} = 'active'`),
    index("ctr_payment_schedule_event_idx").on(t.eventId),
    index("ctr_payment_schedule_due_idx").on(t.dueDay).where(sql`${t.state} = 'active' and ${t.waivedAt} is null`),
    foreignKey({ name: "ctr_payment_schedule_event_id_fkey", columns: [t.eventId], foreignColumns: [ctrEvents._id] }),
  ],
);

export const ctrEventReceipts = table(
  "ctr_event_receipts",
  {
    _id: idPk(),
    eventId: idRef().notNull(),
    /** The instalment it counts for; null for money that is not joined to the event (`unlinked`). */
    instalmentId: idRef(),
    kind: text().$type<CtrReceiptKind>().notNull(),
    status: text().$type<CtrReceiptStatus>().notNull(),
    customerId: idRef().notNull(),
    locationId: idRef().notNull(),
    /** The customer receipt (once the money is in). */
    receiptId: idRef(),
    receiptNumber: varchar({ length: 40 }),
    /** The payment request of a pay link. */
    requestId: idRef(),
    amount: money().notNull(),
    /** cash, card, bank, bkash, nagad, manual, paymate (the receipt's own method). */
    method: varchar({ length: 40 }),
    reference: varchar({ length: 120 }),
    /** Of the money: applied to the final sale, kept on a cancellation, given back. */
    appliedAmount: money().notNull().default(0),
    keptAmount: money().notNull().default(0),
    /** Owed back after a cancellation (pending), and what went back. */
    refundAmount: money().notNull().default(0),
    refundedAmount: money().notNull().default(0),
    refundStatus: text().$type<CtrRefundStatus>(),
    refundError: varchar({ length: 300 }),
    refundedAt: at(),
    /** Posmic D-817 (C6): how a refund was paid back by a person, and the drawer it left (its cash out of that drawer's expected cash). */
    refundMethod: varchar({ length: 40 }),
    refundRegisterSessionId: idRef(),
    note: varchar({ length: 500 }),
    /** `<userId>:<key>` of the person's request: the same take records once. */
    requestKey: varchar({ length: 200 }),
    createdBy: idRef(),
    ...timestamps(),
  },
  (t) => [
    check("ctr_event_receipts_kind_check", oneOf(t.kind, CTR_RECEIPT_KINDS)),
    check("ctr_event_receipts_status_check", oneOf(t.status, CTR_RECEIPT_STATUSES)),
    check("ctr_event_receipts_refund_status_check", nullOrOneOf(t.refundStatus, CTR_REFUND_STATUSES)),
    check("ctr_event_receipts_amount_check", sql`${t.amount} > 0 and ${t.appliedAmount} >= 0 and ${t.keptAmount} >= 0 and ${t.refundAmount} >= 0 and ${t.refundedAmount} >= 0`),
    check("ctr_event_receipts_money_check", sql`${t.appliedAmount} + ${t.keptAmount} + ${t.refundedAmount} <= ${t.amount}`),
    check("ctr_event_receipts_link_check", sql`${t.kind} <> 'link' or ${t.requestId} is not null`),
    check("ctr_event_receipts_received_check", sql`${t.status} not in ('received', 'unlinked') or ${t.receiptId} is not null`),
    check("ctr_event_receipts_instalment_check", sql`${t.status} = 'unlinked' or ${t.instalmentId} is not null`),
    uniqueIndex("ctr_event_receipts_receipt_key").on(t.receiptId).where(sql`${t.receiptId} is not null`),
    uniqueIndex("ctr_event_receipts_request_key").on(t.requestId).where(sql`${t.requestId} is not null`),
    uniqueIndex("ctr_event_receipts_request_key_key").on(t.requestKey).where(sql`${t.requestKey} is not null`),
    index("ctr_event_receipts_event_idx").on(t.eventId),
    index("ctr_event_receipts_instalment_idx").on(t.instalmentId),
    index("ctr_event_receipts_attention_idx").on(t.status, t.refundStatus),
    foreignKey({ name: "ctr_event_receipts_event_id_fkey", columns: [t.eventId], foreignColumns: [ctrEvents._id] }),
    foreignKey({ name: "ctr_event_receipts_instalment_id_fkey", columns: [t.instalmentId], foreignColumns: [ctrPaymentSchedule._id] }),
    foreignKey({ name: "ctr_event_receipts_customer_id_fkey", columns: [t.customerId], foreignColumns: [customers._id] }),
  ],
);

export type CtrPaymentScheduleRow = typeof ctrPaymentSchedule.$inferSelect;
export type CtrEventReceiptRow = typeof ctrEventReceipts.$inferSelect;
