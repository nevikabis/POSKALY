import { sql } from "drizzle-orm";
import { boolean, check, foreignKey, integer, jsonb, text, uniqueIndex, varchar } from "drizzle-orm/pg-core";
import { idPk, idRef, timestamps, table } from "../columns";
import { products } from "./catalog";

/** BT port wave 1 (posmic models-specs.ts): spec fields and product specs, the shared `spec` feature. Device models join in wave 4. */

export const SPEC_FIELD_KINDS = ["number", "text", "choice", "yes_no"] as const;
export type SpecFieldKind = (typeof SPEC_FIELD_KINDS)[number];
export const SPEC_FIELD_STATUSES = ["active", "archived"] as const;
export type SpecFieldStatus = (typeof SPEC_FIELD_STATUSES)[number];
export type SpecValueJson = number | string | boolean;

const oneOf = (column: unknown, values: readonly string[]) => sql`${column} in (${sql.raw(values.map((value) => `'${value}'`).join(", "))})`;
export const specFields = table(
  "spec_fields",
  {
    _id: idPk(),
    /** The value's name in `product_specs.values` ("ram_gb"); fixed once made. */
    key: varchar({ length: 40 }).notNull(),
    label: varchar({ length: 80 }).notNull(),
    kind: text().$type<SpecFieldKind>().notNull(),
    /** A number's unit ("GB", "mAh", "in"). */
    unit: varchar({ length: 16 }),
    /** A choice's entries, in order. */
    choices: jsonb().$type<string[]>().notNull().default([]),
    /** The template that made it ("electronics"); null: the shop's own. */
    template: varchar({ length: 40 }),
    sortOrder: integer().notNull().default(0),
    status: text().$type<SpecFieldStatus>().notNull().default("active"),
    /** BT A shared (D-774): found by (the finder's condition, the till's and the catalogue's search) and set side by side. */
    filterable: boolean().notNull().default(true),
    comparable: boolean().notNull().default(true),
    ...timestamps(),
  },
  (t) => [
    check("spec_fields_kind_check", oneOf(t.kind, SPEC_FIELD_KINDS)),
    check("spec_fields_status_check", oneOf(t.status, SPEC_FIELD_STATUSES)),
    check("spec_fields_key_check", sql`${t.key} ~ '^[a-z][a-z0-9_]{0,39}$'`),
    check("spec_fields_label_check", sql`length(btrim(${t.label})) > 0`),
    check("spec_fields_choices_check", sql`jsonb_typeof(${t.choices}) = 'array' and (${t.kind} = 'choice') = (jsonb_array_length(${t.choices}) > 0)`),
    uniqueIndex("spec_fields_key_key").on(t.key),
  ],
);

export const productSpecs = table(
  "product_specs",
  {
    _id: idPk(),
    productId: idRef().notNull(),
    values: jsonb().$type<Record<string, SpecValueJson>>().notNull().default({}),
    ...timestamps(),
  },
  (t) => [
    check("product_specs_values_check", sql`jsonb_typeof(${t.values}) = 'object'`),
    uniqueIndex("product_specs_product_key").on(t.productId),
    foreignKey({ name: "product_specs_product_id_fkey", columns: [t.productId], foreignColumns: [products._id] }),
  ],
);
