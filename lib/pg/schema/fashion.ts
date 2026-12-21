import { sql } from "drizzle-orm";
import { check, foreignKey, index, jsonb, smallint, text, uniqueIndex, varchar } from "drizzle-orm/pg-core";
import { idPk, idRef, timestamps, table } from "../columns";
import { categories, products } from "./catalog";

/**
 * BT T2 Fashion (D-766; docs/business-types/02-fashion.md): the customer's size chart.
 *
 * - `size_charts`: a chart of body (or garment) measurements, in cm or inches: its measurements ("Chest", "Waist",
 *   "Length") and a row per size, each measurement's value as written ("96", "96–100"; blank: not given). Archived, never
 *   deleted.
 * - `size_chart_links`: what a chart is for: a category (every style filed there) or one product (its own, over its
 *   category's). One chart per category and per product at most.
 *
 * A type-only feature (`fashion.sizing`, F1, D-751): a fashion shop reads and writes it, no other.
 */

export const SIZE_CHART_UNITS = ["cm", "in"] as const;
export type SizeChartUnit = (typeof SIZE_CHART_UNITS)[number];
export const SIZE_CHART_STATUSES = ["active", "archived"] as const;
export type SizeChartStatus = (typeof SIZE_CHART_STATUSES)[number];

/** A chart's row: a size and its measurements' values in the chart's order (null: not given). */
export type SizeChartRowJson = { size: string; values: Array<string | null> };

const oneOf = (column: unknown, values: readonly string[]) => sql`${column} in (${sql.raw(values.map((value) => `'${value}'`).join(", "))})`;

export const sizeCharts = table(
  "size_charts",
  {
    _id: idPk(),
    name: varchar({ length: 120 }).notNull(),
    unit: text().$type<SizeChartUnit>().notNull().default("cm"),
    measurements: jsonb().$type<string[]>().notNull().default([]),
    rows: jsonb().$type<SizeChartRowJson[]>().notNull().default([]),
    /** Shown under the chart ("Measure over the shirt, buttoned"). */
    note: varchar({ length: 500 }),
    status: text().$type<SizeChartStatus>().notNull().default("active"),
    ...timestamps(),
  },
  (t) => [
    check("size_charts_unit_check", oneOf(t.unit, SIZE_CHART_UNITS)),
    check("size_charts_status_check", oneOf(t.status, SIZE_CHART_STATUSES)),
    check("size_charts_name_check", sql`length(btrim(${t.name})) > 0`),
    check("size_charts_shape_check", sql`jsonb_typeof(${t.measurements}) = 'array' and jsonb_typeof(${t.rows}) = 'array'`),
  ],
);

export const sizeChartLinks = table(
  "size_chart_links",
  {
    _id: idPk(),
    chartId: idRef().notNull(),
    /** One of the two. */
    productId: idRef(),
    categoryId: idRef(),
    ...timestamps(),
  },
  (t) => [
    check("size_chart_links_target_check", sql`(${t.productId} is null) <> (${t.categoryId} is null)`),
    uniqueIndex("size_chart_links_product_key").on(t.productId).where(sql`${t.productId} is not null`),
    uniqueIndex("size_chart_links_category_key").on(t.categoryId).where(sql`${t.categoryId} is not null`),
    index("size_chart_links_chart_idx").on(t.chartId),
    foreignKey({ name: "size_chart_links_chart_id_fkey", columns: [t.chartId], foreignColumns: [sizeCharts._id] }),
    foreignKey({ name: "size_chart_links_product_id_fkey", columns: [t.productId], foreignColumns: [products._id] }),
    foreignKey({ name: "size_chart_links_category_id_fkey", columns: [t.categoryId], foreignColumns: [categories._id] }),
  ],
);

// ── BT T3 Fashion (D-767): a style's attributes ─────────────────────────────

export const STYLE_FITS = ["slim", "regular", "relaxed", "oversized"] as const;
export const STYLE_NECKLINES = ["round", "v_neck", "collar", "mandarin", "hooded", "boat", "square", "other"] as const;
export const STYLE_SLEEVES = ["sleeveless", "short", "three_quarter", "long"] as const;
export const STYLE_GENDERS = ["men", "women", "unisex", "boys", "girls", "kids"] as const;
export type StyleFit = (typeof STYLE_FITS)[number];
export type StyleNeckline = (typeof STYLE_NECKLINES)[number];
export type StyleSleeve = (typeof STYLE_SLEEVES)[number];
export type StyleGender = (typeof STYLE_GENDERS)[number];

/**
 * What a style is beyond its sizes and colours, one row per product, without a variant (SKU) for any of it: its fabric
 * (as written, "Cotton", "Linen blend"), fit, neckline, sleeve, who it is for and the ages (in years) it fits. Each is
 * null when not said.
 */
export const styleAttributes = table(
  "style_attributes",
  {
    _id: idPk(),
    productId: idRef().notNull(),
    fabric: varchar({ length: 80 }),
    fit: text().$type<StyleFit>(),
    neckline: text().$type<StyleNeckline>(),
    sleeve: text().$type<StyleSleeve>(),
    gender: text().$type<StyleGender>(),
    ageFrom: smallint(),
    ageTo: smallint(),
    ...timestamps(),
  },
  (t) => [
    check("style_attributes_fit_check", sql`${t.fit} is null or ${oneOf(t.fit, STYLE_FITS)}`),
    check("style_attributes_neckline_check", sql`${t.neckline} is null or ${oneOf(t.neckline, STYLE_NECKLINES)}`),
    check("style_attributes_sleeve_check", sql`${t.sleeve} is null or ${oneOf(t.sleeve, STYLE_SLEEVES)}`),
    check("style_attributes_gender_check", sql`${t.gender} is null or ${oneOf(t.gender, STYLE_GENDERS)}`),
    check(
      "style_attributes_age_check",
      sql`(${t.ageFrom} is null or ${t.ageFrom} between 0 and 99) and (${t.ageTo} is null or ${t.ageTo} between 0 and 99) and (${t.ageFrom} is null or ${t.ageTo} is null or ${t.ageFrom} <= ${t.ageTo})`,
    ),
    uniqueIndex("style_attributes_product_key").on(t.productId),
    foreignKey({ name: "style_attributes_product_id_fkey", columns: [t.productId], foreignColumns: [products._id] }),
  ],
);
