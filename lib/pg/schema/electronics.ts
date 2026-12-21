import { sql } from "drizzle-orm";
import { check, date, foreignKey, index, integer, smallint, text, uniqueIndex, varchar } from "drizzle-orm/pg-core";
import { table, at, idPk, idRef, qty, timestamps } from "../columns";
import { products } from "./catalog";
import { sales } from "./sales";

/**
 * BT T1 Electronics (D-769; docs/business-types/03-electronics.md, 13-electronics-installments.md).
 *
 * - `device_profiles`: what a stock item is as a device (a mobile, a laptop, a TV, …) and how many IMEIs one unit carries
 *   (0: none; 1; 2: a dual-SIM phone). With one or two, every unit received is checked as an IMEI (15 digits, the Luhn
 *   check digit) and a dual-SIM one needs both. One per product. A type-only feature (`electronics.devices`, F1, D-751):
 *   an electronics shop (either type) reads and writes it, no other.
 * - `warranty_cards`: the customer's warranty card for a unit sold (a serial line: one per unit; else one per line):
 *   the product, the serial, the purchase day and the last covered day, numbered (`WCD-…`) once in its own transaction,
 *   reprinted as often as asked (each print counted). A shared feature (Settings → POS "Warranty cards"). Never deleted:
 *   a unit returned since shows its card as returned (worked out when read).
 */

export const DEVICE_SUBTYPES = ["mobile", "tablet", "laptop", "desktop", "tv", "audio", "camera", "wearable", "appliance", "accessory", "other"] as const;
export type DeviceSubtype = (typeof DEVICE_SUBTYPES)[number];
/** BT T3 Electronics (D-771): the day a unit's warranty runs from: the sale's, or the unit's first activation's. */
export const WARRANTY_BASES = ["sale", "activation"] as const;
export type WarrantyBasis = (typeof WARRANTY_BASES)[number];
export const WARRANTY_CARD_STATUSES = ["active", "void"] as const;
export type WarrantyCardStatus = (typeof WARRANTY_CARD_STATUSES)[number];

const oneOf = (column: unknown, values: readonly string[]) => sql`${column} in (${sql.raw(values.map((value) => `'${value}'`).join(", "))})`;

export const deviceProfiles = table(
  "device_profiles",
  {
    _id: idPk(),
    productId: idRef().notNull(),
    subtype: text().$type<DeviceSubtype>().notNull(),
    /** IMEIs per unit: 0 (none), 1, or 2 (dual SIM). */
    imeiSlots: smallint().notNull().default(0),
    /** BT T3 Electronics (D-771): `activation`: a unit's warranty runs from its first activation (when known), else the sale. */
    warrantyBasis: text().$type<WarrantyBasis>().notNull().default("sale"),
    ...timestamps(),
  },
  (t) => [
    check("device_profiles_subtype_check", oneOf(t.subtype, DEVICE_SUBTYPES)),
    check("device_profiles_imei_slots_check", sql`${t.imeiSlots} between 0 and 2`),
    check("device_profiles_warranty_basis_check", oneOf(t.warrantyBasis, WARRANTY_BASES)),
    uniqueIndex("device_profiles_product_id_key").on(t.productId),
    foreignKey({ name: "device_profiles_product_id_fkey", columns: [t.productId], foreignColumns: [products._id] }),
  ],
);

export const warrantyCards = table(
  "warranty_cards",
  {
    _id: idPk(),
    number: varchar({ length: 40 }).notNull(),
    saleId: idRef().notNull(),
    saleLineId: idRef().notNull(),
    /** The serial row's id for a serial line's unit; '' for a line's one card. */
    unitKey: varchar({ length: 24 }).notNull().default(""),
    serialId: idRef(),
    serial: varchar({ length: 80 }),
    serial2: varchar({ length: 80 }),
    productId: idRef().notNull(),
    variantId: idRef(),
    itemName: varchar({ length: 400 }).notNull(),
    qty: qty().notNull(),
    locationId: idRef().notNull(),
    customerId: idRef(),
    customerName: varchar({ length: 200 }),
    purchaseDay: date({ mode: "string" }).notNull(),
    warrantyMonths: integer().notNull(),
    /** BT T3 Electronics (D-771): the unit's activation day the warranty runs from (its profile's basis `activation`); null: the purchase day. */
    warrantyFrom: date({ mode: "string" }),
    expiresOn: date({ mode: "string" }).notNull(),
    status: text().$type<WarrantyCardStatus>().notNull().default("active"),
    printCount: integer().notNull().default(0),
    lastPrintedAt: at(),
    issuedBy: idRef(),
    ...timestamps(),
  },
  (t) => [
    check("warranty_cards_status_check", oneOf(t.status, WARRANTY_CARD_STATUSES)),
    check("warranty_cards_months_check", sql`${t.warrantyMonths} between 1 and 600`),
    check("warranty_cards_days_check", sql`${t.expiresOn} >= ${t.purchaseDay}`),
    check("warranty_cards_print_count_check", sql`${t.printCount} >= 0`),
    check("warranty_cards_unit_check", sql`(${t.unitKey} = '' and ${t.serialId} is null) or (${t.unitKey} <> '' and ${t.serialId} = ${t.unitKey})`),
    uniqueIndex("warranty_cards_number_key").on(t.number),
    uniqueIndex("warranty_cards_unit_key").on(t.saleLineId, t.unitKey),
    index("warranty_cards_sale_idx").on(t.saleId),
    index("warranty_cards_serial_idx").on(t.serial).where(sql`${t.serial} is not null`),
    foreignKey({ name: "warranty_cards_sale_id_fkey", columns: [t.saleId], foreignColumns: [sales._id] }),
    foreignKey({ name: "warranty_cards_product_id_fkey", columns: [t.productId], foreignColumns: [products._id] }),
  ],
);
