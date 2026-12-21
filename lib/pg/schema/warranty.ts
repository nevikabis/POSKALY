import { sql } from "drizzle-orm";
import { boolean, check, date, foreignKey, index, integer, jsonb, text, unique, uniqueIndex, varchar } from "drizzle-orm/pg-core";
import { table, at, cost, idPk, idRef, money, qty, timestamps } from "../columns";
import { locations, products, productVariants } from "./catalog";
import { users as staff } from "./identity";
import { customers, suppliers } from "./parties";
import { saleLines, saleReturns, sales } from "./sales";
import { purchaseReturns, stockAdjustments, stockSerials } from "./stock";

/**
 * posify-cloud (CG-44, D-497): the inventory work Posify did not have.
 *
 * - `picking_lists` and their lines: a pick confirmed against a document whose
 *   goods are taken off the shelves (a transfer out, a quotation being turned
 *   into a sale, an order held on the server): what was asked for, from which
 *   bin, and what was picked. Confirming moves no stock; the document's own
 *   posting does. A list printed but never confirmed is not stored: it is
 *   worked out from the document each time. A second confirmation supersedes
 *   the first (closed, never deleted).
 * - `reorder_rules`: lead time and safety days per supplier, or per product
 *   with its minimum order and pack (the multiple it is ordered in). The
 *   reorder suggestions read them; a product's rule wins over its supplier's.
 * - `warranty_claims` and `warranty_claim_events`: a customer's claim on a
 *   unit sold, numbered in its transaction (`WC-…`), each step audited with
 *   its note (the events are append-only). A replacement moves stock through
 *   the single stock writer; the faulty unit is held in stock, reserved
 *   (`stock_reservations` holder `warranty_claim`), so it is never available
 *   to sell, until it goes back to the supplier, is written off or restocked.
 * - `trade_ins`: an item a customer traded in at a sale, paid as the
 *   `trade_in` tender; written by the tender's settle in the sale's
 *   transaction, reversed by the void.
 *
 * Statuses are text with a CHECK; rows are closed or reversed, never deleted.
 */

import {
  TRADE_IN_CONDITIONS,
  TRADE_IN_STATUSES,
  WARRANTY_CLAIM_STATUSES,
  WARRANTY_EVENT_KINDS,
  WARRANTY_FAULTY_STATES,
  type TradeInCondition,
  type TradeInStatus,
  type WarrantyClaimStatus,
  type WarrantyEventKind,
  type WarrantyFaultyState,
} from "../vocab/inventory/stock-ops-values";

export * from "../vocab/inventory/stock-ops-values";


/** A serial unit as it was before a trade-in took it in (`trade_ins.serial_before`), so a void puts it back. */
export interface TradeInSerialBefore {
  status: string;
  soldAt: string | null;
  warrantyUntil: string | null;
  locationId: string | null;
}

const inList = (values: readonly string[]) => sql.raw(values.map((value) => `'${value}'`).join(", "));

// ── Picking ────────────────────────────────────────────────────────────────

export const warrantyClaims = table(
  "warranty_claims",
  {
    _id: idPk(),
    number: text().notNull(),
    status: text().$type<WarrantyClaimStatus>().notNull().default("received"),
    /** The branch that took the claim in (and holds a faulty unit). */
    locationId: idRef().notNull(),
    customerId: idRef(),
    customerName: varchar({ length: 200 }),
    customerPhone: varchar({ length: 40 }),
    /** The sale the unit came from, when known (a claim may also start from a serial number). */
    saleId: idRef(),
    saleLineId: idRef(),
    saleNumber: varchar({ length: 60 }),
    soldAt: at(),
    productId: idRef().notNull(),
    // Null for a product without variants.
    variantId: idRef(),
    productName: varchar({ length: 200 }).notNull(),
    variantName: varchar({ length: 200 }),
    sku: varchar({ length: 80 }),
    serialId: idRef(),
    serial: varchar({ length: 80 }),
    /** The last business day the unit is covered; null: the product carries no warranty. */
    warrantyUntil: date({ mode: "string" }),
    /** Whether the claim was in warranty the day it was taken in. */
    inWarranty: boolean().notNull(),
    fault: varchar({ length: 1000 }).notNull(),
    /** The unit's state as it came in (scratches, missing charger). */
    condition: varchar({ length: 500 }),
    /** The supplier the unit was sent to for repair, when it was. */
    supplierId: idRef(),
    /** A goodwill reason: a replacement or a refund of a claim out of warranty. */
    goodwillNote: varchar({ length: 500 }),
    /** A replacement: the unit given (serial items) and what the faulty one became. */
    replacementSerialId: idRef(),
    faultyState: text().$type<WarrantyFaultyState>(),
    /** The faulty unit's way out: a return to the supplier, or a write-off. */
    purchaseReturnId: idRef(),
    adjustmentId: idRef(),
    /** A refund: the sale return it went through. */
    saleReturnId: idRef(),
    resolvedAt: at(),
    closedAt: at(),
    createdByUserId: idRef(),
    createdByName: varchar({ length: 120 }),
    requestKey: varchar({ length: 200 }),
    ...timestamps(),
  },
  (t) => [
    unique("warranty_claims_number_unique").on(t.number),
    index("warranty_claims_status_created_at_index").on(t.status, t.createdAt.desc().nullsFirst()),
    index("warranty_claims_location_id_created_at_index").on(t.locationId, t.createdAt.desc().nullsFirst()),
    index("warranty_claims_sale_id_index").on(t.saleId).where(sql`${t.saleId} is not null`),
    index("warranty_claims_serial_id_index").on(t.serialId).where(sql`${t.serialId} is not null`),
    index("warranty_claims_customer_id_index").on(t.customerId).where(sql`${t.customerId} is not null`),
    // The product-delete guard (lib/products/product-references.ts).
    index("warranty_claims_product_id_variant_id_index").on(t.productId, t.variantId),
    uniqueIndex("warranty_claims_request_key_index").on(t.requestKey).where(sql`${t.requestKey} is not null`),
    check("warranty_claims_status_check", sql`${t.status} in (${inList(WARRANTY_CLAIM_STATUSES)})`),
    check("warranty_claims_faulty_state_check", sql`${t.faultyState} is null or ${t.faultyState} in (${inList(WARRANTY_FAULTY_STATES)})`),
    check("warranty_claims_fault_check", sql`length(trim(${t.fault})) > 0`),
    check("warranty_claims_replaced_check", sql`${t.status} <> 'replaced' or ${t.faultyState} is not null`),
    check("warranty_claims_refunded_check", sql`${t.status} <> 'refunded' or ${t.saleReturnId} is not null`),
    foreignKey({ name: "warranty_claims_location_id_fkey", columns: [t.locationId], foreignColumns: [locations._id] }),
    foreignKey({ name: "warranty_claims_customer_id_fkey", columns: [t.customerId], foreignColumns: [customers._id] }),
    foreignKey({ name: "warranty_claims_sale_id_fkey", columns: [t.saleId], foreignColumns: [sales._id] }),
    foreignKey({ name: "warranty_claims_sale_line_id_fkey", columns: [t.saleLineId], foreignColumns: [saleLines._id] }),
    foreignKey({ name: "warranty_claims_product_id_fkey", columns: [t.productId], foreignColumns: [products._id] }),
    foreignKey({ name: "warranty_claims_variant_id_fkey", columns: [t.variantId], foreignColumns: [productVariants._id] }),
    foreignKey({ name: "warranty_claims_serial_id_fkey", columns: [t.serialId], foreignColumns: [stockSerials._id] }),
    foreignKey({
      name: "warranty_claims_replacement_serial_id_fkey",
      columns: [t.replacementSerialId],
      foreignColumns: [stockSerials._id],
    }),
    foreignKey({ name: "warranty_claims_supplier_id_fkey", columns: [t.supplierId], foreignColumns: [suppliers._id] }),
    foreignKey({ name: "warranty_claims_purchase_return_id_fkey", columns: [t.purchaseReturnId], foreignColumns: [purchaseReturns._id] }),
    foreignKey({ name: "warranty_claims_adjustment_id_fkey", columns: [t.adjustmentId], foreignColumns: [stockAdjustments._id] }),
    foreignKey({ name: "warranty_claims_sale_return_id_fkey", columns: [t.saleReturnId], foreignColumns: [saleReturns._id] }),
    foreignKey({ name: "warranty_claims_created_by_user_id_fkey", columns: [t.createdByUserId], foreignColumns: [staff.id] }),
  ],
);

/** Each step of a claim, with its note: append-only (a trigger refuses UPDATE and DELETE). */
export const warrantyClaimEvents = table(
  "warranty_claim_events",
  {
    _id: idPk(),
    claimId: idRef().notNull(),
    kind: text().$type<WarrantyEventKind>().notNull(),
    fromStatus: text().$type<WarrantyClaimStatus>(),
    toStatus: text().$type<WarrantyClaimStatus>(),
    /** A `faulty` event: what the faulty unit became. */
    faultyState: text().$type<WarrantyFaultyState>(),
    note: varchar({ length: 1000 }),
    byUserId: idRef(),
    byName: varchar({ length: 120 }),
    at: at().notNull().defaultNow(),
  },
  (t) => [
    index("warranty_claim_events_claim_id_at_index").on(t.claimId, t.at),
    check("warranty_claim_events_kind_check", sql`${t.kind} in (${inList(WARRANTY_EVENT_KINDS)})`),
    check(
      "warranty_claim_events_status_check",
      sql`(${t.fromStatus} is null or ${t.fromStatus} in (${inList(WARRANTY_CLAIM_STATUSES)})) and (${t.toStatus} is null or ${t.toStatus} in (${inList(WARRANTY_CLAIM_STATUSES)}))`,
    ),
    check("warranty_claim_events_faulty_state_check", sql`${t.faultyState} is null or ${t.faultyState} in (${inList(WARRANTY_FAULTY_STATES)})`),
    foreignKey({
      name: "warranty_claim_events_claim_id_fkey",
      columns: [t.claimId],
      foreignColumns: [warrantyClaims._id],
    }),
    foreignKey({ name: "warranty_claim_events_by_user_id_fkey", columns: [t.byUserId], foreignColumns: [staff.id] }),
  ],
);

// ── Trade-ins ──────────────────────────────────────────────────────────────

export const tradeIns = table(
  "trade_ins",
  {
    _id: idPk(),
    saleId: idRef().notNull(),
    saleNumber: varchar({ length: 60 }).notNull(),
    /** The `trade_in` tender's place on the sale (`sale_tenders.position`). */
    tenderPosition: integer().notNull(),
    /** Where the item went into stock (the sale's stock location). */
    locationId: idRef().notNull(),
    customerId: idRef(),
    productId: idRef().notNull(),
    // Null for a product without variants.
    variantId: idRef(),
    productName: varchar({ length: 200 }).notNull(),
    variantName: varchar({ length: 200 }),
    sku: varchar({ length: 80 }),
    qty: qty().notNull(),
    /** What the business allowed for it: the tender's amount. */
    value: money().notNull(),
    /** The value a unit: its cost in stock. */
    unitCost: cost().notNull(),
    serialId: idRef(),
    serial: varchar({ length: 80 }),
    serialBefore: jsonb().$type<TradeInSerialBefore>(),
    condition: text().$type<TradeInCondition>().notNull(),
    conditionNote: varchar({ length: 500 }),
    status: text().$type<TradeInStatus>().notNull().default("in_stock"),
    /** The stock movement's key (`trade-in:<sale>:<position>`). */
    movementKey: varchar({ length: 240 }).notNull(),
    takenByUserId: idRef(),
    takenByName: varchar({ length: 120 }),
    takenAt: at().notNull().defaultNow(),
    reversedAt: at(),
    ...timestamps(),
  },
  (t) => [
    unique("trade_ins_sale_id_tender_position_unique").on(t.saleId, t.tenderPosition),
    index("trade_ins_taken_at_index").on(t.takenAt.desc().nullsFirst()),
    index("trade_ins_location_id_taken_at_index").on(t.locationId, t.takenAt.desc().nullsFirst()),
    index("trade_ins_product_id_index").on(t.productId, t.variantId),
    check("trade_ins_condition_check", sql`${t.condition} in (${inList(TRADE_IN_CONDITIONS)})`),
    check("trade_ins_status_check", sql`${t.status} in (${inList(TRADE_IN_STATUSES)})`),
    check("trade_ins_amounts_check", sql`${t.qty} > 0 and ${t.value} > 0 and ${t.unitCost} >= 0`),
    check("trade_ins_reversed_check", sql`(${t.status} = 'reversed') = (${t.reversedAt} is not null)`),
    foreignKey({ name: "trade_ins_sale_id_fkey", columns: [t.saleId], foreignColumns: [sales._id] }),
    foreignKey({ name: "trade_ins_location_id_fkey", columns: [t.locationId], foreignColumns: [locations._id] }),
    foreignKey({ name: "trade_ins_customer_id_fkey", columns: [t.customerId], foreignColumns: [customers._id] }),
    foreignKey({ name: "trade_ins_product_id_fkey", columns: [t.productId], foreignColumns: [products._id] }),
    foreignKey({ name: "trade_ins_variant_id_fkey", columns: [t.variantId], foreignColumns: [productVariants._id] }),
    foreignKey({ name: "trade_ins_serial_id_fkey", columns: [t.serialId], foreignColumns: [stockSerials._id] }),
    foreignKey({ name: "trade_ins_taken_by_user_id_fkey", columns: [t.takenByUserId], foreignColumns: [staff.id] }),
  ],
);
