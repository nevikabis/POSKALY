import { sql } from "drizzle-orm";
import { boolean, check, date, foreignKey, index, integer, jsonb, text, uniqueIndex, varchar } from "drizzle-orm/pg-core";
import { table, idPk, idRef, timestamps } from "../columns";
import { brands, products } from "./catalog";

/**
 * BT T2 Electronics (D-770; docs/business-types/03-electronics.md, 13-electronics-installments.md,
 * 00-shared-foundations.md "Model ও release date", "Searchable product specification", F2 and F4). Two shared features any
 * shop may switch on, both electronics types starting with them on:
 *
 * Settings → Inventory "Models" (`inventory.deviceModels`):
 * - `device_models`: a model apart from its SKUs ("Galaxy A15", code "SM-A155F", of a brand, out on a day), active or
 *   archived. One name per brand.
 * - `model_products`: the products (SKUs) of a model; a product is of one model at most.
 * - `model_accessories`: the products that fit a model (a case, a charger, a screen guard); one accessory fits many models.
 *
 * Settings → Inventory "Specifications" (`inventory.specifications`):
 * - `spec_fields`: the shop's specification fields (RAM in GB, storage, display, battery, camera, OS, network…): a number
 *   with its unit, a word, one of a list or yes/no; a field's key never changes; a template's fields (the electronics one)
 *   name it. Active or archived.
 * - `product_specs`: a product's values, one row per product, `{ fieldKey: value }`: a number, a word, a list's entry or
 *   true/false; saved whole. The finder filters on them, the comparison sets them side by side.
 */

export const DEVICE_MODEL_STATUSES = ["active", "archived"] as const;
export type DeviceModelStatus = (typeof DEVICE_MODEL_STATUSES)[number];

const oneOf = (column: unknown, values: readonly string[]) => sql`${column} in (${sql.raw(values.map((value) => `'${value}'`).join(", "))})`;

export const deviceModels = table(
  "device_models",
  {
    _id: idPk(),
    brandId: idRef(),
    name: varchar({ length: 120 }).notNull(),
    /** The maker's model code ("SM-A155F"), as printed. */
    code: varchar({ length: 60 }),
    /** The day it came out (the market's); null: not said. */
    releasedOn: date({ mode: "string" }),
    note: varchar({ length: 500 }),
    status: text().$type<DeviceModelStatus>().notNull().default("active"),
    ...timestamps(),
  },
  (t) => [
    check("device_models_status_check", oneOf(t.status, DEVICE_MODEL_STATUSES)),
    check("device_models_name_check", sql`length(btrim(${t.name})) > 0`),
    uniqueIndex("device_models_brand_name_key").on(sql`coalesce(${t.brandId}, '')`, sql`lower(${t.name})`),
    index("device_models_released_idx").on(t.releasedOn),
    foreignKey({ name: "device_models_brand_id_fkey", columns: [t.brandId], foreignColumns: [brands._id] }),
  ],
);

export const modelProducts = table(
  "model_products",
  {
    _id: idPk(),
    modelId: idRef().notNull(),
    productId: idRef().notNull(),
    ...timestamps(),
  },
  (t) => [
    uniqueIndex("model_products_product_key").on(t.productId),
    index("model_products_model_idx").on(t.modelId),
    foreignKey({ name: "model_products_model_id_fkey", columns: [t.modelId], foreignColumns: [deviceModels._id] }),
    foreignKey({ name: "model_products_product_id_fkey", columns: [t.productId], foreignColumns: [products._id] }),
  ],
);

export const modelAccessories = table(
  "model_accessories",
  {
    _id: idPk(),
    modelId: idRef().notNull(),
    productId: idRef().notNull(),
    ...timestamps(),
  },
  (t) => [
    uniqueIndex("model_accessories_pair_key").on(t.modelId, t.productId),
    index("model_accessories_product_idx").on(t.productId),
    foreignKey({ name: "model_accessories_model_id_fkey", columns: [t.modelId], foreignColumns: [deviceModels._id] }),
    foreignKey({ name: "model_accessories_product_id_fkey", columns: [t.productId], foreignColumns: [products._id] }),
  ],
);

