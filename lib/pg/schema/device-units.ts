import { sql } from "drizzle-orm";
import { boolean, check, date, foreignKey, index, smallint, text, unique, uniqueIndex, varchar } from "drizzle-orm/pg-core";
import { table, idPk, idRef, money, timestamps } from "../columns";
import { productVariants, products } from "./catalog";
import { stockSerials } from "./stock";

/**
 * BT T3 Electronics (D-771; docs/business-types/03-electronics.md, 13-electronics-installments.md,
 * 00-shared-foundations.md "Cross-sell suggestions", F4).
 *
 * A device unit's own facts, beside its serial row (`stock_serials`), in an electronics shop (the type-only feature
 * `electronics.devices`):
 * - `device_activations`: when the unit was first switched on and who says so (set up in the shop, the customer, the maker's
 *   portal, found at a warranty claim). One per unit; corrected in place, each change an `edited` serial event. A unit
 *   activated while still in stock is "activated before sale"; with its profile's warranty basis `activation` the warranty
 *   runs from that day.
 * - `unit_grades`: a used unit's grade (A, B, C) and the condition behind it (battery health, screen, body, box and charger,
 *   a note). One per unit; regraded in place, each change an `edited` serial event.
 * - `grade_prices`: a product's (or a variant's) price for a unit of each grade; the sale prices a line of graded units at it.
 *
 * Any shop (the shared feature, Settings → POS "Cross-sell"):
 * - `cross_sell_links`: the optional items the till suggests beside a product in the sale (a screen guard with a phone), in
 *   the owner's order.
 */

export const ACTIVATION_SOURCES = ["store", "customer", "manufacturer", "warranty_claim", "other"] as const;
export type ActivationSource = (typeof ACTIVATION_SOURCES)[number];
export const UNIT_GRADES = ["A", "B", "C"] as const;
export type UnitGrade = (typeof UNIT_GRADES)[number];
export const SCREEN_CONDITIONS = ["perfect", "light_marks", "scratched", "cracked"] as const;
export type ScreenCondition = (typeof SCREEN_CONDITIONS)[number];
export const BODY_CONDITIONS = ["perfect", "light_marks", "scratched", "dented"] as const;
export type BodyCondition = (typeof BODY_CONDITIONS)[number];

const oneOf = (column: unknown, values: readonly string[]) => sql`${column} in (${sql.raw(values.map((value) => `'${value}'`).join(", "))})`;

export const deviceActivations = table(
  "device_activations",
  {
    _id: idPk(),
    serialId: idRef().notNull(),
    activatedOn: date({ mode: "string" }).notNull(),
    source: text().$type<ActivationSource>().notNull(),
    note: varchar({ length: 300 }),
    recordedBy: idRef(),
    ...timestamps(),
  },
  (t) => [
    check("device_activations_source_check", oneOf(t.source, ACTIVATION_SOURCES)),
    uniqueIndex("device_activations_serial_id_key").on(t.serialId),
    foreignKey({ name: "device_activations_serial_id_fkey", columns: [t.serialId], foreignColumns: [stockSerials._id] }),
  ],
);

export const unitGrades = table(
  "unit_grades",
  {
    _id: idPk(),
    serialId: idRef().notNull(),
    grade: text().$type<UnitGrade>().notNull(),
    /** Battery health in percent, as the device reports it; null: not read. */
    batteryHealth: smallint(),
    screen: text().$type<ScreenCondition>(),
    body: text().$type<BodyCondition>(),
    boxIncluded: boolean().notNull().default(false),
    chargerIncluded: boolean().notNull().default(false),
    note: varchar({ length: 500 }),
    gradedBy: idRef(),
    ...timestamps(),
  },
  (t) => [
    check("unit_grades_grade_check", oneOf(t.grade, UNIT_GRADES)),
    check("unit_grades_battery_check", sql`${t.batteryHealth} is null or ${t.batteryHealth} between 0 and 100`),
    check("unit_grades_screen_check", sql`${t.screen} is null or ${oneOf(t.screen, SCREEN_CONDITIONS)}`),
    check("unit_grades_body_check", sql`${t.body} is null or ${oneOf(t.body, BODY_CONDITIONS)}`),
    uniqueIndex("unit_grades_serial_id_key").on(t.serialId),
    foreignKey({ name: "unit_grades_serial_id_fkey", columns: [t.serialId], foreignColumns: [stockSerials._id] }),
  ],
);

export const gradePrices = table(
  "grade_prices",
  {
    _id: idPk(),
    productId: idRef().notNull(),
    variantId: idRef(),
    grade: text().$type<UnitGrade>().notNull(),
    price: money().notNull(),
    ...timestamps(),
  },
  (t) => [
    check("grade_prices_grade_check", oneOf(t.grade, UNIT_GRADES)),
    check("grade_prices_price_check", sql`${t.price} >= 0`),
    unique("grade_prices_item_grade_key").on(t.productId, t.variantId, t.grade).nullsNotDistinct(),
    foreignKey({ name: "grade_prices_product_id_fkey", columns: [t.productId], foreignColumns: [products._id] }),
    foreignKey({ name: "grade_prices_variant_id_fkey", columns: [t.variantId], foreignColumns: [productVariants._id] }),
  ],
);

export const crossSellLinks = table(
  "cross_sell_links",
  {
    _id: idPk(),
    productId: idRef().notNull(),
    suggestedProductId: idRef().notNull(),
    sort: smallint().notNull().default(0),
    ...timestamps(),
  },
  (t) => [
    check("cross_sell_links_self_check", sql`${t.productId} <> ${t.suggestedProductId}`),
    uniqueIndex("cross_sell_links_pair_key").on(t.productId, t.suggestedProductId),
    index("cross_sell_links_suggested_idx").on(t.suggestedProductId),
    foreignKey({ name: "cross_sell_links_product_id_fkey", columns: [t.productId], foreignColumns: [products._id] }),
    foreignKey({ name: "cross_sell_links_suggested_product_id_fkey", columns: [t.suggestedProductId], foreignColumns: [products._id] }),
  ],
);
