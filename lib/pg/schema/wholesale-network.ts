import { sql } from "drizzle-orm";
import { check, foreignKey, index, jsonb, text, uniqueIndex, varchar } from "drizzle-orm/pg-core";
import { at, idPk, idRef, qty, timestamps, table } from "../columns";
import { products } from "./catalog";
import { users as staff } from "./identity";
import { promotions } from "./marketing";
import { customers } from "./parties";
import { sales } from "./sales";

/**
 * BT W1 Wholesale (D-763; docs/business-types/04-wholesale.md "Customer type & terms", "Territory & area", "Dealer/
 * distributor offers", "Customer MOQ"):
 *
 * - `sales_territories` → `sales_areas` → a customer (`customer_network.area_id`): where a dealer sells, each with its rep
 *   (a staff member); branch regions stay as they are. Closed, never deleted.
 * - `customer_network`: one row per customer that has a place in the network: its parent (a Sub-dealer's or Retailer's
 *   Dealer or Distributor; no cycles, checked by core), its area and its own rep (over the area's).
 * - `promotion_network_terms`: an offer kept to some trade types and/or territories (beside the promotion's own
 *   eligibility, which this does not change). No row: every customer as before.
 * - `customer_moqs`: a product's minimum order quantity and pack (the quantity a multiple of it), for everyone, one trade
 *   type or one customer (the customer's over the trade's over everyone's). Changed by voiding the old row.
 * - `moq_overrides`: a short-lived leave to go under the minimum on one document kind, given with a reason by a member who
 *   holds `sales.moq_override` (audited), used by the next document that needs it.
 * - `moq_flags`: an offline till sale replayed under the minimum: accepted (the goods left) and flagged for review.
 */

export const NETWORK_STATUSES = ["active", "closed"] as const;
export type NetworkStatus = (typeof NETWORK_STATUSES)[number];
export const MOQ_STATUSES = ["active", "void"] as const;
export type MoqStatus = (typeof MOQ_STATUSES)[number];
export const MOQ_DOCUMENTS = ["quotation", "sales_order", "sale"] as const;
export type MoqDocument = (typeof MOQ_DOCUMENTS)[number];
export const MOQ_OVERRIDE_STATUSES = ["open", "used", "void"] as const;
export type MoqOverrideStatus = (typeof MOQ_OVERRIDE_STATUSES)[number];
export const MOQ_FLAG_STATUSES = ["open", "cleared"] as const;
export type MoqFlagStatus = (typeof MOQ_FLAG_STATUSES)[number];

const oneOf = (column: unknown, values: readonly string[]) => sql`${column} in (${sql.raw(values.map((value) => `'${value}'`).join(", "))})`;

export const salesTerritories = table(
  "sales_territories",
  {
    _id: idPk(),
    name: varchar({ length: 120 }).notNull(),
    code: varchar({ length: 30 }),
    /** The territory's rep (a staff member); an area's or a customer's own rep is over it. */
    repId: idRef(),
    status: text().$type<NetworkStatus>().notNull().default("active"),
    ...timestamps(),
  },
  (t) => [
    check("sales_territories_status_check", oneOf(t.status, NETWORK_STATUSES)),
    uniqueIndex("sales_territories_name_key").on(sql`lower(${t.name})`).where(sql`${t.status} = 'active'`),
    foreignKey({ name: "sales_territories_rep_id_fkey", columns: [t.repId], foreignColumns: [staff.id] }),
  ],
);

export const salesAreas = table(
  "sales_areas",
  {
    _id: idPk(),
    territoryId: idRef().notNull(),
    name: varchar({ length: 120 }).notNull(),
    repId: idRef(),
    status: text().$type<NetworkStatus>().notNull().default("active"),
    ...timestamps(),
  },
  (t) => [
    check("sales_areas_status_check", oneOf(t.status, NETWORK_STATUSES)),
    uniqueIndex("sales_areas_territory_name_key").on(t.territoryId, sql`lower(${t.name})`).where(sql`${t.status} = 'active'`),
    index("sales_areas_territory_idx").on(t.territoryId),
    foreignKey({ name: "sales_areas_territory_id_fkey", columns: [t.territoryId], foreignColumns: [salesTerritories._id] }),
    foreignKey({ name: "sales_areas_rep_id_fkey", columns: [t.repId], foreignColumns: [staff.id] }),
  ],
);

export const customerNetwork = table(
  "customer_network",
  {
    _id: idPk(),
    customerId: idRef().notNull(),
    /** The Dealer or Distributor this customer buys under; null: none (a top of the network). */
    parentId: idRef(),
    areaId: idRef(),
    /** The customer's own rep; null: the area's (else the territory's). */
    repId: idRef(),
    setBy: idRef(),
    ...timestamps(),
  },
  (t) => [
    check("customer_network_parent_check", sql`${t.parentId} is null or ${t.parentId} <> ${t.customerId}`),
    uniqueIndex("customer_network_customer_key").on(t.customerId),
    index("customer_network_parent_idx").on(t.parentId).where(sql`${t.parentId} is not null`),
    index("customer_network_area_idx").on(t.areaId).where(sql`${t.areaId} is not null`),
    foreignKey({ name: "customer_network_customer_id_fkey", columns: [t.customerId], foreignColumns: [customers._id] }),
    foreignKey({ name: "customer_network_parent_id_fkey", columns: [t.parentId], foreignColumns: [customers._id] }),
    foreignKey({ name: "customer_network_area_id_fkey", columns: [t.areaId], foreignColumns: [salesAreas._id] }),
    foreignKey({ name: "customer_network_rep_id_fkey", columns: [t.repId], foreignColumns: [staff.id] }),
  ],
);

export const promotionNetworkTerms = table(
  "promotion_network_terms",
  {
    _id: idPk(),
    promotionId: idRef().notNull(),
    /** Trade type keys ("dealer", "distributor"); empty: any trade. */
    tradeTypes: jsonb().$type<string[]>().notNull().default([]),
    /** Territory ids; empty: any territory. */
    territoryIds: jsonb().$type<string[]>().notNull().default([]),
    setBy: idRef(),
    ...timestamps(),
  },
  (t) => [
    check("promotion_network_terms_lists_check", sql`jsonb_typeof(${t.tradeTypes}) = 'array' and jsonb_typeof(${t.territoryIds}) = 'array'`),
    uniqueIndex("promotion_network_terms_promotion_key").on(t.promotionId),
    foreignKey({ name: "promotion_network_terms_promotion_id_fkey", columns: [t.promotionId], foreignColumns: [promotions._id] }),
  ],
);

export const customerMoqs = table(
  "customer_moqs",
  {
    _id: idPk(),
    productId: idRef().notNull(),
    /** For one trade type's customers; null with `customer_id` null: everyone. */
    tradeType: text(),
    /** For one customer (over their trade's and everyone's). */
    customerId: idRef(),
    minQty: qty().notNull(),
    /** The quantity a multiple of it (a carton of 12); null: any. */
    packQty: qty(),
    note: varchar({ length: 200 }),
    status: text().$type<MoqStatus>().notNull().default("active"),
    setBy: idRef(),
    voidedBy: idRef(),
    ...timestamps(),
  },
  (t) => [
    check("customer_moqs_status_check", oneOf(t.status, MOQ_STATUSES)),
    check("customer_moqs_scope_check", sql`${t.tradeType} is null or ${t.customerId} is null`),
    check("customer_moqs_trade_type_check", sql`${t.tradeType} is null or ${t.tradeType} ~ '^[a-z][a-z0-9_]{0,39}$'`),
    check("customer_moqs_qty_check", sql`${t.minQty} > 0 and (${t.packQty} is null or ${t.packQty} > 0)`),
    uniqueIndex("customer_moqs_scope_key").on(t.productId, sql`coalesce(${t.tradeType}, '')`, sql`coalesce(${t.customerId}, '')`).where(sql`${t.status} = 'active'`),
    index("customer_moqs_customer_idx").on(t.customerId).where(sql`${t.customerId} is not null`),
    foreignKey({ name: "customer_moqs_product_id_fkey", columns: [t.productId], foreignColumns: [products._id] }),
    foreignKey({ name: "customer_moqs_customer_id_fkey", columns: [t.customerId], foreignColumns: [customers._id] }),
  ],
);

export const moqOverrides = table(
  "moq_overrides",
  {
    _id: idPk(),
    document: text().$type<MoqDocument>().notNull(),
    /** Null: a walk-in (a till sale without a customer). */
    customerId: idRef(),
    productId: idRef().notNull(),
    reason: varchar({ length: 300 }).notNull(),
    grantedBy: idRef(),
    expiresAt: at().notNull(),
    status: text().$type<MoqOverrideStatus>().notNull().default("open"),
    /** The document that used it (its number or id). */
    usedRef: varchar({ length: 60 }),
    usedAt: at(),
    ...timestamps(),
  },
  (t) => [
    check("moq_overrides_document_check", oneOf(t.document, MOQ_DOCUMENTS)),
    check("moq_overrides_status_check", oneOf(t.status, MOQ_OVERRIDE_STATUSES)),
    check("moq_overrides_reason_check", sql`length(trim(${t.reason})) >= 3`),
    index("moq_overrides_open_idx").on(t.productId, t.document).where(sql`${t.status} = 'open'`),
    foreignKey({ name: "moq_overrides_product_id_fkey", columns: [t.productId], foreignColumns: [products._id] }),
    foreignKey({ name: "moq_overrides_customer_id_fkey", columns: [t.customerId], foreignColumns: [customers._id] }),
  ],
);

export const moqFlags = table(
  "moq_flags",
  {
    _id: idPk(),
    saleId: idRef().notNull(),
    productId: idRef().notNull(),
    customerId: idRef(),
    qty: qty().notNull(),
    minQty: qty().notNull(),
    packQty: qty(),
    status: text().$type<MoqFlagStatus>().notNull().default("open"),
    clearedBy: idRef(),
    note: varchar({ length: 300 }),
    ...timestamps(),
  },
  (t) => [
    check("moq_flags_status_check", oneOf(t.status, MOQ_FLAG_STATUSES)),
    uniqueIndex("moq_flags_sale_product_key").on(t.saleId, t.productId),
    index("moq_flags_open_idx").on(t.createdAt.desc().nullsFirst()).where(sql`${t.status} = 'open'`),
    foreignKey({ name: "moq_flags_sale_id_fkey", columns: [t.saleId], foreignColumns: [sales._id] }),
    foreignKey({ name: "moq_flags_product_id_fkey", columns: [t.productId], foreignColumns: [products._id] }),
  ],
);
