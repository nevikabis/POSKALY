import { sql } from "drizzle-orm";
import { check, foreignKey, index, smallint, text, uniqueIndex, varchar } from "drizzle-orm/pg-core";
import { idPk, idRef, timestamps, table } from "../columns";
import { products } from "./catalog";

/**
 * BT A shared (D-774; docs/business-types/00-shared-foundations.md F4): how one product stands to another, any type's.
 *
 * - `product_relations`: one typed link between two products of the catalogue.
 *     `compatible_with`  fits or works with (a bulb with a fitting, a filter with a pump); either way, kept once.
 *     `supersedes`       `product_id` is the current part that replaced `related_product_id` (the old one); an old part has
 *                        one replacement at a time and the chain never turns back on itself (core's cycle check).
 *     `alternate`        the same part from another maker (OEM and aftermarket); either way, kept once.
 *   A symmetric kind is stored with the smaller id first, so a pair is one row. Cross-sell stays in D-771's
 *   `cross_sell_links` (the till's suggestions); the relation service reads it as the fourth kind, one truth.
 * - `product_part_numbers`: the numbers a product is known by besides its SKU and barcode: the maker's OEM number, an
 *   aftermarket number, an old number. Looked up normalised (case, spaces and dashes dropped): "this number → the
 *   current part and its alternates" (core's `product-relations/part-lookup.ts`).
 *
 * Rows are voided, never deleted: a voided link or number keeps its row and stops counting.
 */

export const PRODUCT_RELATION_KINDS = ["compatible_with", "supersedes", "alternate"] as const;
export type ProductRelationKind = (typeof PRODUCT_RELATION_KINDS)[number];
export const PRODUCT_RELATION_STATUSES = ["active", "void"] as const;
export type ProductRelationStatus = (typeof PRODUCT_RELATION_STATUSES)[number];
export const PART_NUMBER_KINDS = ["oem", "aftermarket", "old", "maker"] as const;
export type PartNumberKind = (typeof PART_NUMBER_KINDS)[number];

const oneOf = (column: unknown, values: readonly string[]) => sql`${column} in (${sql.raw(values.map((value) => `'${value}'`).join(", "))})`;

export const productRelations = table(
  "product_relations",
  {
    _id: idPk(),
    kind: text().$type<ProductRelationKind>().notNull(),
    productId: idRef().notNull(),
    relatedProductId: idRef().notNull(),
    /** Shown beside the link ("fits 2015 on", "brass, not steel"). */
    note: varchar({ length: 200 }),
    sortOrder: smallint().notNull().default(0),
    status: text().$type<ProductRelationStatus>().notNull().default("active"),
    createdBy: idRef(),
    voidedBy: idRef(),
    ...timestamps(),
  },
  (t) => [
    check("product_relations_kind_check", oneOf(t.kind, PRODUCT_RELATION_KINDS)),
    check("product_relations_status_check", oneOf(t.status, PRODUCT_RELATION_STATUSES)),
    check("product_relations_self_check", sql`${t.productId} <> ${t.relatedProductId}`),
    // A symmetric pair is kept once, the smaller id first.
    check("product_relations_order_check", sql`${t.kind} = 'supersedes' or ${t.productId} < ${t.relatedProductId}`),
    uniqueIndex("product_relations_pair_key").on(t.kind, t.productId, t.relatedProductId).where(sql`${t.status} = 'active'`),
    // An old part has one replacement at a time.
    uniqueIndex("product_relations_superseded_key").on(t.relatedProductId).where(sql`${t.kind} = 'supersedes' and ${t.status} = 'active'`),
    index("product_relations_related_idx").on(t.relatedProductId, t.kind),
    foreignKey({ name: "product_relations_product_id_fkey", columns: [t.productId], foreignColumns: [products._id] }),
    foreignKey({ name: "product_relations_related_product_id_fkey", columns: [t.relatedProductId], foreignColumns: [products._id] }),
  ],
);

export const productPartNumbers = table(
  "product_part_numbers",
  {
    _id: idPk(),
    productId: idRef().notNull(),
    kind: text().$type<PartNumberKind>().notNull().default("oem"),
    /** As written on the box or the catalogue ("04152-YZZA6"). */
    number: varchar({ length: 60 }).notNull(),
    /** Upper case, letters and digits only ("04152YZZA6"): what a lookup matches. */
    numberNormalized: varchar({ length: 60 }).notNull(),
    /** Whose number it is ("Toyota", "Bosch"); null: not said. */
    maker: varchar({ length: 80 }),
    status: text().$type<ProductRelationStatus>().notNull().default("active"),
    ...timestamps(),
  },
  (t) => [
    check("product_part_numbers_kind_check", oneOf(t.kind, PART_NUMBER_KINDS)),
    check("product_part_numbers_status_check", oneOf(t.status, PRODUCT_RELATION_STATUSES)),
    check("product_part_numbers_number_check", sql`length(btrim(${t.number})) > 0 and ${t.numberNormalized} ~ '^[A-Z0-9]{1,60}$'`),
    uniqueIndex("product_part_numbers_product_number_key").on(t.productId, t.numberNormalized).where(sql`${t.status} = 'active'`),
    index("product_part_numbers_number_idx").on(t.numberNormalized),
    foreignKey({ name: "product_part_numbers_product_id_fkey", columns: [t.productId], foreignColumns: [products._id] }),
  ],
);
