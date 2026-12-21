import { sql } from "drizzle-orm";
import {
  boolean,
  check,
  date,
  index,
  integer,
  jsonb,
  primaryKey,
  smallint,
  text,
  unique,
  uniqueIndex,
  varchar,
  type AnyPgColumn,
  type PgColumn,
} from "drizzle-orm/pg-core";
import type { AdjustmentReason, AdjustmentSourceKind, AdjustmentStatus } from "../../inventory/adjustment-reasons";
import type { StockCountScope, StockCountStatus } from "../../inventory/count-rules";
import type { SerialEventKind, SerialRefType, SerialStatus } from "../../inventory/serial-values";
import type { StockMovementKind, StockSourceKind } from "../../inventory/stock-kinds";
import type { TransferEventType, TransferLifecycleStatus } from "../../inventory/transfer-rules";
import type { PostedStatus } from "../../accounting/money-methods";
import type {
  GoodsReceiptBillingStatus,
  PurchaseOrderEventType,
  PurchaseOrderStatus,
  PurchaseReturnReason,
  SupplierBillKind,
  SupplierBillLineKind,
  SupplierBillStatus,
} from "../../purchasing/purchase-statuses";
import { at, cost, idPk, idRef, money, qty, rate, table, timestamps } from "../columns";
import { packCheck, packColumns } from "../pack-columns";
import { ledgerAccounts, openingDues } from "./accounting";
import { locations, products, productVariants } from "./catalog";
import { users } from "./identity";
import { customers, suppliers } from "./parties";
import { sales } from "./sales";

/**
 * The stock domain's tables: the stock ledger (levels, movements, batches),
 * the inventory paperwork (adjustments, counts, transfers) and purchasing
 * (orders, goods receipts, supplier bills, supplier payments, purchase
 * returns). docs/POSTGRESQL_IMPLEMENTATION.md §7, task T3.4.
 *
 * Mongo model → table (each embedded array → child table, JSONB or text[]):
 * - StockLevel (models/stock-level.model.ts) → `stock_levels`.
 * - StockMovement (stock-movement.model.ts) → `stock_movements`.
 *   `batches` → JSONB: a frozen part of an append-only row, read with it.
 * - StockBatch (stock-batch.model.ts) → `stock_batches`.
 * - StockAdjustment (stock-adjustment.model.ts) → `stock_adjustments`.
 *   `lines` → `stock_adjustment_lines` (the adjustments report groups them,
 *   the product-delete guard looks them up); a line's `batchMoves` → JSONB.
 * - StockCount (stock-count.model.ts) → `stock_counts`.
 *   `lines` → `stock_count_lines` (counted one by one, looked up by item);
 *   a line's `batchCounts` → JSONB.
 * - Transfer (transfer.model.ts) → `transfers`.
 *   `items` → `transfer_items` (the Incoming column and the in-transit value
 *   read them); an item's `batches` → JSONB; `events` → JSONB (history; the
 *   till's "my requests" filter is `events @> '[{"type":"requested"}]'`);
 *   `receiptKeys` → text[].
 * - PurchaseOrder (purchase-order.model.ts) → `purchase_orders`.
 *   `lines` → `purchase_order_lines` (receipts point at them, the Incoming
 *   column reads them); `events` → JSONB (history).
 * - GoodsReceipt (goods-receipt.model.ts) → `goods_receipts`.
 *   `lines` → `goods_receipt_lines` (bills and returns point at them).
 * - SupplierBill (supplier-bill.model.ts) → `supplier_bills`.
 *   `lines` → `supplier_bill_lines`; `payments` → `supplier_bill_payments`
 *   and `credits` → `supplier_bill_credits` (the payables-as-of, aging and
 *   party reports read them); `goodsReceiptIds` → `supplier_bill_goods_receipts`
 *   (a junction, so each id is a foreign key); `byRate` → JSONB (a frozen
 *   tax snapshot the tax report reads whole).
 * - SupplierPayment (supplier-payment.model.ts) → `supplier_payments`.
 *   `allocations` → `supplier_payment_allocations`; `refunds` →
 *   `supplier_payment_refunds`; `allocationKeys` → text[].
 * - PurchaseReturn (purchase-return.model.ts) → `purchase_returns`.
 *   `lines` → `purchase_return_lines`; a line's `billed` →
 *   `purchase_return_billed_parts` (each names a bill line, and the tax
 *   report joins them to it); `appliedToBills` → `purchase_return_applications`;
 *   `refunds` → `purchase_return_refunds`; `creditKeys` → text[].
 * - The shared sub-documents of models/purchase-schemas.ts: an actor
 *   (`{ userId, name }`) becomes two columns `<field>UserId` and `<field>Name`
 *   wherever it sat, the unit snapshot three (`unitName`, `unitSymbol`,
 *   `unitDecimals`), and a line's input-tax snapshot JSONB
 *   ({@link PurchaseTaxSnapshot}). `source` (movement, adjustment) becomes
 *   `sourceKind`, `sourceId`, `sourceNumber`.
 *
 * How the Mongo shapes carry over:
 * - A child table's rows keep the array's order in `position` (0, 1, …;
 *   unique per parent). Read them `orderBy` position: PostgreSQL gives rows
 *   back in no promised order. Rows that had a Mongo `_id` (order, receipt,
 *   bill and return lines, allocations, refunds) keep it as their `_id`;
 *   the others get a new one. A child row goes with its parent
 *   (`on delete cascade`), as an embedded array did.
 * - JSONB holds what JSON can: a `Date` inside it comes back as an ISO
 *   string, an ObjectId as its hex string. Their types below say so.
 * - `variantId` is null for a product without variants, as in Mongo. The
 *   unique keys that include it are `NULLS NOT DISTINCT`, so "no variant"
 *   is one value there as it was in Mongo's unique indexes.
 * - Per-unit costs and prices, and the adjustment's `totalValueChange`, are
 *   `cost()` (`numeric(21,6)`), not `money()`: the ledger and the purchasing
 *   maths round them to `COST_PLACES` (6). Document amounts, which are
 *   rounded to the currency, are `money()`; quantities `qty()`.
 * - A business day (`expiry`, `expiryDate`) is a `date`, read as the same
 *   `YYYY-MM-DD` string. Inside JSONB it stays a string.
 * - Mongo's enums are `CHECK` constraints ({@link oneOf}); `maxlength` is the
 *   `varchar` length. `trim` and `uppercase` (sku, batch numbers, currency)
 *   and the `min` validators are not in the database: mongoose ran them on
 *   save only, so the services keep them, with their messages.
 * - Every Mongo index is here, unique, partial and sparse ones included. An
 *   index on an embedded path (`lines.productId`) is on the child table.
 *
 * Foreign keys, inside the domain and out of it (T3.7 wired the second
 * kind: products and product_variants, locations, suppliers, users,
 * ledger_accounts, opening_dues), are all named `<table>_<column>_fkey`. A
 * key to another domain is NO ACTION wherever the Mongo service refuses the
 * delete it would block: a product or variant a line names
 * (lib/products/product-references.ts), a branch or a staff account a
 * record names (lib/locations/references.ts, lib/access/staff-records.ts:
 * every Mongo path with that `ref`), a supplier with documents. Ledger
 * accounts and opening dues are never deleted. Two exceptions:
 * - `stock_levels.product_id` and `variant_id` cascade: a product with no
 *   stock and no movements can be deleted (and a variant dropped) while a
 *   level with only a bin or a reorder level names it; Mongo left that
 *   level behind, here it goes with the product.
 * - `goods_receipt_lines.tax_group_id` has none, see the column.
 * `stock_movements.source_id` and `stock_adjustments.source_id` point at
 * whichever document `source_kind` names, so they get none either.
 *
 * `stock_movements` is append-only: a trigger refuses every UPDATE and
 * DELETE (lib/pg/migrations, the append-only migration), as
 * models/stock-movement.model.ts refused them.
 *
 * CRM 2 (docs/CRM_PLAN.md §13.5 D, migration `crm2`) adds `stock_serials`
 * and `stock_serial_events`, beside the batches; the events are append-only
 * too (that migration's trigger).
 */

/**
 * The values of one of the app's string unions, checked by the compiler both
 * ways: a value the union lacks, or a member left out, fails `pnpm typecheck`.
 * The lists are written out rather than imported because some of the
 * modules that hold them import through `@/`, which drizzle-kit cannot load;
 * only their types are imported, and types are erased.
 */
function allOf<T extends string>() {
  return <const V extends readonly T[]>(
    values: V & (Exclude<T, V[number]> extends never ? unknown : { missing: Exclude<T, V[number]> }),
  ): V => values;
}

const MOVEMENT_KINDS = allOf<StockMovementKind>()([
  "opening",
  "sale",
  "sale_return",
  "purchase_receipt",
  "purchase_return",
  "adjustment",
  "count",
  "transfer_out",
  "transfer_in",
  "trade_in",
  "warranty",
]);
const MOVEMENT_SOURCE_KINDS = allOf<StockSourceKind>()([
  "sale",
  "sale_return",
  "goods_receipt",
  "purchase_return",
  "stock_adjustment",
  "stock_count",
  "transfer",
  "opening_import",
  "trade_in",
  "warranty_claim",
  "manual",
  "delivery",
]);
const ADJUSTMENT_REASONS = allOf<AdjustmentReason>()([
  "correction",
  "damaged",
  "expired",
  "lost",
  "theft",
  "found",
  "internal_use",
  "other",
  "count",
  "transfer_rejected",
]);
const ADJUSTMENT_STATUSES = allOf<AdjustmentStatus>()(["pending", "applied", "rejected"]);
// BT Catering C3 (D-807): + catering_production.
const ADJUSTMENT_SOURCE_KINDS = allOf<AdjustmentSourceKind>()(["manual", "inventory_screen", "stock_count", "transfer", "catering_production"]);
const ADJUSTMENT_MOVEMENT_KINDS = allOf<"adjustment" | "count">()(["adjustment", "count"]);
const COUNT_STATUSES = allOf<StockCountStatus>()(["counting", "submitted", "approved", "cancelled"]);
const COUNT_SCOPES = allOf<StockCountScope>()(["full", "partial"]);
const TRANSFER_STATUSES = allOf<TransferLifecycleStatus>()([
  "requested",
  "draft",
  "ready_to_ship",
  "in_transit",
  "completed",
  "cancelled",
  "declined",
]);
const PURCHASE_ORDER_STATUSES = allOf<PurchaseOrderStatus>()([
  "draft",
  "sent",
  "partially_received",
  "received",
  "closed",
  "cancelled",
]);
const BILLING_STATUSES = allOf<GoodsReceiptBillingStatus>()(["unbilled", "partially_billed", "billed"]);
const POSTED_STATUSES = allOf<PostedStatus>()(["posted", "reversed"]);
const BILL_KINDS = allOf<SupplierBillKind>()(["receipts", "direct"]);
const BILL_LINE_KINDS = allOf<SupplierBillLineKind>()(["goods", "charge"]);
const BILL_STATUSES = allOf<SupplierBillStatus>()(["unpaid", "partially_paid", "paid", "void"]);
const RETURN_REASONS = allOf<PurchaseReturnReason>()(["damaged", "wrong_item", "expired", "excess", "quality", "other"]);
// CRM 2 (lib/inventory/serial-values.ts).
const SERIAL_STATUS_VALUES = allOf<SerialStatus>()(["in_stock", "in_transit", "sold", "returned_to_supplier", "written_off", "faulty"]);
const SERIAL_EVENT_KIND_VALUES = allOf<SerialEventKind>()([
  "in_stock",
  "in_transit",
  "sold",
  "returned_to_supplier",
  "written_off",
  "faulty",
  "flagged",
  "unflagged",
  "edited",
]);
const SERIAL_REF_TYPE_VALUES = allOf<SerialRefType>()([
  "receipt",
  "sale",
  "sale_return",
  "void",
  "transfer_out",
  "transfer_in",
  "supplier_return",
  "adjustment",
  "count",
  "trade_in",
  "warranty_claim",
  "manual",
]);

/** `CHECK (<column> in (…))`, the database's copy of a mongoose `enum`. A null passes, as an absent field did. */
function oneOf(name: string, column: PgColumn, values: readonly string[]) {
  if (!values.every((value) => /^[a-z0-9_]+$/.test(value))) throw new Error(`${name}: not a plain value list`);
  return check(name, sql`${column} in (${sql.raw(values.map((value) => `'${value}'`).join(", "))})`);
}

/** The caller's idempotency key is unique when there is one: Mongo's `partialFilterExpression: { requestKey: { $type: "string" } }`. */
function requestKeyUnique(column: PgColumn) {
  return uniqueIndex().on(column).where(sql`${column} is not null`);
}

const actorName = () => varchar({ length: 120 });

/** `customerId` → `customer_id`, as `table` names the column. */
const snake = (name: string) => name.replace(/[A-Z]/g, (letter) => `_${letter.toLowerCase()}`);

/** A foreign key's name, `<table>_<column>_fkey` as PostgreSQL would name it; refused past its 63 characters. */
function fkName(tableName: string, column: string): string {
  const name = `${tableName}_${snake(column)}_fkey`;
  if (name.length > 63) throw new Error(`${name}: longer than PostgreSQL's 63 characters`);
  return name;
}

/**
 * Who did it, as Mongo's `{ userId, name }` actor snapshot: `<field>UserId`
 * and `<field>Name`. The user id is a foreign key with no action: a staff
 * account that has records is suspended, never deleted
 * (lib/access/staff-records.ts). `tableName` names the key.
 */
function actor<F extends string>(tableName: string, field: F) {
  const userId = idRef().references((): AnyPgColumn => users.id, { name: fkName(tableName, `${field}UserId`) });
  return { [`${field}UserId`]: userId, [`${field}Name`]: actorName() } as Record<`${F}UserId`, ReturnType<typeof idRef>> &
    Record<`${F}Name`, ReturnType<typeof actorName>>;
}

/**
 * The item a line is about, with the names it had then, so the document reads
 * right after a rename. Both ids are foreign keys with no action: the product
 * service refuses to delete a product, or drop a variant, that one of these
 * lines names (lib/products/product-references.ts).
 */
function itemColumns(tableName: string) {
  return {
    productId: idRef()
      .notNull()
      .references((): AnyPgColumn => products._id, { name: fkName(tableName, "productId") }),
    // Null for a product without variants.
    variantId: idRef().references((): AnyPgColumn => productVariants._id, { name: fkName(tableName, "variantId") }),
    productName: varchar({ length: 200 }).notNull(),
    variantName: varchar({ length: 200 }),
    sku: varchar({ length: 80 }),
  };
}

/** The unit a purchasing line is counted in, as it was then (models/purchase-schemas.ts `PurchaseUnitSchema`). */
function unitColumns() {
  return {
    unitName: varchar({ length: 60 }).notNull().default("Piece"),
    unitSymbol: varchar({ length: 20 }).notNull().default("pc"),
    /** How many decimals a quantity may have (0 = whole units). */
    unitDecimals: smallint().notNull().default(0),
  };
}

/** A child row's place in its parent's array. */
const position = () => integer().notNull();

/** A batch's share of a movement (`batches`) or of an adjustment line's count (`batchMoves`): G11. */
export interface StockBatchPortion {
  number: string;
  /** `YYYY-MM-DD`, or null for a batch without one. */
  expiry: string | null;
  /** The day the batch was made (MFG), `YYYY-MM-DD`; absent when not known. */
  manufactured?: string | null;
  qty: number;
}

/** A batch a transfer item's units left in, with the batch's cost at the source. */
export interface TransferBatchPortion extends StockBatchPortion {
  unitCost?: number | null;
}

/** What a count found of one batch (`stock_count_lines.batch_counts`). */
export interface StockCountBatchCount {
  number: string;
  expiry?: string | null;
  counted: number;
}

/** One entry of a transfer's history (`transfers.events`); the Mongo sub-document's `_id` and `at` as strings. */
export interface TransferEventEntry {
  _id: string;
  type: TransferEventType;
  /** ISO time. */
  at: string;
  actor?: { userId?: string; name?: string };
  note?: string;
  /** Per-line quantities, on `received` entries. */
  lines?: Array<{ productId: string; variantId: string | null; accepted: number; rejected: number }>;
}

/** One entry of a purchase order's history (`purchase_orders.events`). */
export interface PurchaseOrderEventEntry {
  _id: string;
  type: PurchaseOrderEventType;
  /** ISO time. */
  at: string;
  actor?: { userId?: string; name?: string };
  note?: string;
  /** The goods receipt a `received` entry is about. */
  goodsReceiptId?: string;
  goodsReceiptNumber?: string;
}

/** One rate of a line's tax group, as charged; also a bill's per-rate total (`byRate`). */
export interface PurchaseTaxComponent {
  rateId: string;
  name: string;
  code?: string;
  /** Percent; 0 for a fixed rate. */
  rate: number;
  compound: boolean;
  /** A fixed rate's amount per unit (G4). */
  fixed?: number;
  taxable: number;
  tax: number;
}

/** The input tax a purchasing line carried (models/purchase-schemas.ts `IPurchaseTaxSnapshot`). */
export interface PurchaseTaxSnapshot {
  groupId: string | null;
  groupName?: string;
  /** How the group's sales are reported (G8). */
  treatment?: string;
  /** The group's effective rate, percent. */
  rate: number;
  inclusive: boolean;
  taxable: number;
  tax: number;
  components: PurchaseTaxComponent[];
}

/** What mongoose filled in for a line saved without its tax. */
const NO_TAX: PurchaseTaxSnapshot = { groupId: null, rate: 0, inclusive: false, taxable: 0, tax: 0, components: [] };

// ── The stock ledger ──────────────────────────────────────────────────────

/**
 * How many units of one product (or one variant of it) sit at one branch:
 * the truth the whole ERP reads stock from. Written only by
 * `applyStockMovements` (lib/inventory/stock-ledger.ts), in the transaction
 * of the movements that explain the change.
 *
 * `onHand` may be negative (oversold). `avgCost` is the moving weighted
 * average; null means unknown, never 0. `reorderLevel` overrides the
 * variant's and the product's reorder point at this branch.
 */
export const stockLevels = table(
  "stock_levels",
  {
    _id: idPk(),
    productId: idRef().notNull().references((): AnyPgColumn => products._id, { name: "stock_levels_product_id_fkey", onDelete: "cascade" }),
    // Null for a product without variants.
    variantId: idRef().references((): AnyPgColumn => productVariants._id, { name: "stock_levels_variant_id_fkey", onDelete: "cascade" }),
    locationId: idRef().notNull().references((): AnyPgColumn => locations._id, { name: "stock_levels_location_id_fkey" }),
    onHand: qty().notNull().default(0),
    /** BT port wave 2 (posmic reserved seam 3): units open sales orders hold (`stock_reservations`), moved with them. Posify's own sale path does not subtract it. */
    reserved: qty().notNull().default(0),
    avgCost: cost(),
    reorderLevel: qty(),
    /** Where the item sits at the branch: an aisle, a shelf, a bin. */
    bin: varchar({ length: 40 }),
    /** When a movement last touched the level. */
    lastMovementAt: at(),
    ...timestamps(),
  },
  (t) => [
    // The identity of a level; every ledger write and every read of one item lands on it.
    unique("stock_levels_item_key").on(t.productId, t.variantId, t.locationId).nullsNotDistinct(),
    // A branch's inventory list, low-stock list and valuation.
    index().on(t.locationId, t.onHand),
    index().on(t.locationId, t.productId),
  ],
);

/**
 * One line of the stock ledger: units that arrived at or left one branch,
 * and why. Append-only (a trigger, from T3.7); a mistake is corrected by a
 * later movement.
 *
 * - `key` is unique, `<call key>:<line ref>`: a replayed request finds its
 *   movements here and changes nothing.
 * - `qty` is signed: + arrived, − left. `qtyAfter` and `avgCostAfter` are
 *   the level's figures right after, for a running balance.
 * - `at` is when it happened (a replayed offline sale keeps its own time);
 *   `createdAt` is when it was recorded. No `updatedAt`: a row never changes.
 * - `oversold` marks an outflow that left the level below zero.
 * - `batchId` is the old hook for lot tracking; nothing writes it.
 */
export const stockMovements = table(
  "stock_movements",
  {
    _id: idPk(),
    key: varchar({ length: 240 }).notNull(),
    at: at().notNull().defaultNow(),
    kind: text().$type<StockMovementKind>().notNull(),
    productId: idRef().notNull().references((): AnyPgColumn => products._id, { name: "stock_movements_product_id_fkey" }),
    // Null for a product without variants.
    variantId: idRef().references((): AnyPgColumn => productVariants._id, { name: "stock_movements_variant_id_fkey" }),
    locationId: idRef().notNull().references((): AnyPgColumn => locations._id, { name: "stock_movements_location_id_fkey" }),
    qty: qty().notNull(),
    /** What one unit cost when it moved; null when unknown, never 0. */
    unitCost: cost(),
    qtyAfter: qty().notNull(),
    avgCostAfter: cost(),
    oversold: boolean().notNull().default(false),
    sourceKind: text().$type<StockSourceKind>(),
    /** The document `sourceKind` names: no foreign key, it may be any of several tables. */
    sourceId: idRef(),
    sourceNumber: varchar({ length: 60 }),
    ...actor("stock_movements", "actor"),
    reason: varchar({ length: 300 }),
    batchId: varchar({ length: 60 }),
    /** G11, Track batches items: which batches the units came from or went into. */
    batches: jsonb().$type<StockBatchPortion[]>(),
    createdAt: at().notNull().defaultNow(),
  },
  (t) => [
    unique().on(t.key),
    // A product's movements, newest first, with a cursor on (at, _id).
    index().on(t.productId, t.variantId, t.at.desc().nullsFirst(), t._id.desc().nullsFirst()),
    // A branch's movements, and the "what happened here today" reports.
    index().on(t.locationId, t.at.desc().nullsFirst(), t._id.desc().nullsFirst()),
    // From a document to the movements it caused.
    index().on(t.sourceId, t.kind),
    // The oversold report.
    index("stock_movements_oversold_at_index").on(t.at.desc().nullsFirst()).where(sql`${t.oversold}`),
    // The movements report reads a period across every branch.
    index().on(t.at.desc().nullsFirst(), t.kind),
    oneOf("stock_movements_kind_check", t.kind, MOVEMENT_KINDS),
    oneOf("stock_movements_source_kind_check", t.sourceKind, MOVEMENT_SOURCE_KINDS),
  ],
);

/**
 * G11: one batch (lot) of an item at one branch, for a product with Track
 * batches on. A layer under `stock_levels`, never instead of it. Written only
 * by `applyStockMovements`.
 *
 * `number` is unique per item and branch (upper case; `EXP-YYYY-MM-DD` for a
 * batch known only by its expiry). `unitCost` is shown beside it; costing
 * stays on the level's average.
 */
export const stockBatches = table(
  "stock_batches",
  {
    _id: idPk(),
    productId: idRef().notNull().references((): AnyPgColumn => products._id, { name: "stock_batches_product_id_fkey" }),
    // Null for a product without variants.
    variantId: idRef().references((): AnyPgColumn => productVariants._id, { name: "stock_batches_variant_id_fkey" }),
    locationId: idRef().notNull().references((): AnyPgColumn => locations._id, { name: "stock_batches_location_id_fkey" }),
    number: varchar({ length: 60 }).notNull(),
    /** The business day it expires; null for a batch without one. Expired means `expiry < today` in the business's timezone. */
    expiry: date({ mode: "string" }),
    /** The day it was made (MFG); null when not known. Shown only: FEFO goes by `expiry`. */
    manufactured: date({ mode: "string" }),
    onHand: qty().notNull().default(0),
    unitCost: cost(),
    /** When units of it first arrived here. */
    receivedAt: at().notNull(),
    lastMovementAt: at(),
    ...timestamps(),
  },
  (t) => [
    // The identity of a batch: every ledger write lands on it.
    unique("stock_batches_item_number_key").on(t.productId, t.variantId, t.locationId, t.number).nullsNotDistinct(),
    // FEFO: an item's batches at a branch, soonest expiry first.
    index().on(t.productId, t.variantId, t.locationId, t.expiry),
    // The expiry report and the digest: what runs out soon, with stock.
    index().on(t.expiry, t.onHand),
  ],
);

/**
 * CRM 2 (docs/CRM_PLAN.md P34–P37): one unit of a product with Track serials
 * on, by its serial number (an IMEI; a dual-SIM phone's second one in
 * `serial2`). A layer beside `stock_levels`, never instead of it: the nightly
 * check finds as many `in_stock` units of an item at a branch as the level
 * holds. A sale takes a unit with `UPDATE … WHERE status = 'in_stock'`, so an
 * online sale never sells one twice (S2).
 *
 * Where it has been is `stock_serial_events`; this row is where it is now.
 */
export const stockSerials = table(
  "stock_serials",
  {
    _id: idPk(),
    productId: idRef().notNull().references((): AnyPgColumn => products._id, { name: "stock_serials_product_id_fkey" }),
    // Null for a product without variants.
    variantId: idRef().references((): AnyPgColumn => productVariants._id, { name: "stock_serials_variant_id_fkey" }),
    serial: varchar({ length: 80 }).notNull(),
    serial2: varchar({ length: 80 }),
    serialDisplay: varchar({ length: 80 }),
    serial2Display: varchar({ length: 80 }),
    /** The branch it is at, or was last at; null only before it first arrives. */
    locationId: idRef().references((): AnyPgColumn => locations._id, { name: "stock_serials_location_id_fkey" }),
    status: text().$type<SerialStatus>().notNull().default("in_stock"),
    /** What it cost when it was received. */
    unitCost: cost(),
    /** sold: who bought it, on which sale, when, and the last day of its warranty (a business day). */
    customerId: idRef().references((): AnyPgColumn => customers._id, { name: "stock_serials_customer_id_fkey" }),
    saleId: idRef().references((): AnyPgColumn => sales._id, { name: "stock_serials_sale_id_fkey" }),
    soldAt: at(),
    warrantyUntil: date({ mode: "string" }),
    /** P36: an offline sale replayed after it was already sold elsewhere; a manager looks at it. */
    flaggedAt: at(),
    ...timestamps(),
  },
  (t) => [
    unique("stock_serials_product_id_serial_key").on(t.productId, t.serial),
    // An IMEI typed into the search, either of a phone's two.
    index("stock_serials_serial_idx").on(t.serial),
    index("stock_serials_serial2_idx").on(t.serial2).where(sql`${t.serial2} is not null`),
    // A branch's units in stock: the till's offline catalogue and the nightly count.
    index("stock_serials_location_id_status_idx").on(t.locationId, t.status),
    // The managers' list of flagged units.
    index("stock_serials_flagged_at_idx").on(t.flaggedAt).where(sql`${t.flaggedAt} is not null`),
    oneOf("stock_serials_status_check", t.status, SERIAL_STATUS_VALUES),
    check("stock_serials_serial_check", sql`${t.serial} <> '' and (${t.serial2} is null or ${t.serial2} <> '')`),
    // On a shelf means at a branch; sold means when.
    check("stock_serials_in_stock_check", sql`${t.status} <> 'in_stock' or ${t.locationId} is not null`),
    check("stock_serials_sold_check", sql`${t.status} <> 'sold' or ${t.soldAt} is not null`),
  ],
);

// Legacy duplicate owners are preserved by the migration.
export const stockSerialIdentities = table("stock_serial_identities", {
  name: varchar({ length: 80 }).primaryKey(),
  owners: varchar({ length: 24 }).array().notNull(),
});

/**
 * CRM 2: everything that happened to a serial, one row per change, never
 * edited (the `crm2` migration's trigger). `ref_type`, `ref_id` and
 * `ref_line_id` name the document and its line, and are the only link
 * between a line and its serials (S2): a receipt's serials and a serial's
 * history are both read here.
 */
export const stockSerialEvents = table(
  "stock_serial_events",
  {
    _id: idPk(),
    serialId: idRef()
      .notNull()
      .references((): AnyPgColumn => stockSerials._id, { name: "stock_serial_events_serial_id_fkey" }),
    /** The status it moved to, or `flagged`, `unflagged`, `edited`. */
    kind: text().$type<SerialEventKind>().notNull(),
    refType: text().$type<SerialRefType>().notNull(),
    /** The document `ref_type` names: no foreign key, it may be any of several tables. Null only for `manual`. */
    refId: idRef(),
    refLineId: idRef(),
    fromLocationId: idRef().references((): AnyPgColumn => locations._id, { name: "stock_serial_events_from_location_id_fkey" }),
    toLocationId: idRef().references((): AnyPgColumn => locations._id, { name: "stock_serial_events_to_location_id_fkey" }),
    /** Who did it; null: posify itself (an offline sale's replay). */
    byUserId: idRef().references((): AnyPgColumn => users.id, { name: "stock_serial_events_by_user_id_fkey" }),
    /** A word on it: why it was written off, what was mistyped. */
    note: varchar({ length: 300 }),
    at: at().notNull().defaultNow(),
    receiptDay: date({ mode: "string" }),
  },
  (t) => [
    // A serial's history, newest first.
    index("stock_serial_events_serial_id_at_idx").on(t.serialId, t.at.desc().nullsFirst()),
    // From a document (a receipt, a transfer) to its serials (S2).
    index("stock_serial_events_ref_type_ref_id_idx").on(t.refType, t.refId),
    oneOf("stock_serial_events_kind_check", t.kind, SERIAL_EVENT_KIND_VALUES),
    oneOf("stock_serial_events_ref_type_check", t.refType, SERIAL_REF_TYPE_VALUES),
    check("stock_serial_events_ref_id_check", sql`${t.refType} = 'manual' or ${t.refId} is not null`),
  ],
);

// ── Inventory paperwork ───────────────────────────────────────────────────

/**
 * A stock adjustment: the reason and the lines behind one or more
 * `adjustment` (or, for a count, `count`) movements at a branch. `pending`
 * waits for approval and has moved nothing; `applied` moved stock and its
 * lines carry what the ledger answered; `rejected` never moved stock.
 */
export const stockAdjustments = table(
  "stock_adjustments",
  {
    _id: idPk(),
    number: text().notNull(),
    locationId: idRef().notNull().references((): AnyPgColumn => locations._id, { name: "stock_adjustments_location_id_fkey" }),
    reason: text().$type<AdjustmentReason>().notNull(),
    note: varchar({ length: 500 }),
    status: text().$type<AdjustmentStatus>().notNull().default("applied"),
    /** The ledger movement kind its lines are written as. */
    movementKind: text().$type<"adjustment" | "count">().notNull().default("adjustment"),
    /** Σ qtyChange, for the list. */
    totalQtyChange: qty().notNull().default(0),
    /** Σ qtyChange × unitCost over the lines whose cost is known; set when applied, to six places. */
    totalValueChange: cost(),
    sourceKind: text().$type<AdjustmentSourceKind>(),
    /** The document `sourceKind` names (a count, a transfer): no foreign key. */
    sourceId: idRef(),
    sourceNumber: varchar({ length: 60 }),
    ...actor("stock_adjustments", "requestedBy"),
    ...actor("stock_adjustments", "decidedBy"),
    decidedAt: at(),
    decisionNote: varchar({ length: 500 }),
    appliedAt: at(),
    /** The caller's idempotency key: the same key returns the same document. */
    requestKey: varchar({ length: 200 }),
    ...timestamps(),
  },
  (t) => [
    unique().on(t.number),
    index().on(t.status, t.createdAt.desc().nullsFirst()),
    index().on(t.locationId, t.createdAt.desc().nullsFirst()),
    index().on(t.createdAt.desc().nullsFirst()),
    index().on(t.sourceKind, t.sourceId),
    requestKeyUnique(t.requestKey),
    oneOf("stock_adjustments_reason_check", t.reason, ADJUSTMENT_REASONS),
    oneOf("stock_adjustments_status_check", t.status, ADJUSTMENT_STATUSES),
    oneOf("stock_adjustments_movement_kind_check", t.movementKind, ADJUSTMENT_MOVEMENT_KINDS),
    oneOf("stock_adjustments_source_kind_check", t.sourceKind, ADJUSTMENT_SOURCE_KINDS),
  ],
);

/** `stock_adjustments.lines`. `qtyBefore`, `qtyAfter` and `unitCost` are filled when applied. */
export const stockAdjustmentLines = table(
  "stock_adjustment_lines",
  {
    _id: idPk(),
    stockAdjustmentId: idRef()
      .notNull()
      .references(() => stockAdjustments._id, { name: "stock_adjustment_lines_stock_adjustment_id_fkey", onDelete: "cascade" }),
    position: position(),
    ...itemColumns("stock_adjustment_lines"),
    /** Signed: + brings units in, − takes them out. */
    qtyChange: qty().notNull(),
    qtyBefore: qty(),
    qtyAfter: qty(),
    /** What one unit was worth when it moved; null when the cost was never known. */
    unitCost: cost(),
    /** G11: the batch the line takes from or puts into, and a new batch's expiry and made day. */
    batchNumber: varchar({ length: 60 }),
    expiryDate: date({ mode: "string" }),
    manufacturedDate: date({ mode: "string" }),
    /** G11, a count of an item kept by batch: how each batch moved (signed). */
    batchMoves: jsonb().$type<StockBatchPortion[]>(),
  },
  (t) => [
    unique().on(t.stockAdjustmentId, t.position),
    // Mongo's { "lines.productId": 1, createdAt: -1 }, and the product-delete guard.
    index().on(t.productId, t.variantId),
  ],
);

/**
 * A stock count at one branch: the count sheet and, once approved, the
 * adjustment it became (`adjustmentId`, none when nothing differed). An item
 * sits on one open count of a branch at a time.
 */
export const stockCounts = table(
  "stock_counts",
  {
    _id: idPk(),
    number: text().notNull(),
    locationId: idRef().notNull().references((): AnyPgColumn => locations._id, { name: "stock_counts_location_id_fkey" }),
    status: text().$type<StockCountStatus>().notNull().default("counting"),
    scope: text().$type<StockCountScope>().notNull().default("partial"),
    note: varchar({ length: 1000 }),
    ...actor("stock_counts", "startedBy"),
    submittedAt: at(),
    ...actor("stock_counts", "submittedBy"),
    decidedAt: at(),
    ...actor("stock_counts", "decidedBy"),
    cancelledAt: at(),
    adjustmentId: idRef().references(() => stockAdjustments._id, { name: "stock_counts_adjustment_id_fkey" }),
    requestKey: varchar({ length: 200 }),
    ...timestamps(),
  },
  (t) => [
    unique().on(t.number),
    index().on(t.status, t.createdAt.desc().nullsFirst()),
    index().on(t.locationId, t.createdAt.desc().nullsFirst()),
    index().on(t.createdAt.desc().nullsFirst()),
    requestKeyUnique(t.requestKey),
    oneOf("stock_counts_status_check", t.status, COUNT_STATUSES),
    oneOf("stock_counts_scope_check", t.scope, COUNT_SCOPES),
  ],
);

/**
 * `stock_counts.lines`. `expected` is the level's on-hand when the line was
 * first counted (`expectedAt`); `counted` is null until someone counts it.
 * `supersededBy` names the count that corrected the line after it was
 * counted here, when approval left it out.
 */
export const stockCountLines = table(
  "stock_count_lines",
  {
    _id: idPk(),
    stockCountId: idRef()
      .notNull()
      .references(() => stockCounts._id, { name: "stock_count_lines_stock_count_id_fkey", onDelete: "cascade" }),
    position: position(),
    ...itemColumns("stock_count_lines"),
    barcode: varchar({ length: 80 }),
    expected: qty().notNull().default(0),
    expectedAt: at(),
    counted: qty(),
    countedAt: at(),
    ...actor("stock_count_lines", "countedBy"),
    supersededBy: varchar({ length: 60 }),
    /** G11, an item counted batch by batch: what was found of each (`counted` is their sum with `noBatchCounted`). */
    batchCounts: jsonb().$type<StockCountBatchCount[]>(),
    noBatchCounted: qty(),
  },
  (t) => [
    unique().on(t.stockCountId, t.position),
    // Which open count holds an item; the product-delete guard.
    index().on(t.productId, t.variantId),
  ],
);

/**
 * Stock moving between two branches: drafted, made ready, shipped (the units
 * leave the source, `transfer_out`) and received (`transfer_in`), in one go
 * or in parts. `receiptKeys` are the receipts already recorded: a replay
 * finds its key there and changes nothing.
 */
export const transfers = table(
  "transfers",
  {
    _id: idPk(),
    number: text().notNull(),
    fromLocationId: idRef().notNull().references((): AnyPgColumn => locations._id, { name: "transfers_from_location_id_fkey" }),
    toLocationId: idRef().notNull().references((): AnyPgColumn => locations._id, { name: "transfers_to_location_id_fkey" }),
    status: text().$type<TransferLifecycleStatus>().notNull().default("draft"),
    note: varchar({ length: 2000 }),
    reference: varchar({ length: 120 }),
    ...actor("transfers", "createdBy"),
    shippedAt: at(),
    completedAt: at(),
    cancelledAt: at(),
    events: jsonb().$type<TransferEventEntry[]>().notNull().default([]),
    receiptKeys: text().array().notNull().default([]),
    requestKey: varchar({ length: 200 }),
    ...timestamps(),
  },
  (t) => [
    unique().on(t.number),
    index().on(t.createdAt.desc().nullsFirst()),
    index().on(t.status, t.createdAt.desc().nullsFirst()),
    index().on(t.fromLocationId, t.createdAt.desc().nullsFirst()),
    index().on(t.toLocationId, t.createdAt.desc().nullsFirst()),
    // "What is on its way?" for the Incoming column: Mongo's { status, toLocationId, "items.productId" },
    // with the product half on transfer_items.
    index().on(t.status, t.toLocationId),
    requestKeyUnique(t.requestKey),
    oneOf("transfers_status_check", t.status, TRANSFER_STATUSES),
  ],
);

/**
 * `transfers.items`. `receivedQuantity` arrived and was added at the
 * destination; `rejectedQuantity` was written off on arrival. `unitCost` is
 * what a unit cost at the source when it shipped; the destination takes it.
 */
export const transferItems = table(
  "transfer_items",
  {
    _id: idPk(),
    transferId: idRef()
      .notNull()
      .references(() => transfers._id, { name: "transfer_items_transfer_id_fkey", onDelete: "cascade" }),
    position: position(),
    ...itemColumns("transfer_items"),
    quantity: qty().notNull(),
    receivedQuantity: qty().notNull().default(0),
    rejectedQuantity: qty().notNull().default(0),
    unitCost: cost(),
    /** G11: the batches the units left in; they land in the same batches. */
    batches: jsonb().$type<TransferBatchPortion[]>(),
  },
  (t) => [
    unique().on(t.transferId, t.position),
    // The Incoming column, the open-transfer checks and the product-delete guard.
    index().on(t.productId, t.variantId),
  ],
);

// ── Purchasing ────────────────────────────────────────────────────────────

/**
 * What the business asked a supplier for, for one branch. Moves no stock and
 * no money; goods receipts add to each line's `receivedQuantity`.
 */
export const purchaseOrders = table(
  "purchase_orders",
  {
    _id: idPk(),
    number: text().notNull(),
    supplierId: idRef().notNull().references((): AnyPgColumn => suppliers._id, { name: "purchase_orders_supplier_id_fkey" }),
    supplierName: varchar({ length: 200 }).notNull(),
    /** The branch the goods are for. */
    locationId: idRef().notNull().references((): AnyPgColumn => locations._id, { name: "purchase_orders_location_id_fkey" }),
    status: text().$type<PurchaseOrderStatus>().notNull().default("draft"),
    orderDate: at().notNull(),
    expectedDate: at(),
    pricesIncludeTax: boolean().notNull().default(false),
    currency: varchar({ length: 3 }).notNull(),
    /** Σ lines net of tax. */
    subtotal: money().notNull().default(0),
    taxTotal: money().notNull().default(0),
    total: money().notNull().default(0),
    /** The supplier's quote or reference. */
    supplierReference: varchar({ length: 120 }),
    note: varchar({ length: 2000 }),
    ...actor("purchase_orders", "createdBy"),
    sentAt: at(),
    ...actor("purchase_orders", "sentBy"),
    closedAt: at(),
    cancelledAt: at(),
    events: jsonb().$type<PurchaseOrderEventEntry[]>().notNull().default([]),
    requestKey: varchar({ length: 200 }),
    ...timestamps(),
  },
  (t) => [
    unique().on(t.number),
    index().on(t.createdAt.desc().nullsFirst()),
    index().on(t.status, t.createdAt.desc().nullsFirst()),
    index().on(t.supplierId, t.createdAt.desc().nullsFirst()),
    index().on(t.locationId, t.createdAt.desc().nullsFirst()),
    // Open orders at a branch, for the Incoming column: Mongo's { status, locationId, "lines.productId" },
    // with the product half on purchase_order_lines.
    index().on(t.status, t.locationId),
    requestKeyUnique(t.requestKey),
    oneOf("purchase_orders_status_check", t.status, PURCHASE_ORDER_STATUSES),
  ],
);

/** `purchase_orders.lines`. `receivedQuantity` is Σ goods receipts against the line, moved in the receipt's transaction. */
export const purchaseOrderLines = table(
  "purchase_order_lines",
  {
    _id: idPk(),
    purchaseOrderId: idRef()
      .notNull()
      .references(() => purchaseOrders._id, { name: "purchase_order_lines_purchase_order_id_fkey", onDelete: "cascade" }),
    position: position(),
    ...itemColumns("purchase_order_lines"),
    ...unitColumns(),
    quantity: qty().notNull(),
    /** What one unit costs, as agreed: tax inside it when the order's prices include tax. */
    unitCost: cost().notNull(),
    tax: jsonb().$type<PurchaseTaxSnapshot>().notNull().default(NO_TAX),
    receivedQuantity: qty().notNull().default(0),
    /** Posmic CG-37 (D-490): entered in a pack (a carton of 24); the quantity and per-unit amounts stay the base unit's. */
    ...packColumns(),
  },
  (t) => [
    packCheck("purchase_order_lines_pack_check", t),
    unique().on(t.purchaseOrderId, t.position),
    // The Incoming column, the low-stock reorder list and the product-delete guard.
    index().on(t.productId, t.variantId),
  ],
);

/**
 * Goods that arrived from a supplier at a branch (GRN), against an order or
 * without one; its units went into stock in the same transaction. A receipt
 * entered by mistake is reversed (`status: "reversed"`), never edited.
 */
export const goodsReceipts = table(
  "goods_receipts",
  {
    _id: idPk(),
    number: text().notNull(),
    supplierId: idRef().notNull().references((): AnyPgColumn => suppliers._id, { name: "goods_receipts_supplier_id_fkey" }),
    supplierName: varchar({ length: 200 }).notNull(),
    locationId: idRef().notNull().references((): AnyPgColumn => locations._id, { name: "goods_receipts_location_id_fkey" }),
    purchaseOrderId: idRef().references(() => purchaseOrders._id, { name: "goods_receipts_purchase_order_id_fkey" }),
    purchaseOrderNumber: varchar({ length: 40 }),
    receivedAt: at().notNull(),
    currency: varchar({ length: 3 }).notNull(),
    /** Σ quantity × unitCost: the stock value that came in. */
    totalValue: money().notNull().default(0),
    billingStatus: text().$type<GoodsReceiptBillingStatus>().notNull().default("unbilled"),
    /** The supplier's delivery note or invoice number. */
    supplierReference: varchar({ length: 120 }),
    note: varchar({ length: 2000 }),
    ...actor("goods_receipts", "createdBy"),
    status: text().$type<PostedStatus>().notNull().default("posted"),
    reversedAt: at(),
    ...actor("goods_receipts", "reversedBy"),
    reversalReason: varchar({ length: 500 }),
    /** What the units were worth in stock as they left: the reversal journal's inventory credit. */
    reversedStockValue: money(),
    requestKey: varchar({ length: 200 }),
    ...timestamps(),
  },
  (t) => [
    unique().on(t.number),
    index().on(t.receivedAt.desc().nullsFirst(), t._id.desc().nullsFirst()),
    index().on(t.supplierId, t.receivedAt.desc().nullsFirst()),
    index().on(t.locationId, t.receivedAt.desc().nullsFirst()),
    index().on(t.purchaseOrderId),
    // "What can this supplier still bill at this branch?"
    index().on(t.supplierId, t.locationId, t.billingStatus),
    requestKeyUnique(t.requestKey),
    oneOf("goods_receipts_billing_status_check", t.billingStatus, BILLING_STATUSES),
    oneOf("goods_receipts_status_check", t.status, POSTED_STATUSES),
  ],
);

/**
 * `goods_receipts.lines`. `unitCost` is net of tax: what stock took the units
 * in at. `billedQuantity` and `returnedQuantity` are caches of the bills and
 * returns against the line, moved in their transactions.
 */
export const goodsReceiptLines = table(
  "goods_receipt_lines",
  {
    _id: idPk(),
    goodsReceiptId: idRef()
      .notNull()
      .references(() => goodsReceipts._id, { name: "goods_receipt_lines_goods_receipt_id_fkey", onDelete: "cascade" }),
    position: position(),
    /** The order line this arrived against; null on a receipt without an order. */
    purchaseOrderLineId: idRef().references(() => purchaseOrderLines._id, { name: "goods_receipt_lines_purchase_order_line_id_fkey" }),
    ...itemColumns("goods_receipt_lines"),
    ...unitColumns(),
    quantity: qty().notNull(),
    unitCost: cost().notNull(),
    /**
     * The tax group the bill starts from (the order line's, else the product's
     * at the branch). No foreign key: deleteTaxGroup (lib/tax/tax-admin.ts)
     * asks only receipts not yet billed, so the group of a billed or reversed
     * receipt can still be deleted.
     */
    taxGroupId: idRef(),
    billedQuantity: qty().notNull().default(0),
    returnedQuantity: qty().notNull().default(0),
    /** G11: the batch the units arrived in, its expiry day and the day it was made. */
    batchNumber: varchar({ length: 60 }),
    expiryDate: date({ mode: "string" }),
    manufacturedDate: date({ mode: "string" }),
    /** Reversed: what one unit was worth in stock as it left. */
    reversedUnitCost: cost(),
    /** Posmic CG-37 (D-490): entered in a pack (a carton of 24); the quantity and per-unit amounts stay the base unit's. */
    ...packColumns(),
  },
  (t) => [
    packCheck("goods_receipt_lines_pack_check", t),
    unique().on(t.goodsReceiptId, t.position),
    index().on(t.purchaseOrderLineId),
    // The purchases-by-product report and the product-delete guard.
    index().on(t.productId, t.variantId),
  ],
);

/**
 * What a supplier asks to be paid for (accounts payable): goods that arrived
 * on receipts, and charges with no stock behind them. Left to pay:
 * `total − paidAmount − creditedAmount` (`dueAmount`, a cache moved with
 * them). A bill recorded by mistake is voided, never edited; voiding frees
 * the supplier's invoice number (`supplierReferenceKey` set to null).
 */
export const supplierBills = table(
  "supplier_bills",
  {
    _id: idPk(),
    number: text().notNull(),
    kind: text().$type<SupplierBillKind>().notNull(),
    supplierId: idRef().notNull().references((): AnyPgColumn => suppliers._id, { name: "supplier_bills_supplier_id_fkey" }),
    supplierName: varchar({ length: 200 }).notNull(),
    locationId: idRef().notNull().references((): AnyPgColumn => locations._id, { name: "supplier_bills_location_id_fkey" }),
    /** The supplier's own invoice number, as typed. */
    supplierReference: varchar({ length: 120 }),
    /** It folded (case, spaces): one bill per number per supplier. */
    supplierReferenceKey: varchar({ length: 120 }),
    billDate: at().notNull(),
    dueDate: at().notNull(),
    pricesIncludeTax: boolean().notNull().default(false),
    /**
     * Reverse charge (G17): the supplier charged no tax and the business
     * accounts for it, as output and input tax at once. `taxTotal` is that
     * tax; `total`, what the supplier is owed, leaves it out.
     */
    reverseCharge: boolean().notNull().default(false),
    currency: varchar({ length: 3 }).notNull(),
    subtotal: money().notNull().default(0),
    taxTotal: money().notNull().default(0),
    total: money().notNull().default(0),
    /** Per-rate totals, for the tax report. */
    byRate: jsonb().$type<PurchaseTaxComponent[]>().notNull().default([]),
    /** Σ goods lines' variance. */
    varianceTotal: money().notNull().default(0),
    paidAmount: money().notNull().default(0),
    creditedAmount: money().notNull().default(0),
    dueAmount: money().notNull().default(0),
    status: text().$type<SupplierBillStatus>().notNull().default("unpaid"),
    note: varchar({ length: 2000 }),
    ...actor("supplier_bills", "createdBy"),
    voidedAt: at(),
    ...actor("supplier_bills", "voidedBy"),
    voidReason: varchar({ length: 500 }),
    requestKey: varchar({ length: 200 }),
    ...timestamps(),
  },
  (t) => [
    unique().on(t.number),
    index().on(t.billDate.desc().nullsFirst(), t._id.desc().nullsFirst()),
    index().on(t.supplierId, t.billDate.desc().nullsFirst()),
    index().on(t.locationId, t.billDate.desc().nullsFirst()),
    // Open bills by due date: what to pay next, and the aging buckets.
    index().on(t.supplierId, t.status, t.dueDate),
    index().on(t.status, t.dueDate),
    // The open bills, oldest due first, without reading the paid ones.
    index("supplier_bills_open_due_date_index").on(t.dueDate, t._id).where(sql`${t.dueAmount} > 0`),
    uniqueIndex()
      .on(t.supplierId, t.supplierReferenceKey)
      .where(sql`${t.supplierReferenceKey} is not null`),
    requestKeyUnique(t.requestKey),
    oneOf("supplier_bills_kind_check", t.kind, BILL_KINDS),
    oneOf("supplier_bills_status_check", t.status, BILL_STATUSES),
  ],
);

/** `supplier_bills.goodsReceiptIds`: the receipts a bill bills. */
export const supplierBillGoodsReceipts = table(
  "supplier_bill_goods_receipts",
  {
    supplierBillId: idRef()
      .notNull()
      .references(() => supplierBills._id, { name: "supplier_bill_goods_receipts_supplier_bill_id_fkey", onDelete: "cascade" }),
    goodsReceiptId: idRef()
      .notNull()
      .references(() => goodsReceipts._id, { name: "supplier_bill_goods_receipts_goods_receipt_id_fkey" }),
  },
  (t) => [
    primaryKey({ columns: [t.supplierBillId, t.goodsReceiptId] }),
    // The bills of a receipt (its detail page).
    index().on(t.goodsReceiptId),
  ],
);

/**
 * `supplier_bills.lines`. A goods line keeps the receipt's net unit cost
 * (`receivedUnitCost`) beside the billed price; `variance` is the difference,
 * net of tax. `credited*` are what purchase returns took off the line.
 */
export const supplierBillLines = table(
  "supplier_bill_lines",
  {
    _id: idPk(),
    supplierBillId: idRef()
      .notNull()
      .references(() => supplierBills._id, { name: "supplier_bill_lines_supplier_bill_id_fkey", onDelete: "cascade" }),
    position: position(),
    kind: text().$type<SupplierBillLineKind>().notNull(),
    goodsReceiptId: idRef().references(() => goodsReceipts._id, { name: "supplier_bill_lines_goods_receipt_id_fkey" }),
    goodsReceiptLineId: idRef().references(() => goodsReceiptLines._id, { name: "supplier_bill_lines_goods_receipt_line_id_fkey" }),
    goodsReceiptNumber: varchar({ length: 40 }),
    productId: idRef().references((): AnyPgColumn => products._id, { name: "supplier_bill_lines_product_id_fkey" }), // null on a charge
    variantId: idRef().references((): AnyPgColumn => productVariants._id, { name: "supplier_bill_lines_variant_id_fkey" }),
    /** The product's name, or what the charge is for. */
    description: varchar({ length: 300 }).notNull(),
    sku: varchar({ length: 80 }),
    quantity: qty().notNull(),
    /** As on the supplier's invoice: tax inside it when the bill's prices include tax. */
    unitPrice: cost().notNull(),
    receivedUnitCost: cost(),
    tax: jsonb().$type<PurchaseTaxSnapshot>().notNull().default(NO_TAX),
    /** Net of tax. */
    taxable: money().notNull(),
    taxAmount: money().notNull().default(0),
    /** taxable + taxAmount. */
    total: money().notNull(),
    /** Goods: taxable − quantity × receivedUnitCost. */
    variance: money(),
    creditedQuantity: qty().notNull().default(0),
    creditedTaxable: money().notNull().default(0),
    creditedTax: money().notNull().default(0),
    /** Posmic CG-37 (D-490): entered in a pack (a carton of 24); the quantity and per-unit amounts stay the base unit's. */
    ...packColumns(),
  },
  (t) => [
    packCheck("supplier_bill_lines_pack_check", t),
    unique().on(t.supplierBillId, t.position),
    index().on(t.goodsReceiptLineId),
    // The product-delete guard.
    index().on(t.productId, t.variantId),
    oneOf("supplier_bill_lines_kind_check", t.kind, BILL_LINE_KINDS),
  ],
);

/** `supplier_bills.payments`: the payments allocated to the bill, mirrored on it. `reversedAt` set: no longer counts in `paidAmount`. */
export const supplierBillPayments = table(
  "supplier_bill_payments",
  {
    _id: idPk(),
    supplierBillId: idRef()
      .notNull()
      .references(() => supplierBills._id, { name: "supplier_bill_payments_supplier_bill_id_fkey", onDelete: "cascade" }),
    position: position(),
    paymentId: idRef()
      .notNull()
      .references(() => supplierPayments._id, { name: "supplier_bill_payments_payment_id_fkey" }),
    paymentNumber: varchar({ length: 40 }).notNull(),
    amount: money().notNull(),
    at: at().notNull(),
    reversedAt: at(),
  },
  (t) => [unique().on(t.supplierBillId, t.position), index().on(t.paymentId)],
);

/** `supplier_bills.credits`: the debit notes (purchase returns) taken off the bill. */
export const supplierBillCredits = table(
  "supplier_bill_credits",
  {
    _id: idPk(),
    supplierBillId: idRef()
      .notNull()
      .references(() => supplierBills._id, { name: "supplier_bill_credits_supplier_bill_id_fkey", onDelete: "cascade" }),
    position: position(),
    purchaseReturnId: idRef()
      .notNull()
      .references(() => purchaseReturns._id, { name: "supplier_bill_credits_purchase_return_id_fkey" }),
    purchaseReturnNumber: varchar({ length: 40 }).notNull(),
    amount: money().notNull(),
    at: at().notNull(),
  },
  (t) => [unique().on(t.supplierBillId, t.position), index().on(t.purchaseReturnId)],
);

/**
 * Money paid to a supplier from a branch, allocated across their open bills
 * (or opening dues). What is not allocated stays with the supplier as an
 * advance (`unallocatedAmount`). Never edited: allocations are only added,
 * and a mistake is a reversal (`status: "reversed"`).
 */
export const supplierPayments = table(
  "supplier_payments",
  {
    _id: idPk(),
    number: text().notNull(),
    supplierId: idRef().notNull().references((): AnyPgColumn => suppliers._id, { name: "supplier_payments_supplier_id_fkey" }),
    supplierName: varchar({ length: 200 }).notNull(),
    /** The branch the money left from. */
    locationId: idRef().notNull().references((): AnyPgColumn => locations._id, { name: "supplier_payments_location_id_fkey" }),
    paidAt: at().notNull(),
    /** What the payment settles with the supplier: the money paid plus any tax withheld (G16). */
    amount: money().notNull(),
    /**
     * Tax held back from the supplier and owed to the authority instead (G16,
     * withholding tax): the money that left the account is `amount − withheldAmount`.
     */
    withheldAmount: money().notNull().default(0),
    /** The withholding rate it was worked from, as it stood (no FK: a rate may be deleted later). */
    withholdingRateId: idRef(),
    withholdingName: varchar({ length: 80 }),
    /** Percent. */
    withholdingRate: rate(),
    currency: varchar({ length: 3 }).notNull(),
    /** How it was paid, in words (cash, bank transfer, cheque). */
    method: varchar({ length: 60 }),
    /** The cash or bank account the money left; null on payments made before G2. */
    accountId: idRef().references((): AnyPgColumn => ledgerAccounts._id, { name: "supplier_payments_account_id_fkey" }),
    /** The branch whose cash `accountId` is; null = the payment's branch. */
    accountLocationId: idRef().references((): AnyPgColumn => locations._id, { name: "supplier_payments_account_location_id_fkey" }),
    /** A cheque or transfer number. */
    reference: varchar({ length: 120 }),
    note: varchar({ length: 2000 }),
    allocatedAmount: money().notNull().default(0),
    /** amount − allocatedAmount − refundedAmount: the advance still with the supplier. */
    unallocatedAmount: money().notNull().default(0),
    refundedAmount: money().notNull().default(0),
    /** Later allocations and refunds already made, by the caller's key. */
    allocationKeys: text().array().notNull().default([]),
    status: text().$type<PostedStatus>().notNull().default("posted"),
    reversedAt: at(),
    ...actor("supplier_payments", "reversedBy"),
    reversalReason: varchar({ length: 500 }),
    ...actor("supplier_payments", "createdBy"),
    requestKey: varchar({ length: 200 }),
    ...timestamps(),
  },
  (t) => [
    unique().on(t.number),
    index().on(t.paidAt.desc().nullsFirst(), t._id.desc().nullsFirst()),
    index().on(t.supplierId, t.paidAt.desc().nullsFirst()),
    index().on(t.locationId, t.paidAt.desc().nullsFirst()),
    // Advances waiting to be allocated.
    index().on(t.supplierId, t.unallocatedAmount),
    requestKeyUnique(t.requestKey),
    oneOf("supplier_payments_status_check", t.status, POSTED_STATUSES),
    check("supplier_payments_withheld_check", sql`${t.withheldAmount} >= 0 and ${t.withheldAmount} <= ${t.amount}`),
  ],
);

/**
 * `supplier_payments.allocations`: what the payment paid, bill by bill (or
 * an opening due instead). `batch` is `payment` for what it paid when made;
 * anything else names one later allocation of the advance.
 */
export const supplierPaymentAllocations = table(
  "supplier_payment_allocations",
  {
    _id: idPk(),
    supplierPaymentId: idRef()
      .notNull()
      .references(() => supplierPayments._id, { name: "supplier_payment_allocations_supplier_payment_id_fkey", onDelete: "cascade" }),
    position: position(),
    billId: idRef().references(() => supplierBills._id, { name: "supplier_payment_allocations_bill_id_fkey" }),
    openingDueId: idRef().references((): AnyPgColumn => openingDues._id, { name: "supplier_payment_allocations_opening_due_id_fkey" }),
    /** The number of the bill or opening due it pays. */
    billNumber: varchar({ length: 40 }).notNull(),
    /** The bill's (or opening due's) branch. */
    locationId: idRef().references((): AnyPgColumn => locations._id, { name: "supplier_payment_allocations_location_id_fkey" }),
    amount: money().notNull(),
    at: at().notNull(),
    batch: varchar({ length: 200 }),
    ...actor("supplier_payment_allocations", "by"),
  },
  (t) => [
    unique().on(t.supplierPaymentId, t.position),
    index().on(t.billId),
    index()
      .on(t.openingDueId)
      .where(sql`${t.openingDueId} is not null`),
    // Mongo: billId is required unless openingDueId is set.
    check("supplier_payment_allocations_target_check", sql`${t.billId} is not null or ${t.openingDueId} is not null`),
  ],
);

/**
 * Money a supplier paid back into a cash or bank account
 * (models/purchase-schemas.ts `SupplierRefundSchema`): the same columns
 * under a payment's advance and under a return's credit. Each refund posts
 * its own journal, keyed by its id. `tableName` names the foreign keys.
 */
function refundColumns(tableName: string) {
  return {
    amount: money().notNull(),
    /** When the money came in. */
    at: at().notNull(),
    /** The cash or bank account it came into. */
    accountId: idRef()
      .notNull()
      .references((): AnyPgColumn => ledgerAccounts._id, { name: fkName(tableName, "accountId") }),
    /** The branch whose cash `accountId` is; null = the document's branch. */
    accountLocationId: idRef().references((): AnyPgColumn => locations._id, { name: fkName(tableName, "accountLocationId") }),
    method: varchar({ length: 60 }),
    reference: varchar({ length: 120 }),
    note: varchar({ length: 2000 }),
    ...actor(tableName, "by"),
    /** The caller's key: a replay finds it here and changes nothing. */
    key: varchar({ length: 200 }),
  };
}

/** `supplier_payments.refunds`: an advance no bill will take, paid back. */
export const supplierPaymentRefunds = table(
  "supplier_payment_refunds",
  {
    _id: idPk(),
    supplierPaymentId: idRef()
      .notNull()
      .references(() => supplierPayments._id, { name: "supplier_payment_refunds_supplier_payment_id_fkey", onDelete: "cascade" }),
    position: position(),
    ...refundColumns("supplier_payment_refunds"),
  },
  (t) => [unique().on(t.supplierPaymentId, t.position)],
);

/**
 * Goods sent back to a supplier (the debit note), against the receipt they
 * came on. Units not billed yet come off what can still be billed
 * (`unbilledValue`); units already billed come off what the business owes
 * (`payableCredit`), taken off bills (`appliedToBills`) or paid back
 * (`refunds`); what is left of it is `unappliedCredit`.
 */
export const purchaseReturns = table(
  "purchase_returns",
  {
    _id: idPk(),
    number: text().notNull(),
    supplierId: idRef().notNull().references((): AnyPgColumn => suppliers._id, { name: "purchase_returns_supplier_id_fkey" }),
    supplierName: varchar({ length: 200 }).notNull(),
    locationId: idRef().notNull().references((): AnyPgColumn => locations._id, { name: "purchase_returns_location_id_fkey" }),
    goodsReceiptId: idRef()
      .notNull()
      .references(() => goodsReceipts._id, { name: "purchase_returns_goods_receipt_id_fkey" }),
    goodsReceiptNumber: varchar({ length: 40 }).notNull(),
    returnedAt: at().notNull(),
    reason: text().$type<PurchaseReturnReason>().notNull(),
    currency: varchar({ length: 3 }).notNull(),
    /** Σ quantity × unitCost: the goods' value at the receipt's cost. */
    totalValue: money().notNull().default(0),
    unbilledValue: money().notNull().default(0),
    billedTaxable: money().notNull().default(0),
    billedTax: money().notNull().default(0),
    /** G17: the part of `billedTax` that reverse-charge bills carried (the business's own output tax, never owed to the supplier). */
    reverseChargeTax: money().notNull().default(0),
    /** billedTaxable + billedTax − reverseChargeTax: what the business no longer owes. */
    payableCredit: money().notNull().default(0),
    unappliedCredit: money().notNull().default(0),
    refundedAmount: money().notNull().default(0),
    /** Later applications and refunds already made, by the caller's key. */
    creditKeys: text().array().notNull().default([]),
    note: varchar({ length: 2000 }),
    ...actor("purchase_returns", "createdBy"),
    requestKey: varchar({ length: 200 }),
    ...timestamps(),
  },
  (t) => [
    unique().on(t.number),
    index().on(t.returnedAt.desc().nullsFirst(), t._id.desc().nullsFirst()),
    index().on(t.supplierId, t.returnedAt.desc().nullsFirst()),
    index().on(t.locationId, t.returnedAt.desc().nullsFirst()),
    index().on(t.goodsReceiptId),
    requestKeyUnique(t.requestKey),
    oneOf("purchase_returns_reason_check", t.reason, RETURN_REASONS),
  ],
);

/**
 * `purchase_returns.lines`. `unitCost` is the receipt's net unit cost;
 * `stockUnitCost` what a unit was worth in stock as it left. The units split
 * into `fromUnbilledQuantity` and `fromBilledQuantity` (the latter detailed
 * in `purchase_return_billed_parts`).
 */
export const purchaseReturnLines = table(
  "purchase_return_lines",
  {
    _id: idPk(),
    purchaseReturnId: idRef()
      .notNull()
      .references(() => purchaseReturns._id, { name: "purchase_return_lines_purchase_return_id_fkey", onDelete: "cascade" }),
    position: position(),
    goodsReceiptLineId: idRef()
      .notNull()
      .references(() => goodsReceiptLines._id, { name: "purchase_return_lines_goods_receipt_line_id_fkey" }),
    ...itemColumns("purchase_return_lines"),
    ...unitColumns(),
    quantity: qty().notNull(),
    unitCost: cost().notNull(),
    stockUnitCost: cost(),
    fromUnbilledQuantity: qty().notNull().default(0),
    fromBilledQuantity: qty().notNull().default(0),
    /** fromUnbilledQuantity × unitCost. */
    unbilledValue: money().notNull().default(0),
    /** Posmic CG-37 (D-490): entered in a pack (a carton of 24); the quantity and per-unit amounts stay the base unit's. */
    ...packColumns(),
  },
  (t) => [
    packCheck("purchase_return_lines_pack_check", t),
    unique().on(t.purchaseReturnId, t.position),
    index().on(t.goodsReceiptLineId),
    // The purchases-by-product report and the product-delete guard.
    index().on(t.productId, t.variantId),
  ],
);

/** `purchase_returns.lines[].billed`: the billed units of a return line, bill line by bill line, at the billed price with its tax. */
export const purchaseReturnBilledParts = table(
  "purchase_return_billed_parts",
  {
    _id: idPk(),
    purchaseReturnLineId: idRef()
      .notNull()
      .references(() => purchaseReturnLines._id, { name: "purchase_return_billed_parts_purchase_return_line_id_fkey", onDelete: "cascade" }),
    position: position(),
    billId: idRef()
      .notNull()
      .references(() => supplierBills._id, { name: "purchase_return_billed_parts_bill_id_fkey" }),
    billNumber: varchar({ length: 40 }).notNull(),
    billLineId: idRef()
      .notNull()
      .references(() => supplierBillLines._id, { name: "purchase_return_billed_parts_bill_line_id_fkey" }),
    quantity: qty().notNull(),
    /** The bill line's net price per unit. */
    unitTaxable: cost().notNull(),
    taxable: money().notNull(),
    tax: money().notNull().default(0),
    total: money().notNull(),
  },
  (t) => [unique().on(t.purchaseReturnLineId, t.position), index().on(t.billLineId)],
);

/**
 * `purchase_returns.appliedToBills`: the credit taken off bills' dues. `batch`
 * `return` (or null) for what the return took when it was made; anything
 * else names one later application. `at` null: with the return itself.
 */
export const purchaseReturnApplications = table(
  "purchase_return_applications",
  {
    _id: idPk(),
    purchaseReturnId: idRef()
      .notNull()
      .references(() => purchaseReturns._id, { name: "purchase_return_applications_purchase_return_id_fkey", onDelete: "cascade" }),
    position: position(),
    billId: idRef()
      .notNull()
      .references(() => supplierBills._id, { name: "purchase_return_applications_bill_id_fkey" }),
    billNumber: varchar({ length: 40 }).notNull(),
    amount: money().notNull(),
    at: at(),
    batch: varchar({ length: 200 }),
    /** The bill's branch (a later application may settle a bill at another branch). */
    locationId: idRef().references((): AnyPgColumn => locations._id, { name: "purchase_return_applications_location_id_fkey" }),
    ...actor("purchase_return_applications", "by"),
  },
  (t) => [unique().on(t.purchaseReturnId, t.position), index().on(t.billId)],
);

/** `purchase_returns.refunds`: credit the supplier paid back. */
export const purchaseReturnRefunds = table(
  "purchase_return_refunds",
  {
    _id: idPk(),
    purchaseReturnId: idRef()
      .notNull()
      .references(() => purchaseReturns._id, { name: "purchase_return_refunds_purchase_return_id_fkey", onDelete: "cascade" }),
    position: position(),
    ...refundColumns("purchase_return_refunds"),
  },
  (t) => [unique().on(t.purchaseReturnId, t.position)],
);
