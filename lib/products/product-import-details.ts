import "server-only";

import { inArray } from "drizzle-orm";
import { db } from "@/lib/pg/client";
import { medicineGenerics, medicineProfiles, products, productSpecs } from "@/lib/pg/schema";
import { tenantHasFeature } from "@/lib/port-shims/features";
import { readProductSpec, saveProductSpec } from "@/lib/specifications/product-specs";
import { activeSpecFields, specificationsOn, type SpecFieldView } from "@/lib/specifications/spec-fields";
import { specValuesProblems } from "@/lib/specifications/spec-rules";
import { AUTO_PARTS_SPEC_KEYS } from "@/lib/products/product-profile-facts";
import { DOSAGE_FORMS, STORAGE_CONDITIONS, STRENGTH_UNITS, type StrengthUnit } from "@/lib/pg/vocab/products/medicines";
import type { AuditContext } from "@/lib/audit";
import { medicinesOn } from "@/lib/pharmacy/medicine-access";
import { medicineSummaries, readMedicineProfile, saveMedicineProfile, type SaveMedicineInput } from "@/lib/pharmacy/medicine-profiles";

/**
 * Ported from posmic (POS-101, D-837), the pharmacy's part: the product file's medicine columns (./import-export.ts),
 * `generic` ("Amoxicillin 500 mg + Clavulanic acid 125 mg", as the lists print it), `dosageForm`, `prescription` and
 * `medicineStorage`, a pharmacy's only. The file's own rules hold: a blank cell keeps what the product has, a value that does
 * not parse fails its row, and the write is the medicine's own service.
 */
export const MEDICINE_COLUMNS = ["generic", "dosageForm", "prescription", "medicineStorage"] as const;

type Cells = Readonly<Record<string, string>>;

/** A header as one of these columns ("Dosage form", "RAM GB"); null: not one. */
export function detailColumnOf(header: string, columns: readonly string[] = MEDICINE_COLUMNS): string | null {
  const squash = (text: string) => text.trim().toLowerCase().replace(/[^a-z0-9]/g, "");
  const key = squash(header);
  return columns.find((column) => squash(column) === key) ?? null;
}

/**
 * Ported from posmic (POS-101, D-835), the electronics shop's part: `serials` (true keeps each unit's serial or IMEI),
 * `warrantyMonths`, and one column per active specification field by its key (`ram_gb`, `storage_gb`, `network`, …) while
 * Settings → Inventory "Specifications" is on. An electronics shop's only (`electronics.devices`).
 */
export const DEVICE_COLUMNS = ["serials", "warrantyMonths"] as const;

/**
 * Ported from posmic (D-835, the auto parts profile's `importColumns`): an auto parts shop's `warrantyMonths` (a battery's or a
 * tyre's warranty card) and one column per active field of the auto parts template (`viscosity`, `api_class`, `tyre_size`,
 * `part_condition`, …) while Specifications is on. An auto parts shop's only (`autoparts.vehicles`).
 */
export const PART_COLUMNS = ["warrantyMonths"] as const;

async function devicesOn(): Promise<boolean> {
  return tenantHasFeature("electronics.devices");
}

async function partsOn(): Promise<boolean> {
  return tenantHasFeature("autoparts.vehicles");
}

/** The product's own columns the shop's type adds: an electronics shop's serials and warranty, an auto parts shop's warranty. */
async function ownColumns(): Promise<readonly string[]> {
  const [devices, parts] = await Promise.all([devicesOn(), partsOn()]);
  return devices ? DEVICE_COLUMNS : parts ? PART_COLUMNS : [];
}

/** The specification fields the file has a column for: every active one in an electronics shop, the auto parts template's in an auto parts shop. */
async function deviceSpecFields(): Promise<SpecFieldView[]> {
  const [devices, parts] = await Promise.all([devicesOn(), partsOn()]);
  if (!(devices || parts) || !(await specificationsOn())) return [];
  const fields = await activeSpecFields();
  return devices ? fields : fields.filter((field) => AUTO_PARTS_SPEC_KEYS.has(field.key));
}

/** The type-only columns the shop's file takes: a pharmacy's medicine, an electronics or auto parts shop's own and specification. */
export async function importDetailColumns(): Promise<string[]> {
  const [medicines, own, fields] = await Promise.all([medicinesOn(), ownColumns(), deviceSpecFields()]);
  return [...(medicines ? MEDICINE_COLUMNS : []), ...own, ...fields.map((field) => field.key)];
}

export interface RowDevice {
  /** What goes into the product's own save. */
  product: { trackSerials?: boolean; warrantyMonths?: number | null };
  /** The specification values the row filled, saved after the product (blank cells keep theirs). */
  spec: Record<string, unknown> | null;
}

/** One import run's device (or part) reader: the specification fields are read once. */
export function createDeviceReader() {
  let fields: Promise<SpecFieldView[]> | null = null;
  let own: Promise<readonly string[]> | null = null;
  return async function deviceOf(cells: Cells): Promise<RowDevice | null> {
    const columns = await (own ??= ownColumns());
    if (columns.length === 0) return null;
    const product: RowDevice["product"] = {};
    const serials = columns.includes("serials") ? cells.serials?.trim() : undefined;
    if (serials) product.trackSerials = flag(serials, "serials");
    const warranty = cells.warrantyMonths?.trim();
    if (warranty) {
      if (/^(none|0)$/i.test(warranty)) product.warrantyMonths = null;
      else if (/^\d+$/.test(warranty) && Number(warranty) >= 1 && Number(warranty) <= 600) product.warrantyMonths = Number(warranty);
      else throw new Error(`warrantyMonths must be a whole number of months, 1 to 600, or 0 for none (got "${warranty}").`);
    }
    const read: Record<string, unknown> = {};
    const specFields = await (fields ??= deviceSpecFields());
    for (const field of specFields) {
      const value = cells[field.key]?.trim();
      if (!value) continue;
      read[field.key] = field.kind === "number" ? Number(value.replace(/\s*(gb|tb|mah|hz|mp|in|ah|a)$/i, "")) : field.kind === "yes_no" ? flag(value, field.key) : value;
    }
    // A bad cell fails its row before anything is written (not after the product was saved).
    const { values: spec, errors } = specValuesProblems(specFields, read);
    const bad = Object.entries(errors);
    if (bad.length > 0) throw new Error(bad.map(([key, messages]) => `${key}: ${messages.join("; ")} (got "${cells[key]?.trim() ?? ""}")`).join(" · "));
    const hasSpec = Object.keys(spec).length > 0;
    return Object.keys(product).length > 0 || hasSpec ? { product, spec: hasSpec ? spec : null } : null;
  };
}

/** A product's specification from its row: the row's values over the ones it holds. */
export async function saveRowSpec(productId: string, spec: Record<string, unknown>): Promise<void> {
  const before = await readProductSpec(productId);
  await saveProductSpec(productId, { values: { ...before.values, ...spec } });
}

const unitKey = (text: string) => text.toLowerCase().replace(/\s+/g, "");
const UNIT_BY_KEY = new Map<string, StrengthUnit>(STRENGTH_UNITS.map((unit) => [unitKey(unit), unit]));

/** A generic's name as the index compares it here. */
export const genericKey = (name: string) => name.normalize("NFKC").trim().replace(/\s+/g, " ").toLowerCase();

/**
 * "Amoxicillin 500 mg + Clavulanic acid 125 mg" as ingredients. Each part is a name with one strength in a known unit, or a name
 * alone. A name that holds a number (in any script) or a plus is taken only when the shop's index (`known`) has it ("Vitamin B
 * 12"): otherwise a strength written another way ("1,000 mg", "100U") would become part of a name. Pure.
 */
export function ingredientsOfText(text: string, known: ReadonlySet<string>): NonNullable<SaveMedicineInput["ingredients"]> {
  return text
    .split(/\s\+\s/)
    .map((part) => part.trim())
    .filter(Boolean)
    .map((part) => {
      if (known.has(genericKey(part))) return { genericName: part };
      const match = /^(.*\S)\s+(\d+(?:\.\d+)?)\s*(%|[a-zµμ]+(?:\s*\/\s*(?:5\s*)?ml)?)$/i.exec(part.replace(/\s*\/\s*/g, "/"));
      const strengthUnit = match ? UNIT_BY_KEY.get(unitKey(match[3]!).replace(/^[µμ]g/, "mcg")) : undefined;
      const name = match && strengthUnit ? match[1]! : part;
      if (/[\p{N}+＋]/u.test(name) && !known.has(genericKey(name))) {
        throw new Error(
          `generic: "${part}" was not understood. Write each generic with one strength, such as Amoxicillin 500 mg + Clavulanic acid 125 mg (units: ${STRENGTH_UNITS.join(", ")}; no commas or spaces inside a number). A name that holds a number, such as Vitamin B 12, must be in Generics first.`,
        );
      }
      return match && strengthUnit ? { genericName: name, strength: Number(match[2]), strengthUnit } : { genericName: name };
    });
}

function choice<T extends string>(cells: Cells, column: string, choices: readonly T[]): T | undefined {
  const value = cells[column]?.trim();
  if (!value) return undefined;
  const found = choices.find((each) => each === value.toLowerCase().replace(/[\s-]+/g, "_"));
  if (!found) throw new Error(`${column} must be one of ${choices.join(", ")} (got "${value}").`);
  return found;
}

function flag(value: string, column: string): boolean {
  if (/^(true|1|yes|y|on)$/i.test(value)) return true;
  if (/^(false|0|no|n|off)$/i.test(value)) return false;
  throw new Error(`${column} must be true or false (got "${value}").`);
}

/** One import run's reader: the shop's generics are read once. */
export function createDetailsReader() {
  let generics: Promise<Set<string>> | null = null;
  const knownGenerics = () => (generics ??= db.select({ name: medicineGenerics.name }).from(medicineGenerics).then((rows) => new Set(rows.map((row) => genericKey(row.name)))));

  /** The row's medicine: only the cells it filled, and of a product that is there (`existingId`) a generic only when it differs. */
  return async function detailsOf(cells: Cells, existingId: string | null): Promise<SaveMedicineInput | null> {
    const filled = cells.generic?.trim();
    const generic = filled && existingId && (await readMedicineProfile(existingId)).label === filled ? undefined : filled;
    const dosageForm = choice(cells, "dosageForm", DOSAGE_FORMS);
    const storage = choice(cells, "medicineStorage", STORAGE_CONDITIONS);
    const rx = cells.prescription?.trim();
    if (!generic && !dosageForm && !storage && !rx) return null;
    return {
      ...(generic ? { ingredients: ingredientsOfText(generic, await knownGenerics()) } : {}),
      ...(dosageForm ? { dosageForm } : {}),
      ...(storage ? { storage } : {}),
      ...(rx ? { prescriptionRequired: flag(rx, "prescription") } : {}),
    };
  };
}

/** A product's medicine from its row; what the row leaves blank stays (the save replaces form and ingredients whole). */
export async function saveRowMedicine(productId: string, medicine: SaveMedicineInput, audit: AuditContext): Promise<void> {
  const before = await readMedicineProfile(productId);
  await saveMedicineProfile(
    productId,
    {
      dosageForm: before.dosageForm,
      ingredients: before.ingredients.map(({ genericId, strength, strengthUnit }) => ({ genericId, strength, strengthUnit })),
      ...medicine,
    },
    { audit },
  );
}

/** The export's device (or part) and specification columns for these products, in an electronics or auto parts shop; none elsewhere. */
async function deviceCells(productIds: readonly string[]): Promise<{ columns: string[]; cellsOf: (productId: string) => Record<string, string> }> {
  const columns = productIds.length === 0 ? [] : await ownColumns();
  if (columns.length === 0) return { columns: [], cellsOf: () => ({}) };
  const serials = columns.includes("serials");
  const ids = [...productIds];
  const [fields, own, specs] = await Promise.all([
    deviceSpecFields(),
    db.select({ id: products._id, trackSerials: products.trackSerials, warrantyMonths: products.warrantyMonths }).from(products).where(inArray(products._id, ids)),
    db.select({ productId: productSpecs.productId, values: productSpecs.values }).from(productSpecs).where(inArray(productSpecs.productId, ids)),
  ]);
  const ownOf = new Map(own.map((row) => [row.id, row]));
  const specOf = new Map(specs.map((row) => [row.productId, row.values]));
  return {
    columns: [...columns, ...fields.map((field) => field.key)],
    cellsOf: (productId) => {
      const product = ownOf.get(productId);
      const values = specOf.get(productId) ?? {};
      return {
        ...(serials ? { serials: product ? String(product.trackSerials === true) : "" } : {}),
        warrantyMonths: product?.warrantyMonths != null ? String(product.warrantyMonths) : "",
        ...Object.fromEntries(fields.map((field) => [field.key, values[field.key] === undefined ? "" : String(values[field.key])])),
      };
    },
  };
}

/** The export's type-only columns for these products: a pharmacy's medicine, an electronics or auto parts shop's own and specification. */
export async function detailCells(productIds: readonly string[]): Promise<{ columns: string[]; cellsOf: (productId: string) => Record<string, string> }> {
  const [medicine, device] = await Promise.all([medicineCells(productIds), deviceCells(productIds)]);
  return { columns: [...medicine.columns, ...device.columns], cellsOf: (productId) => ({ ...medicine.cellsOf(productId), ...device.cellsOf(productId) }) };
}

/** The export's medicine columns for these products, in a pharmacy; none elsewhere. */
async function medicineCells(productIds: readonly string[]): Promise<{ columns: string[]; cellsOf: (productId: string) => Record<string, string> }> {
  if (productIds.length === 0 || !(await medicinesOn())) return { columns: [], cellsOf: () => ({}) };
  const ids = [...productIds];
  const [summaries, storages] = await Promise.all([
    medicineSummaries(ids),
    db.select({ productId: medicineProfiles.productId, storage: medicineProfiles.storage }).from(medicineProfiles).where(inArray(medicineProfiles.productId, ids)),
  ]);
  const storageOf = new Map(storages.map((row) => [row.productId, row.storage]));
  return {
    columns: [...MEDICINE_COLUMNS],
    cellsOf: (productId) => {
      const summary = summaries.get(productId);
      return {
        generic: summary?.label ?? "",
        dosageForm: summary?.dosageForm ?? "",
        prescription: summary ? String(summary.prescriptionRequired === true) : "",
        medicineStorage: storageOf.get(productId) ?? "",
      };
    },
  };
}
