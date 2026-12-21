import { sql } from "drizzle-orm";
import { check, date, foreignKey, index, integer, text, uniqueIndex, varchar } from "drizzle-orm/pg-core";
import { idPk, idRef, money, qty, timestamps, table } from "../columns";
import { products } from "./catalog";

/**
 * BT T3 Fashion (D-767; docs/business-types/00-shared-foundations.md "Season ও Collection"): a shared feature any shop may
 * switch on (Settings → Inventory "Collections"; a fashion shop starts with it on).
 *
 * - `collections`: a season's or a line's styles ("Eid 2026", "Summer linen"): its season's name, its days, a target in
 *   units and in sales, active or archived.
 * - `collection_products`: its products, in order; a product may be in several collections (this summer's and the sale
 *   rail's).
 */

export const COLLECTION_STATUSES = ["active", "archived"] as const;
export type CollectionStatus = (typeof COLLECTION_STATUSES)[number];

const oneOf = (column: unknown, values: readonly string[]) => sql`${column} in (${sql.raw(values.map((value) => `'${value}'`).join(", "))})`;

export const collections = table(
  "collections",
  {
    _id: idPk(),
    name: varchar({ length: 120 }).notNull(),
    season: varchar({ length: 60 }),
    startsOn: date({ mode: "string" }),
    endsOn: date({ mode: "string" }),
    targetUnits: qty(),
    targetSales: money(),
    note: varchar({ length: 500 }),
    status: text().$type<CollectionStatus>().notNull().default("active"),
    ...timestamps(),
  },
  (t) => [
    check("collections_status_check", oneOf(t.status, COLLECTION_STATUSES)),
    check("collections_name_check", sql`length(btrim(${t.name})) > 0`),
    check("collections_days_check", sql`${t.startsOn} is null or ${t.endsOn} is null or ${t.startsOn} <= ${t.endsOn}`),
    check("collections_targets_check", sql`coalesce(${t.targetUnits}, 0) >= 0 and coalesce(${t.targetSales}, 0) >= 0`),
    index("collections_status_idx").on(t.status),
  ],
);

export const collectionProducts = table(
  "collection_products",
  {
    _id: idPk(),
    collectionId: idRef().notNull(),
    productId: idRef().notNull(),
    position: integer().notNull(),
    ...timestamps(),
  },
  (t) => [
    uniqueIndex("collection_products_key").on(t.collectionId, t.productId),
    index("collection_products_product_idx").on(t.productId),
    foreignKey({ name: "collection_products_collection_id_fkey", columns: [t.collectionId], foreignColumns: [collections._id] }),
    foreignKey({ name: "collection_products_product_id_fkey", columns: [t.productId], foreignColumns: [products._id] }),
  ],
);
