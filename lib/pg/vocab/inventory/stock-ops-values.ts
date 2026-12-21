/**
 * posify-cloud (CG-44, D-497): the vocabulary of picking lists, warranty claims and trade-ins
 * (schema/stock-ops.ts types its columns with it). Client-safe: the screens import it too.
 */

/** CG3 W4-T13: `delivery` is a sales order's delivery that is ready (W3-T9): the warehouse picks it before it leaves. */
export const PICKING_SOURCE_KINDS = ["transfer", "quotation", "order", "delivery"] as const;
export type PickingSourceKind = (typeof PICKING_SOURCE_KINDS)[number];

export const PICKING_LIST_STATUSES = ["confirmed", "superseded"] as const;
export type PickingListStatus = (typeof PICKING_LIST_STATUSES)[number];

export const WARRANTY_CLAIM_STATUSES = ["received", "with_supplier", "repaired", "replaced", "refunded", "rejected", "returned"] as const;
export type WarrantyClaimStatus = (typeof WARRANTY_CLAIM_STATUSES)[number];

/** What became of the faulty unit a replacement took in: still held, back with the supplier, written off, or back on the shelf. */
export const WARRANTY_FAULTY_STATES = ["held", "to_supplier", "written_off", "restocked"] as const;
export type WarrantyFaultyState = (typeof WARRANTY_FAULTY_STATES)[number];

export const WARRANTY_EVENT_KINDS = ["status", "note", "faulty"] as const;
export type WarrantyEventKind = (typeof WARRANTY_EVENT_KINDS)[number];

export const TRADE_IN_CONDITIONS = ["as_new", "good", "fair", "poor"] as const;
export type TradeInCondition = (typeof TRADE_IN_CONDITIONS)[number];

export const TRADE_IN_STATUSES = ["in_stock", "reversed"] as const;
export type TradeInStatus = (typeof TRADE_IN_STATUSES)[number];
