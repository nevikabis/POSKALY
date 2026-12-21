/**
 * The vocabulary of the purchasing documents: what each can be, as the models,
 * the rules (po-rules, bill-rules) and the screens' badges read it.
 * Client-safe and runtime-free.
 */

/**
 * A purchase order's life: a draft is edited, sent (sending is approving it,
 * `purchasing.approve`), then received in one go or in parts. `closed` ends it
 * by hand (the rest will not come, or it is done with); `cancelled` ends it
 * before anything arrived.
 */
export const PURCHASE_ORDER_STATUSES = ["draft", "sent", "partially_received", "received", "closed", "cancelled"] as const;
export type PurchaseOrderStatus = (typeof PURCHASE_ORDER_STATUSES)[number];

/** What the order's history records (`receipt_reversed`: a goods receipt on it was undone, its units are due again). */
export const PURCHASE_ORDER_EVENT_TYPES = ["created", "edited", "sent", "returned_to_draft", "received", "receipt_reversed", "closed", "cancelled"] as const;
export type PurchaseOrderEventType = (typeof PURCHASE_ORDER_EVENT_TYPES)[number];

/** How much of a goods receipt has been billed (a cache of its lines' billed quantities). */
export const GOODS_RECEIPT_BILLING_STATUSES = ["unbilled", "partially_billed", "billed"] as const;
export type GoodsReceiptBillingStatus = (typeof GOODS_RECEIPT_BILLING_STATUSES)[number];

/**
 * A supplier bill by what is left to pay: payments and debit notes both bring
 * it down. `void`: recorded by mistake and undone (nothing paid or credited on
 * it); it owes nothing, its goods can be billed again and its journal is reversed.
 */
export const SUPPLIER_BILL_STATUSES = ["unpaid", "partially_paid", "paid", "void"] as const;
export type SupplierBillStatus = (typeof SUPPLIER_BILL_STATUSES)[number];

/**
 * A bill line is goods received on a goods receipt (it cannot bill more than
 * arrived) or a charge with no stock behind it: a service, freight, a fee.
 * A bill with goods lines is billed against receipts; one with charges only
 * is a direct bill.
 */
export const SUPPLIER_BILL_LINE_KINDS = ["goods", "charge"] as const;
export type SupplierBillLineKind = (typeof SUPPLIER_BILL_LINE_KINDS)[number];

export const SUPPLIER_BILL_KINDS = ["receipts", "direct"] as const;
export type SupplierBillKind = (typeof SUPPLIER_BILL_KINDS)[number];

/** Why goods go back to a supplier. */
export const PURCHASE_RETURN_REASONS = ["damaged", "wrong_item", "expired", "excess", "quality", "other"] as const;
export type PurchaseReturnReason = (typeof PURCHASE_RETURN_REASONS)[number];
