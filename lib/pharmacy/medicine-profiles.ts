import { and, asc, eq, exists, ilike, inArray, ne, or, sql, type SQL } from "drizzle-orm";
import { db } from "@/lib/pg/client";
import { locations, medicineGenerics, medicineIngredients, medicineLasaLinks, medicineProfiles, products, stockLevels } from "@/lib/pg/schema";
import { withTransaction, type Executor } from "@/lib/pg/transaction";
import {
  DOSAGE_FORMS,
  COLD_STORAGE,
  MAX_MEDICINE_INGREDIENTS,
  STORAGE_CONDITIONS,
  STRENGTH_UNITS,
  type ColdStorage,
  type DosageForm,
  type MedicineGenericStatus,
  type StorageCondition,
  type StrengthUnit,
} from "@/lib/pg/vocab/products/medicines";
import { NotFoundError, ValidationError } from "../api/errors";
import { audit, type AuditContext } from "../audit";
import { escapeLike } from "../catalog/db-helpers";
import { availableSql } from "@/lib/inventory/stock-ledger-reservations";
import { isValidId } from "../ids";
import { genericOfName } from "./generics";
import { medicineLabel } from "./medicine-label";

/**
 * BT T1 Pharmacy (D-757): what a product is as a medicine (the product page's Medicine card), read and written whole.
 *
 * - The dosage form (tablet, syrup, …) and the ingredients in order, each a generic of the index and its strength (an
 *   amount and its unit, or neither). A combination medicine has several; a generic is named once per medicine.
 * - An ingredient names its generic by id, or by name: a name the index lacks is added to it (the editor types one in).
 *   An archived generic stays on a medicine that has it and is refused on one that does not.
 * - Only a stock item is a medicine. A save with no form and no ingredients clears it (the profile row stays, empty).
 * - The tills hear of a save (the product's sync clock moves; its edit version does not, so an open product form saves as
 *   before), since they show and search the medicine line.
 * - BT T2 (D-758): three marks (prescription only, controlled, high risk) and the products it looks or sounds like (LASA,
 *   a pair read from either side), each kept as it is when a save leaves it out; the alternative brands, the products with
 *   exactly its generics, with every branch's stock.
 */

export interface MedicineActor {
  audit: AuditContext;
}

export interface MedicineIngredientView {
  genericId: string;
  name: string;
  genericStatus: MedicineGenericStatus;
  strength: number | null;
  strengthUnit: StrengthUnit | null;
}

/** BT T2 (D-758): the medicine's marks, each shown as a badge wherever it is sold. */
export interface MedicineMarks {
  prescriptionRequired: boolean;
  controlled: boolean;
  highRisk: boolean;
}

/** BT T2 (D-758): a product that looks or sounds like this one. */
export interface MedicineLookAlike {
  productId: string;
  name: string;
  sku: string | null;
  /** Its own medicine line, when it has one. */
  label: string;
}

export interface MedicineProfileView extends MedicineMarks {
  productId: string;
  productName: string;
  dosageForm: DosageForm | null;
  ingredients: MedicineIngredientView[];
  /** "Paracetamol 500 mg + Caffeine 65 mg"; empty for none. */
  label: string;
  /** BT T2 (D-758): by name. */
  lookAlikes: MedicineLookAlike[];
  /** BT T3 (D-759): where it is kept; null: not said. */
  storage: StorageCondition | null;
  /** Null: never saved. */
  updatedAt: string | null;
}

/** What a list row and a till's product carry of their medicine. */
export interface MedicineSummary {
  dosageForm: DosageForm | null;
  label: string;
  generics: string[];
  /** BT T2 (D-758): the marks, and the look-alikes' names (by name). Present only when set. */
  prescriptionRequired?: true;
  controlled?: true;
  highRisk?: true;
  lookAlikes?: string[];
  /** BT T3 (D-759): the cold chain only (a shelf item carries none). */
  storage?: ColdStorage;
}

/** BT T2 (D-758): a product's look-alikes at most. */
export const MAX_LOOK_ALIKES = 10;

export interface SaveMedicineInput {
  dosageForm?: string | null;
  ingredients?: Array<{ genericId?: string | null; genericName?: string | null; strength?: number | string | null; strengthUnit?: string | null }> | null;
  /** BT T2 (D-758): absent keeps the mark as it is. */
  prescriptionRequired?: boolean;
  controlled?: boolean;
  highRisk?: boolean;
  /** BT T2 (D-758): the products it looks or sounds like, replaced whole; absent keeps them. */
  lookAlikeIds?: string[] | null;
  /** BT T3 (D-759): absent keeps it; null clears it. */
  storage?: string | null;
}

function problem(field: string, message: string): never {
  throw new ValidationError({ [field]: [message] });
}

async function productOf(id: string, executor: Executor, lock = false) {
  if (!isValidId(id)) throw new NotFoundError("Product");
  const query = executor.select({ _id: products._id, name: products.name, kind: products.kind }).from(products).where(eq(products._id, id.toLowerCase())).limit(1);
  const [row] = lock ? await query.for("update") : await query;
  if (!row) throw new NotFoundError("Product");
  return row;
}

async function ingredientsOf(productIds: readonly string[], executor: Executor) {
  if (productIds.length === 0) return [];
  return executor
    .select({
      productId: medicineIngredients.productId,
      genericId: medicineIngredients.genericId,
      name: medicineGenerics.name,
      genericStatus: medicineGenerics.status,
      strength: medicineIngredients.strength,
      strengthUnit: medicineIngredients.strengthUnit,
    })
    .from(medicineIngredients)
    .innerJoin(medicineGenerics, eq(medicineGenerics._id, medicineIngredients.genericId))
    .where(inArray(medicineIngredients.productId, [...productIds]))
    .orderBy(asc(medicineIngredients.productId), asc(medicineIngredients.position));
}

/** BT T2 (D-758): each product's look-alikes' ids, from either side of a pair. */
async function lookAlikeIdsOf(productIds: readonly string[], executor: Executor): Promise<Map<string, string[]>> {
  const out = new Map<string, string[]>();
  if (productIds.length === 0) return out;
  const ids = [...productIds];
  const rows = await executor
    .select({ productId: medicineLasaLinks.productId, otherProductId: medicineLasaLinks.otherProductId })
    .from(medicineLasaLinks)
    .where(or(inArray(medicineLasaLinks.productId, ids), inArray(medicineLasaLinks.otherProductId, ids)));
  const wanted = new Set(ids);
  const add = (from: string, to: string) => {
    if (wanted.has(from)) out.set(from, [...(out.get(from) ?? []), to]);
  };
  for (const row of rows) {
    add(row.productId, row.otherProductId);
    add(row.otherProductId, row.productId);
  }
  return out;
}

async function lookAlikesOf(productId: string, executor: Executor): Promise<MedicineLookAlike[]> {
  const ids = (await lookAlikeIdsOf([productId], executor)).get(productId) ?? [];
  if (ids.length === 0) return [];
  const [rows, labels] = await Promise.all([
    executor.select({ _id: products._id, name: products.name, sku: products.sku }).from(products).where(inArray(products._id, ids)),
    ingredientsOf(ids, executor),
  ]);
  return rows
    .map((row) => ({
      productId: row._id,
      name: row.name,
      sku: row.sku ?? null,
      label: medicineLabel(labels.filter((each) => each.productId === row._id).map((each) => ({ ...each, strength: each.strength === null ? null : Number(each.strength) }))),
    }))
    .sort((a, b) => a.name.localeCompare(b.name) || a.productId.localeCompare(b.productId));
}

export async function readMedicineProfile(id: string, executor: Executor = db): Promise<MedicineProfileView> {
  const product = await productOf(id, executor);
  const [profile] = await executor
    .select({
      dosageForm: medicineProfiles.dosageForm,
      prescriptionRequired: medicineProfiles.prescriptionRequired,
      controlled: medicineProfiles.controlled,
      highRisk: medicineProfiles.highRisk,
      storage: medicineProfiles.storage,
      updatedAt: medicineProfiles.updatedAt,
    })
    .from(medicineProfiles)
    .where(eq(medicineProfiles.productId, product._id))
    .limit(1);
  const ingredients: MedicineIngredientView[] = (await ingredientsOf([product._id], executor)).map((row) => ({
    genericId: row.genericId,
    name: row.name,
    genericStatus: row.genericStatus,
    strength: row.strength === null ? null : Number(row.strength),
    strengthUnit: row.strengthUnit,
  }));
  return {
    productId: product._id,
    productName: product.name,
    dosageForm: profile?.dosageForm ?? null,
    prescriptionRequired: profile?.prescriptionRequired ?? false,
    controlled: profile?.controlled ?? false,
    highRisk: profile?.highRisk ?? false,
    ingredients,
    label: medicineLabel(ingredients),
    lookAlikes: await lookAlikesOf(product._id, executor),
    storage: profile?.storage ?? null,
    updatedAt: profile ? profile.updatedAt.toISOString() : null,
  };
}

function markOf(raw: unknown, field: string, current: boolean): boolean {
  if (raw === undefined || raw === null) return current;
  if (typeof raw !== "boolean") problem(field, "Send true or false");
  return raw;
}

/** BT T2 (D-758): the look-alikes asked for, checked: other stock products of the shop, each once. */
async function checkedLookAlikes(productId: string, raw: unknown, tx: Executor): Promise<string[]> {
  if (!Array.isArray(raw)) problem("lookAlikeIds", "Send the look-alike products");
  if (raw.length > MAX_LOOK_ALIKES) problem("lookAlikeIds", `At most ${MAX_LOOK_ALIKES} look-alikes`);
  const ids: string[] = [];
  for (const [index, value] of raw.entries()) {
    const id = String(value ?? "").trim().toLowerCase();
    if (!isValidId(id)) problem(`lookAlikeIds.${index}`, "Choose a product");
    if (id === productId) problem(`lookAlikeIds.${index}`, "A product does not look like itself");
    if (ids.includes(id)) problem(`lookAlikeIds.${index}`, "The same product twice");
    ids.push(id);
  }
  if (ids.length === 0) return ids;
  const found = await tx.select({ _id: products._id, kind: products.kind }).from(products).where(inArray(products._id, ids));
  for (const [index, id] of ids.entries()) {
    const row = found.find((each) => each._id === id);
    if (!row) problem(`lookAlikeIds.${index}`, "Choose a product");
    if (row.kind !== "stock") problem(`lookAlikeIds.${index}`, "Only a stock item looks like a medicine");
  }
  return ids;
}

interface CheckedIngredient {
  genericId: string;
  strength: number | null;
  strengthUnit: StrengthUnit | null;
}

function strengthOf(raw: { strength?: unknown; strengthUnit?: unknown }, at: string): { strength: number | null; strengthUnit: StrengthUnit | null } {
  const blank = (value: unknown) => value === null || value === undefined || value === "";
  if (blank(raw.strength) && blank(raw.strengthUnit)) return { strength: null, strengthUnit: null };
  const strength = Number(raw.strength);
  if (blank(raw.strength) || !Number.isFinite(strength) || strength <= 0 || strength >= 1e12) problem(`${at}.strength`, "Enter the strength, above 0");
  if (Math.round(strength * 1e6) / 1e6 !== strength) problem(`${at}.strength`, "At most six decimals");
  if (blank(raw.strengthUnit) || !(STRENGTH_UNITS as readonly string[]).includes(String(raw.strengthUnit))) problem(`${at}.strengthUnit`, "Choose the strength's unit");
  return { strength, strengthUnit: raw.strengthUnit as StrengthUnit };
}

export async function saveMedicineProfile(id: string, input: SaveMedicineInput, actor: MedicineActor): Promise<MedicineProfileView> {
  const rawForm = input?.dosageForm === undefined || input.dosageForm === "" ? null : input.dosageForm;
  if (rawForm !== null && !(DOSAGE_FORMS as readonly string[]).includes(rawForm)) problem("dosageForm", "Choose a dosage form");
  const dosageForm = rawForm as DosageForm | null;
  const rawIngredients = input?.ingredients ?? [];
  if (!Array.isArray(rawIngredients)) problem("ingredients", "Send the ingredients");
  if (rawIngredients.length > MAX_MEDICINE_INGREDIENTS) problem("ingredients", `At most ${MAX_MEDICINE_INGREDIENTS} ingredients`);

  await withTransaction("pharmacy.medicine.save", async (tx) => {
    const product = await productOf(id, tx, true);
    const before = await readMedicineProfile(product._id, tx);
    const marks: MedicineMarks = {
      prescriptionRequired: markOf(input?.prescriptionRequired, "prescriptionRequired", before.prescriptionRequired),
      controlled: markOf(input?.controlled, "controlled", before.controlled),
      highRisk: markOf(input?.highRisk, "highRisk", before.highRisk),
    };
    const lookAlikeIds = input?.lookAlikeIds === undefined ? null : await checkedLookAlikes(product._id, input.lookAlikeIds ?? [], tx);
    // BT T3 (D-759): where it is kept; absent keeps it, null or "" clears it.
    const rawStorage = input?.storage === undefined ? before.storage : input.storage === null || input.storage === "" ? null : input.storage;
    if (rawStorage !== null && !(STORAGE_CONDITIONS as readonly string[]).includes(rawStorage)) problem("storage", "Choose where it is kept");
    const storage = rawStorage as StorageCondition | null;
    const anything = dosageForm !== null || rawIngredients.length > 0 || Object.values(marks).some(Boolean) || (lookAlikeIds ?? []).length > 0 || storage !== null;
    if (anything && product.kind !== "stock") problem("dosageForm", "Only a stock item is a medicine");
    const had = new Set(before.ingredients.map((ingredient) => ingredient.genericId));

    const checked: CheckedIngredient[] = [];
    const seen = new Set<string>();
    for (const [index, raw] of rawIngredients.entries()) {
      const at = `ingredients.${index}`;
      let genericId: string;
      let status: MedicineGenericStatus;
      if (raw?.genericId) {
        const wanted = String(raw.genericId).trim().toLowerCase();
        if (!isValidId(wanted)) problem(`${at}.genericId`, "Choose a generic from the index");
        const [found] = await tx.select({ _id: medicineGenerics._id, status: medicineGenerics.status }).from(medicineGenerics).where(eq(medicineGenerics._id, wanted)).limit(1);
        if (!found) problem(`${at}.genericId`, "Choose a generic from the index");
        genericId = found._id;
        status = found.status;
      } else {
        ({ id: genericId, status } = await genericOfName(raw?.genericName, `${at}.genericName`, tx));
      }
      if (status === "archived" && !had.has(genericId)) problem(`${at}.genericId`, "That generic is archived: restore it in the generic index first");
      if (seen.has(genericId)) problem(`${at}.genericId`, "The same generic twice: give it once, with its strength");
      seen.add(genericId);
      checked.push({ genericId, ...strengthOf(raw ?? {}, at) });
    }

    await tx
      .insert(medicineProfiles)
      .values({ productId: product._id, dosageForm, ...marks, storage })
      .onConflictDoUpdate({ target: [medicineProfiles.productId], set: { dosageForm, ...marks, storage, updatedAt: sql`now()` } });
    // The ingredients are replaced whole, as a product's packs are (CG-37).
    await tx.delete(medicineIngredients).where(eq(medicineIngredients.productId, product._id));
    if (checked.length > 0) {
      await tx.insert(medicineIngredients).values(checked.map((ingredient, position) => ({ productId: product._id, position, ...ingredient })));
    }
    // BT T2 (D-758): the look-alikes replaced whole, every pair the product is in; each pair once, the smaller id first.
    const touched = new Set<string>([product._id]);
    if (lookAlikeIds !== null) {
      for (const other of before.lookAlikes) touched.add(other.productId);
      await tx.delete(medicineLasaLinks).where(or(eq(medicineLasaLinks.productId, product._id), eq(medicineLasaLinks.otherProductId, product._id)));
      if (lookAlikeIds.length > 0) {
        await tx
          .insert(medicineLasaLinks)
          .values(lookAlikeIds.map((other) => (product._id < other ? { productId: product._id, otherProductId: other } : { productId: other, otherProductId: product._id })));
      }
      for (const other of lookAlikeIds) touched.add(other);
    }
    // The tills re-read the product (its medicine line rides on it) and each look-alike it gained or lost (theirs names it);
    // their edit versions stay.
    void touched; // BT port: Posify's tills re-read products on their own sync; no sync stamp to bump.

    const after = await readMedicineProfile(product._id, tx);
    const summary = (view: MedicineProfileView) =>
      [
        view.dosageForm ?? "",
        view.label,
        view.prescriptionRequired ? "Rx" : "",
        view.controlled ? "controlled" : "",
        view.highRisk ? "high risk" : "",
        view.storage && view.storage !== "room" ? view.storage : "",
        view.lookAlikes.length > 0 ? `looks like ${view.lookAlikes.map((other) => other.name).join(", ")}` : "",
      ]
        .filter(Boolean)
        .join(" · ") || "none";
    await audit(
      actor.audit,
      {
        action: "UPDATE",
        resource: "product",
        resourceId: product._id,
        resourceName: product.name,
        changes: { summary: `Medicine of ${product.name}: ${summary(after)}`, before: { medicine: summary(before) }, after: { medicine: summary(after) } },
        metadata: { dosageForm, ingredients: checked, ...marks, storage, ...(lookAlikeIds !== null ? { lookAlikeIds } : {}) },
      },
    );
  });
  return readMedicineProfile(id);
}

/** The medicine line of each product that has one (the lists and the tills). */
export async function medicineSummaries(productIds: readonly string[], executor: Executor = db): Promise<Map<string, MedicineSummary>> {
  const ids = [...new Set(productIds.filter(isValidId).map((id) => id.toLowerCase()))];
  if (ids.length === 0) return new Map();
  const [profiles, rows, links] = await Promise.all([
    executor
      .select({
        productId: medicineProfiles.productId,
        dosageForm: medicineProfiles.dosageForm,
        prescriptionRequired: medicineProfiles.prescriptionRequired,
        controlled: medicineProfiles.controlled,
        highRisk: medicineProfiles.highRisk,
        storage: medicineProfiles.storage,
      })
      .from(medicineProfiles)
      .where(inArray(medicineProfiles.productId, ids)),
    ingredientsOf(ids, executor),
    lookAlikeIdsOf(ids, executor),
  ]);
  const otherIds = [...new Set([...links.values()].flat())];
  const nameOf = new Map(
    otherIds.length === 0 ? [] : (await executor.select({ _id: products._id, name: products.name }).from(products).where(inArray(products._id, otherIds))).map((row) => [row._id, row.name]),
  );
  const byProduct = new Map<string, Array<(typeof rows)[number]>>();
  for (const row of rows) byProduct.set(row.productId, [...(byProduct.get(row.productId) ?? []), row]);
  const profileOf = new Map(profiles.map((profile) => [profile.productId, profile]));
  const out = new Map<string, MedicineSummary>();
  for (const productId of ids) {
    const profile = profileOf.get(productId);
    const ingredients = (byProduct.get(productId) ?? []).map((row) => ({
      name: row.name,
      strength: row.strength === null ? null : Number(row.strength),
      strengthUnit: row.strengthUnit,
    }));
    const lookAlikes = (links.get(productId) ?? [])
      .map((other) => nameOf.get(other))
      .filter((name): name is string => Boolean(name))
      .sort((a, b) => a.localeCompare(b));
    const cold = profile?.storage && (COLD_STORAGE as readonly string[]).includes(profile.storage) ? (profile.storage as ColdStorage) : null;
    const marked = Boolean(profile && (profile.prescriptionRequired || profile.controlled || profile.highRisk)) || cold !== null;
    if (ingredients.length === 0 && !profile?.dosageForm && !marked && lookAlikes.length === 0) continue;
    out.set(productId, {
      dosageForm: profile?.dosageForm ?? null,
      label: medicineLabel(ingredients),
      generics: ingredients.map((ingredient) => ingredient.name),
      ...(profile?.prescriptionRequired ? { prescriptionRequired: true as const } : {}),
      ...(profile?.controlled ? { controlled: true as const } : {}),
      ...(profile?.highRisk ? { highRisk: true as const } : {}),
      ...(lookAlikes.length > 0 ? { lookAlikes } : {}),
      ...(cold ? { storage: cold } : {}),
    });
  }
  return out;
}

/** BT T2 (D-758): an alternative brand: another product with the same generics. */
export interface MedicineAlternative {
  productId: string;
  name: string;
  sku: string | null;
  price: number;
  dosageForm: DosageForm | null;
  label: string;
  /** Every generic at the same strength (and unit) as the asked product's. */
  sameStrength: boolean;
  /** The same dosage form (both said, and equal). */
  sameForm: boolean;
  prescriptionRequired: boolean;
  controlled: boolean;
  highRisk: boolean;
  /** Available (on hand less reserved) at the asked branch; null when none was asked. */
  stockHere: number | null;
  /** The active stock-holding branches that have some, most first (the asked one included). */
  branches: Array<{ locationId: string; name: string; stock: number }>;
}

export interface MedicineAlternativesView {
  productId: string;
  productName: string;
  label: string;
  alternatives: MedicineAlternative[];
}

const MAX_ALTERNATIVES = 50;

/**
 * BT T2 (D-758): the other brands of a medicine: active stock products whose generics are exactly its generics (a
 * combination's alternatives hold the same combination), the same strength and form first, then those in stock at the
 * asked branch, then by name. Each with its price, marks and every branch's stock (figures only, as the till's "stock
 * elsewhere" shows them). None for a product without ingredients.
 */
export async function medicineAlternatives(id: string, options: { locationId?: string | null } = {}, executor: Executor = db): Promise<MedicineAlternativesView> {
  const product = await productOf(id, executor);
  const mine = (await ingredientsOf([product._id], executor)).map((row) => ({ ...row, strength: row.strength === null ? null : Number(row.strength) }));
  const base = { productId: product._id, productName: product.name, label: medicineLabel(mine), alternatives: [] as MedicineAlternative[] };
  if (mine.length === 0) return base;
  const genericIds = mine.map((row) => row.genericId);
  const candidates = await executor
    .select({ productId: medicineIngredients.productId })
    .from(medicineIngredients)
    .innerJoin(products, eq(products._id, medicineIngredients.productId))
    .where(and(ne(medicineIngredients.productId, product._id), eq(products.status, "active"), eq(products.kind, "stock")))
    .groupBy(medicineIngredients.productId)
    .having(
      and(
        eq(sql`count(*)`, genericIds.length),
        eq(sql`count(*) filter (where ${inArray(medicineIngredients.genericId, genericIds)})`, genericIds.length),
      ),
    );
  const ids = candidates.map((row) => row.productId);
  if (ids.length === 0) return base;

  const locationId = options.locationId && isValidId(options.locationId) ? options.locationId.toLowerCase() : null;
  const [rows, profiles, ingredients, levels, myProfile] = await Promise.all([
    executor.select({ _id: products._id, name: products.name, sku: products.sku, price: products.price }).from(products).where(inArray(products._id, ids)),
    executor
      .select({
        productId: medicineProfiles.productId,
        dosageForm: medicineProfiles.dosageForm,
        prescriptionRequired: medicineProfiles.prescriptionRequired,
        controlled: medicineProfiles.controlled,
        highRisk: medicineProfiles.highRisk,
      })
      .from(medicineProfiles)
      .where(inArray(medicineProfiles.productId, ids)),
    ingredientsOf(ids, executor),
    executor
      .select({ productId: stockLevels.productId, locationId: stockLevels.locationId, name: locations.name, available: sql<string>`sum(${availableSql()})` })
      .from(stockLevels)
      .innerJoin(locations, eq(locations._id, stockLevels.locationId))
      .where(and(inArray(stockLevels.productId, ids), eq(locations.isActive, true), eq(locations.stocksInventory, true)))
      .groupBy(stockLevels.productId, stockLevels.locationId, locations.name),
    executor.select({ dosageForm: medicineProfiles.dosageForm }).from(medicineProfiles).where(eq(medicineProfiles.productId, product._id)).limit(1),
  ]);
  const myForm = myProfile[0]?.dosageForm ?? null;
  const strengthKey = (row: { genericId: string; strength: number | null; strengthUnit: string | null }) => `${row.genericId}:${row.strength ?? ""}:${row.strengthUnit ?? ""}`;
  const myStrengths = new Set(mine.map(strengthKey));
  const profileOf = new Map(profiles.map((profile) => [profile.productId, profile]));
  const items = rows.map((row): MedicineAlternative => {
    const own = ingredients.filter((each) => each.productId === row._id).map((each) => ({ ...each, strength: each.strength === null ? null : Number(each.strength) }));
    const profile = profileOf.get(row._id);
    const branches = levels
      .filter((level) => level.productId === row._id)
      .map((level) => ({ locationId: level.locationId, name: level.name, stock: Number(Number(level.available).toFixed(6)) }))
      .filter((level) => level.stock > 0)
      .sort((a, b) => b.stock - a.stock || a.name.localeCompare(b.name));
    const here = locationId ? levels.find((level) => level.productId === row._id && level.locationId === locationId) : undefined;
    return {
      productId: row._id,
      name: row.name,
      sku: row.sku ?? null,
      price: Number(row.price),
      dosageForm: profile?.dosageForm ?? null,
      label: medicineLabel(own),
      sameStrength: own.length === mine.length && own.every((each) => myStrengths.has(strengthKey(each))),
      sameForm: myForm !== null && profile?.dosageForm === myForm,
      prescriptionRequired: profile?.prescriptionRequired ?? false,
      controlled: profile?.controlled ?? false,
      highRisk: profile?.highRisk ?? false,
      stockHere: locationId ? Number(Number(here?.available ?? 0).toFixed(6)) : null,
      branches,
    };
  });
  const rank = (item: MedicineAlternative) => (item.sameStrength ? 0 : 2) + (item.sameForm ? 0 : 1);
  items.sort((a, b) => rank(a) - rank(b) || Number((b.stockHere ?? 0) > 0) - Number((a.stockHere ?? 0) > 0) || a.name.localeCompare(b.name) || a.productId.localeCompare(b.productId));
  return { ...base, alternatives: items.slice(0, MAX_ALTERNATIVES) };
}

/** A product whose medicine names a generic whose name contains `search` (any case): the product searches' extra match. */
export function medicineMatches(productId: SQL | typeof products._id, search: string): SQL {
  return exists(
    db
      .select({ one: sql`1` })
      .from(medicineIngredients)
      .innerJoin(medicineGenerics, eq(medicineGenerics._id, medicineIngredients.genericId))
      .where(and(eq(medicineIngredients.productId, productId), ilike(medicineGenerics.name, `%${escapeLike(search)}%`))),
  );
}
