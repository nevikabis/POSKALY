import { sql } from "drizzle-orm";
import { boolean, check, foreignKey, index, numeric, smallint, text, uniqueIndex, varchar } from "drizzle-orm/pg-core";
import { idPk, idRef, timestamps, table } from "../columns";
import {
  DOSAGE_FORMS,
  MEDICINE_GENERIC_STATUSES,
  STORAGE_CONDITIONS,
  STRENGTH_UNITS,
  type DosageForm,
  type MedicineGenericStatus,
  type StorageCondition,
  type StrengthUnit,
} from "../vocab/products/medicines";
import { products } from "./catalog";

/**
 * BT T1 Pharmacy (D-757; docs/business-types/01-pharmacy.md): the medicine master.
 *
 * - `medicine_generics`: the shop's generic index, each active ingredient once ("Paracetamol", "Amoxicillin"), matched by
 *   its name's key (trimmed, single spaces, any case). Archived, never deleted: a product keeps the one it names.
 * - `medicine_profiles`: what a product is as a medicine, one per product: its dosage form. Its ingredients are
 *   `medicine_ingredients` rows in order, each a generic and its strength ("500 mg"); a combination medicine has several.
 *   A save replaces a profile's ingredients (as a product's pack units are replaced, CG-37); the profile row stays.
 *
 * - BT T2 (D-758): the profile's three marks (prescription only, controlled, high risk) and `medicine_lasa_links`, two
 *   products that look or sound alike, stored once (the smaller id first) and read from either side.
 * - BT T3 (D-759): where the medicine is kept (`storage`): the cold chain is marked at receiving and listed per branch.
 *
 * A type-only feature (`pharmacy.medicines`, F1, D-751): a pharmacy's shop reads and writes it, no other.
 */

const oneOf = (column: unknown, values: readonly string[]) => sql`${column} in (${sql.raw(values.map((value) => `'${value}'`).join(", "))})`;

export const medicineGenerics = table(
  "medicine_generics",
  {
    _id: idPk(),
    name: varchar({ length: 120 }).notNull(),
    /** `genericNameKey(name)`: what makes two names one generic. */
    nameKey: varchar({ length: 120 }).notNull(),
    status: text().$type<MedicineGenericStatus>().notNull().default("active"),
    ...timestamps(),
  },
  (t) => [
    check("medicine_generics_status_check", oneOf(t.status, MEDICINE_GENERIC_STATUSES)),
    check("medicine_generics_name_check", sql`length(btrim(${t.name})) > 0`),
    uniqueIndex("medicine_generics_name_key").on(t.nameKey),
  ],
);

export const medicineProfiles = table(
  "medicine_profiles",
  {
    _id: idPk(),
    productId: idRef().notNull(),
    /** Null: not said yet. */
    dosageForm: text().$type<DosageForm>(),
    /** BT T2 (D-758): sold against a prescription (Rx). */
    prescriptionRequired: boolean().notNull().default(false),
    /** BT T2 (D-758): a controlled drug (narcotic, psychotropic), kept and sold under the law's register. */
    controlled: boolean().notNull().default(false),
    /** BT T2 (D-758): a high-alert medicine (insulin, anticoagulants, potassium chloride…): checked twice before it is handed over. */
    highRisk: boolean().notNull().default(false),
    /** BT T3 (D-759): where it is kept (room, refrigerated 2–8 °C, frozen); null: not said. Cold is the fridge list's. */
    storage: text().$type<StorageCondition>(),
    ...timestamps(),
  },
  (t) => [
    check("medicine_profiles_dosage_form_check", sql`${t.dosageForm} is null or ${oneOf(t.dosageForm, DOSAGE_FORMS)}`),
    check("medicine_profiles_storage_check", sql`${t.storage} is null or ${oneOf(t.storage, STORAGE_CONDITIONS)}`),
    // BT T3 (D-759): the branch fridge list reads the cold ones.
    index("medicine_profiles_storage_idx").on(t.storage),
    uniqueIndex("medicine_profiles_product_key").on(t.productId),
    foreignKey({ name: "medicine_profiles_product_id_fkey", columns: [t.productId], foreignColumns: [products._id] }),
  ],
);

export const medicineIngredients = table(
  "medicine_ingredients",
  {
    _id: idPk(),
    productId: idRef().notNull(),
    genericId: idRef().notNull(),
    position: smallint().notNull(),
    /** The amount ("500" of "500 mg"); null with its unit when the strength is not printed. */
    strength: numeric({ precision: 20, scale: 6, mode: "number" }),
    strengthUnit: text().$type<StrengthUnit>(),
    ...timestamps(),
  },
  (t) => [
    check("medicine_ingredients_unit_check", sql`${t.strengthUnit} is null or ${oneOf(t.strengthUnit, STRENGTH_UNITS)}`),
    check("medicine_ingredients_strength_check", sql`(${t.strength} is null) = (${t.strengthUnit} is null) and coalesce(${t.strength}, 1) > 0`),
    check("medicine_ingredients_position_check", sql`${t.position} >= 0`),
    uniqueIndex("medicine_ingredients_generic_key").on(t.productId, t.genericId),
    // The generic index's counts and the search by generic.
    index("medicine_ingredients_generic_idx").on(t.genericId),
    foreignKey({
      name: "medicine_ingredients_product_id_fkey",
      columns: [t.productId],
      foreignColumns: [medicineProfiles.productId],
    }),
    foreignKey({ name: "medicine_ingredients_generic_id_fkey", columns: [t.genericId], foreignColumns: [medicineGenerics._id] }),
  ],
);

/**
 * BT T2 (D-758): two products that look or sound alike (LASA: "Losectil" and "Lasix"), one row per pair with the smaller
 * id first, so a pair is stored once and read from either product. A product's look-alikes are replaced whole from its
 * Medicine card (every pair it is in). Either side may be any stock product of the shop, a medicine or not yet.
 */
export const medicineLasaLinks = table(
  "medicine_lasa_links",
  {
    _id: idPk(),
    productId: idRef().notNull(),
    otherProductId: idRef().notNull(),
    ...timestamps(),
  },
  (t) => [
    check("medicine_lasa_links_order_check", sql`${t.productId} < ${t.otherProductId}`),
    uniqueIndex("medicine_lasa_links_pair_key").on(t.productId, t.otherProductId),
    index("medicine_lasa_links_other_idx").on(t.otherProductId),
    foreignKey({ name: "medicine_lasa_links_product_id_fkey", columns: [t.productId], foreignColumns: [products._id] }),
    foreignKey({ name: "medicine_lasa_links_other_product_id_fkey", columns: [t.otherProductId], foreignColumns: [products._id] }),
  ],
);
