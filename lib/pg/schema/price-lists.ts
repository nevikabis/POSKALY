import { sql } from "drizzle-orm";
import { boolean, check, date, foreignKey, index, integer, jsonb, text, uniqueIndex, varchar } from "drizzle-orm/pg-core";
import { at, cost, idPk, table, idRef, money, qty, rate, timestamps } from "../columns";
import { products, productVariants } from "./catalog";
import { users as staff } from "./identity";
import { suppliers } from "./parties";

/**
 * CG3 W2-T4 (G3.3, G4.5, G6.1, G6.5, G6.8; Q39): price lists and the supplier catalogue.
 *
 * - `price_lists`: one entity for every kind of special price (retail by channel, wholesale, member, branch, promotion,
 *   another currency): a currency, a validity (dates, and weekday and hour `windows`), a status (`active` or `off`: a list
 *   is turned off, never deleted; "scheduled" and "expired" are worked out from the dates), and a rule for every product
 *   without a row of its own (`rule_percent_off`, rounded to `round_to`). Pinned by `version` on every write.
 * - `price_list_items`: a product's (or a variant's) price on the list, one row per quantity tier (`min_qty` 1 is the
 *   first tier), at a price or a percent off the shelf price.
 * - `price_list_assignments`: who the list is for: a customer, a customer group, a channel (`pos`, `portal`, `b2b`,
 *   `online`) or a branch; taken off by stamping `removed_at`, so who held it when stays.
 * - `supplier_items`: what a supplier sells us: their SKU, pack, cost in their currency (with price breaks), minimum
 *   order, lead time, and whether they are the preferred supplier for the product. The PO line picker and the reorder
 *   suggestions read it. `suppliers.lead_days` (the default lead time) is a column of `suppliers` (join note).
 *
 * The resolution rule is till-core's (`pricing/price-list.ts`, spec/vectors/price-lists.json).
 */

export const PRICE_LIST_KINDS = ["retail", "wholesale", "member", "branch", "promotion", "currency"] as const;
export type PriceListKind = (typeof PRICE_LIST_KINDS)[number];

export const PRICE_LIST_STATUSES = ["active", "off"] as const;
export type PriceListStatus = (typeof PRICE_LIST_STATUSES)[number];

export const PRICE_LIST_ASSIGNMENT_KINDS = ["customer", "group", "channel", "branch"] as const;
export type PriceListAssignmentKind = (typeof PRICE_LIST_ASSIGNMENT_KINDS)[number];

/** The channels a list may name (the context's `channel`): the till, the customer portal, the B2B portal, online orders. */
export const PRICE_LIST_CHANNELS = ["pos", "portal", "b2b", "online"] as const;
export type PriceListChannel = (typeof PRICE_LIST_CHANNELS)[number];

export const PRICE_LIST_NAME_MAX = 120;
export const PRICE_LIST_NOTES_MAX = 1000;
/** The most rows (all tiers) one list holds. */
export const MAX_PRICE_LIST_ITEMS = 20_000;
/** The most rows a till's snapshot carries across its lists (the lists past it are priced online). */
export const MAX_SNAPSHOT_PRICE_LIST_ITEMS = 30_000;
/** The most weekday and hour windows one list holds. */
export const MAX_PRICE_LIST_WINDOWS = 14;
/** The most price breaks one supplier item holds. */
export const MAX_SUPPLIER_ITEM_BREAKS = 12;

/** A weekday and hour window: ISO weekdays (Monday 1 to Sunday 7), minutes since midnight, `from` < `to` <= 1440. */
export interface PriceListWindowJson {
  days: number[];
  from: number;
  to: number;
}

/** A supplier's price break: from this quantity (in the supplier's units) the unit costs this, in the supplier's currency. */
export interface SupplierBreakJson {
  minQty: number;
  cost: number;
}

const oneOf = (column: unknown, values: readonly string[]) => sql`${column} in (${sql.raw(values.map((value) => `'${value}'`).join(", "))})`;

export const priceLists = table(
  "price_lists",
  {
    _id: idPk(),
    name: varchar({ length: PRICE_LIST_NAME_MAX }).notNull(),
    kind: text().$type<PriceListKind>().notNull().default("retail"),
    /** ISO 4217. A list prices a document only in its own currency. */
    currency: varchar({ length: 3 }).notNull(),
    status: text().$type<PriceListStatus>().notNull().default("active"),
    /** First business day it prices; null: from the start. */
    validFrom: date({ mode: "string" }),
    /** Last business day it prices; null: no end. */
    validTo: date({ mode: "string" }),
    /** Weekday and hour windows (`PriceListWindowJson[]`); empty: every day and hour. */
    windows: jsonb().$type<PriceListWindowJson[]>().notNull().default(sql`'[]'::jsonb`),
    /** Products without a row: this percent off the shelf price; null: such a product is not on the list. */
    rulePercentOff: rate(),
    /** Round the rule's price to a multiple of this (0.05); null: the currency's places. */
    roundTo: money(),
    notes: varchar({ length: PRICE_LIST_NOTES_MAX }),
    version: integer().notNull().default(1),
    createdBy: idRef(),
    updatedBy: idRef(),
    ...timestamps(),
  },
  (t) => [
    uniqueIndex("price_lists_name_key").on(sql`lower(${t.name})`),
    index("price_lists_status_idx").on(t.status, t.updatedAt),
    check("price_lists_kind_check", oneOf(t.kind, PRICE_LIST_KINDS)),
    check("price_lists_status_check", oneOf(t.status, PRICE_LIST_STATUSES)),
    check("price_lists_name_check", sql`btrim(${t.name}) <> ''`),
    check("price_lists_currency_check", sql`${t.currency} ~ '^[A-Z]{3}$'`),
    check("price_lists_dates_check", sql`${t.validTo} is null or ${t.validFrom} is null or ${t.validTo} >= ${t.validFrom}`),
    check("price_lists_windows_check", sql`jsonb_typeof(${t.windows}) = 'array'`),
    check("price_lists_rule_check", sql`${t.rulePercentOff} is null or (${t.rulePercentOff} >= 0 and ${t.rulePercentOff} <= 100)`),
    check("price_lists_round_to_check", sql`${t.roundTo} is null or ${t.roundTo} > 0`),
    check("price_lists_version_check", sql`${t.version} > 0`),
    foreignKey({ name: "price_lists_created_by_fkey", columns: [t.createdBy], foreignColumns: [staff.id] }),
    foreignKey({ name: "price_lists_updated_by_fkey", columns: [t.updatedBy], foreignColumns: [staff.id] }),
  ],
);

export const priceListItems = table(
  "price_list_items",
  {
    _id: idPk(),
    priceListId: idRef().notNull(),
    productId: idRef().notNull(),
    /** Null: the product, every variant without a row of its own. */
    variantId: idRef(),
    /** The least quantity of the sale line (in the item's own units) this tier prices; 1: the first tier. */
    minQty: qty().notNull().default(1),
    /** One unit's price; null: `percent_off` prices it. */
    price: money(),
    /** Percent off the shelf price at the branch; null: `price` prices it. */
    percentOff: rate(),
    ...timestamps(),
  },
  (t) => [
    uniqueIndex("price_list_items_tier_key").on(t.priceListId, t.productId, sql`coalesce(${t.variantId}, '')`, t.minQty),
    index("price_list_items_product_idx").on(t.productId),
    check("price_list_items_price_check", sql`(${t.price} is null) <> (${t.percentOff} is null) and (${t.price} is null or ${t.price} >= 0)`),
    check("price_list_items_percent_check", sql`${t.percentOff} is null or (${t.percentOff} > 0 and ${t.percentOff} <= 100)`),
    check("price_list_items_min_qty_check", sql`${t.minQty} > 0`),
    foreignKey({ name: "price_list_items_price_list_id_fkey", columns: [t.priceListId], foreignColumns: [priceLists._id] }).onDelete("cascade"),
    foreignKey({ name: "price_list_items_product_id_fkey", columns: [t.productId], foreignColumns: [products._id] }).onDelete("cascade"),
    foreignKey({ name: "price_list_items_variant_id_fkey", columns: [t.variantId], foreignColumns: [productVariants._id] }).onDelete("cascade"),
  ],
);

export const priceListAssignments = table(
  "price_list_assignments",
  {
    _id: idPk(),
    priceListId: idRef().notNull(),
    kind: text().$type<PriceListAssignmentKind>().notNull(),
    /** A customer's, group's or branch's id; for a channel, its key (`pos`, `portal`, `b2b`, `online`). No foreign key: it names four tables. */
    target: varchar({ length: 64 }).notNull(),
    assignedAt: at().notNull().defaultNow(),
    assignedBy: idRef(),
    /** Taken off the list; null while it counts. */
    removedAt: at(),
    removedBy: idRef(),
  },
  (t) => [
    uniqueIndex("price_list_assignments_live_key").on(t.priceListId, t.kind, t.target).where(sql`${t.removedAt} is null`),
    index("price_list_assignments_target_idx").on(t.kind, t.target).where(sql`${t.removedAt} is null`),
    check("price_list_assignments_kind_check", oneOf(t.kind, PRICE_LIST_ASSIGNMENT_KINDS)),
    check("price_list_assignments_target_check", sql`btrim(${t.target}) <> ''`),
    check("price_list_assignments_removed_check", sql`${t.removedBy} is null or ${t.removedAt} is not null`),
    foreignKey({ name: "price_list_assignments_price_list_id_fkey", columns: [t.priceListId], foreignColumns: [priceLists._id] }).onDelete("cascade"),
    foreignKey({ name: "price_list_assignments_assigned_by_fkey", columns: [t.assignedBy], foreignColumns: [staff.id] }),
    foreignKey({ name: "price_list_assignments_removed_by_fkey", columns: [t.removedBy], foreignColumns: [staff.id] }),
  ],
);

export const supplierItems = table(
  "supplier_items",
  {
    _id: idPk(),
    supplierId: idRef().notNull(),
    productId: idRef().notNull(),
    /** Null: the product, every variant. */
    variantId: idRef(),
    /** The supplier's own code for it. */
    supplierSku: varchar({ length: 80 }),
    /** Units in one pack of theirs ("Box of 12" is 12); 1: sold by the unit. */
    packQty: qty().notNull().default(1),
    /** What the pack is called ("Box"); null: "Pack". */
    packLabel: varchar({ length: 40 }),
    /** One unit's cost in `currency`, before price breaks. */
    cost: cost().notNull().default(0),
    /** ISO 4217; null: the business's own currency. */
    currency: varchar({ length: 3 }),
    /** Price breaks (`SupplierBreakJson[]`, ascending by `minQty`): the unit cost from that quantity. */
    breaks: jsonb().$type<SupplierBreakJson[]>().notNull().default(sql`'[]'::jsonb`),
    /** The least quantity they sell, in the item's units; null: none. */
    minOrderQty: qty(),
    /** Days from order to delivery; null: the supplier's own `lead_days`. */
    leadDays: integer(),
    /** The supplier the PO picker and reorder suggestions prefer for the product; at most one live per item. */
    isPreferred: boolean().notNull().default(false),
    /** A removed item is kept (history of what was bought) but not offered. */
    isActive: boolean().notNull().default(true),
    /** The last day a PO line for it was received or ordered (set by purchasing); null: never. */
    lastBoughtAt: at(),
    createdBy: idRef(),
    updatedBy: idRef(),
    ...timestamps(),
  },
  (t) => [
    uniqueIndex("supplier_items_live_key").on(t.supplierId, t.productId, sql`coalesce(${t.variantId}, '')`).where(sql`${t.isActive}`),
    uniqueIndex("supplier_items_preferred_key").on(t.productId, sql`coalesce(${t.variantId}, '')`).where(sql`${t.isPreferred} and ${t.isActive}`),
    index("supplier_items_supplier_idx").on(t.supplierId, t.isActive),
    index("supplier_items_product_idx").on(t.productId),
    index("supplier_items_sku_idx").on(t.supplierId, t.supplierSku),
    check("supplier_items_pack_qty_check", sql`${t.packQty} > 0`),
    check("supplier_items_cost_check", sql`${t.cost} >= 0`),
    check("supplier_items_currency_check", sql`${t.currency} is null or ${t.currency} ~ '^[A-Z]{3}$'`),
    check("supplier_items_breaks_check", sql`jsonb_typeof(${t.breaks}) = 'array'`),
    check("supplier_items_min_order_check", sql`${t.minOrderQty} is null or ${t.minOrderQty} > 0`),
    check("supplier_items_lead_days_check", sql`${t.leadDays} is null or ${t.leadDays} between 0 and 3650`),
    check("supplier_items_preferred_check", sql`not ${t.isPreferred} or ${t.isActive}`),
    foreignKey({ name: "supplier_items_supplier_id_fkey", columns: [t.supplierId], foreignColumns: [suppliers._id] }),
    foreignKey({ name: "supplier_items_product_id_fkey", columns: [t.productId], foreignColumns: [products._id] }).onDelete("cascade"),
    foreignKey({ name: "supplier_items_variant_id_fkey", columns: [t.variantId], foreignColumns: [productVariants._id] }).onDelete("cascade"),
    foreignKey({ name: "supplier_items_created_by_fkey", columns: [t.createdBy], foreignColumns: [staff.id] }),
    foreignKey({ name: "supplier_items_updated_by_fkey", columns: [t.updatedBy], foreignColumns: [staff.id] }),
  ],
);
