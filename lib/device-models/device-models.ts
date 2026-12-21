import { and, asc, eq, ilike, inArray, ne, or, sql, type SQL } from "drizzle-orm";
import { db } from "@/lib/pg/client";
import { brands, DEVICE_MODEL_STATUSES, deviceModels, locations, modelAccessories, modelProducts, products, stockLevels, type DeviceModelStatus } from "@/lib/pg/schema";
import { withTransaction, type Executor } from "@/lib/pg/transaction";
import { isUniqueViolation, NotFoundError, ValidationError } from "@/lib/api/errors";
import { escapeLike } from "@/lib/catalog/db-helpers";
import { isValidId, newId } from "@/lib/ids";
import { availableSql } from "@/lib/inventory/stock-ledger-reservations";
import { normalizeInventorySettings } from "@/lib/settings/sections/inventory";
import { getSettingsLean } from "@/lib/settings/settings-store";
import { isCalendarDay } from "@/lib/specifications/spec-rules";

/**
 * BT T2 Electronics (D-770): models, a shared feature (Settings → Inventory "Models"; both electronics types start with it
 * on). A model is a device apart from its SKUs ("Galaxy A15", the maker's code "SM-A155F", of a brand, out on a day),
 * active or archived; its products are the SKUs sold as it (a product is of one model at most: saving it to another moves
 * it), and its accessories the products that fit it (a case, a charger; one fits many models). Saved whole from Products →
 * Models; a product's model is also set from its page.
 *
 * The salesman's lookup (`accessoriesFor`): a product's or a model's accessories, each with its price and the stock at the
 * asked branch and at the others, the ones in stock here first; the till's card menu "Accessories" asks it (online).
 *
 * Reads always answer; a write while the switch is off is refused ("switched off in Settings → Inventory").
 */

export const MODEL_LIMITS = { name: 120, code: 60, note: 500, products: 200, accessories: 500 } as const;
export const MODELS_OFF_MESSAGE = "Models are switched off in Settings → Inventory";

export interface ModelProductRef {
  id: string;
  name: string;
  sku: string | null;
  status: string;
}

export interface DeviceModelView {
  id: string;
  name: string;
  code: string | null;
  brand: { id: string; name: string } | null;
  releasedOn: string | null;
  note: string | null;
  status: DeviceModelStatus;
  products: ModelProductRef[];
  accessories: ModelProductRef[];
  updatedAt: string;
}

export interface DeviceModelInput {
  name: string;
  code?: string | null;
  brandId?: string | null;
  releasedOn?: string | null;
  note?: string | null;
  status?: DeviceModelStatus;
  productIds?: string[];
  accessoryIds?: string[];
}

export async function modelsOn(): Promise<boolean> {
  const settings = await getSettingsLean();
  return normalizeInventorySettings((settings as { inventory?: unknown }).inventory).deviceModels;
}

async function assertModelsOn(): Promise<void> {
  if (!(await modelsOn())) throw new ValidationError(MODELS_OFF_MESSAGE);
}

const clean = (value: unknown) => (typeof value === "string" ? value.trim().replace(/\s+/g, " ") : "");
const ids = (list: readonly string[] | undefined) => [...new Set((list ?? []).map((id) => String(id).toLowerCase()))];

/** The model as it is kept, or every problem by field (pure). */
export function modelProblems(input: DeviceModelInput) {
  const errors: Record<string, string[]> = {};
  const add = (field: string, message: string) => (errors[field] ??= []).push(message);
  const name = clean(input.name);
  if (!name) add("name", "Give the model a name");
  else if (name.length > MODEL_LIMITS.name) add("name", `At most ${MODEL_LIMITS.name} characters`);
  const code = clean(input.code) || null;
  if (code && code.length > MODEL_LIMITS.code) add("code", `At most ${MODEL_LIMITS.code} characters`);
  const note = clean(input.note) || null;
  if (note && note.length > MODEL_LIMITS.note) add("note", `At most ${MODEL_LIMITS.note} characters`);
  const releasedOn = input.releasedOn || null;
  if (releasedOn && !isCalendarDay(releasedOn)) add("releasedOn", "Choose a date");
  const brandId = input.brandId ? String(input.brandId).toLowerCase() : null;
  if (brandId && !isValidId(brandId)) add("brandId", "Unknown brand");
  const status = input.status ?? "active";
  if (!DEVICE_MODEL_STATUSES.includes(status)) add("status", "active or archived");
  const productIds = ids(input.productIds);
  const accessoryIds = ids(input.accessoryIds);
  if (productIds.length > MODEL_LIMITS.products) add("productIds", `At most ${MODEL_LIMITS.products} products`);
  if (accessoryIds.length > MODEL_LIMITS.accessories) add("accessoryIds", `At most ${MODEL_LIMITS.accessories} accessories`);
  if (productIds.some((id) => !isValidId(id))) add("productIds", "Unknown product");
  if (accessoryIds.some((id) => !isValidId(id))) add("accessoryIds", "Unknown product");
  if (productIds.some((id) => accessoryIds.includes(id))) add("accessoryIds", "A product of the model is not its own accessory");
  return { values: { name, code, brandId, releasedOn, note, status }, productIds, accessoryIds, errors };
}

type Row = typeof deviceModels.$inferSelect;

async function viewsOf(rows: readonly Row[], executor: Executor = db): Promise<DeviceModelView[]> {
  if (rows.length === 0) return [];
  const modelIds = rows.map((row) => row._id);
  const brandIds = [...new Set(rows.map((row) => row.brandId).filter((id): id is string => Boolean(id)))];
  const ref = { id: products._id, name: products.name, sku: products.sku, status: products.status };
  const [own, fits, brandRows] = await Promise.all([
    executor.select({ modelId: modelProducts.modelId, ...ref }).from(modelProducts).innerJoin(products, eq(products._id, modelProducts.productId)).where(inArray(modelProducts.modelId, modelIds)).orderBy(asc(products.name)),
    executor.select({ modelId: modelAccessories.modelId, ...ref }).from(modelAccessories).innerJoin(products, eq(products._id, modelAccessories.productId)).where(inArray(modelAccessories.modelId, modelIds)).orderBy(asc(products.name)),
    brandIds.length ? executor.select({ id: brands._id, name: brands.name }).from(brands).where(inArray(brands._id, brandIds)) : Promise.resolve([]),
  ]);
  const brandOf = new Map(brandRows.map((brand) => [brand.id, brand.name]));
  const refOf = (each: { id: string; name: string; sku: string | null; status: string }): ModelProductRef => ({ id: String(each.id), name: each.name, sku: each.sku ?? null, status: each.status });
  return rows.map((row) => ({
    id: row._id,
    name: row.name,
    code: row.code ?? null,
    brand: row.brandId ? { id: row.brandId, name: brandOf.get(row.brandId) ?? "" } : null,
    releasedOn: row.releasedOn ?? null,
    note: row.note ?? null,
    status: row.status,
    products: own.filter((each) => each.modelId === row._id).map(refOf),
    accessories: fits.filter((each) => each.modelId === row._id).map(refOf),
    updatedAt: row.updatedAt.toISOString(),
  }));
}

export interface ModelListQuery {
  q?: string | null;
  brandId?: string | null;
  status?: DeviceModelStatus | "all" | null;
  releasedFrom?: string | null;
  releasedTo?: string | null;
}

/** Active first, the newest out first (an unsaid day last), then by name; at most 500. */
export async function listModels(query: ModelListQuery = {}): Promise<{ models: DeviceModelView[] }> {
  const conditions: SQL[] = [];
  const status = query.status ?? "active";
  if (status !== "all") conditions.push(eq(deviceModels.status, status));
  const word = clean(query.q);
  if (word) conditions.push(or(ilike(deviceModels.name, `%${escapeLike(word)}%`), ilike(deviceModels.code, `%${escapeLike(word)}%`))!);
  if (query.brandId) {
    if (!isValidId(query.brandId)) return { models: [] };
    conditions.push(eq(deviceModels.brandId, query.brandId.toLowerCase()));
  }
  if (isCalendarDay(query.releasedFrom)) conditions.push(sql`${deviceModels.releasedOn} >= ${query.releasedFrom}`);
  if (isCalendarDay(query.releasedTo)) conditions.push(sql`${deviceModels.releasedOn} <= ${query.releasedTo}`);
  const rows = await db
    .select()
    .from(deviceModels)
    .where(conditions.length ? and(...conditions) : undefined)
    .orderBy(asc(deviceModels.status), sql`${deviceModels.releasedOn} desc nulls last`, asc(deviceModels.name))
    .limit(500);
  return { models: await viewsOf(rows) };
}

export async function readModel(id: string, executor: Executor = db): Promise<DeviceModelView> {
  if (!isValidId(id)) throw new NotFoundError("Model not found");
  const [row] = await executor.select().from(deviceModels).where(eq(deviceModels._id, id.toLowerCase())).limit(1);
  if (!row) throw new NotFoundError("Model not found");
  return (await viewsOf([row], executor))[0]!;
}

async function save(id: string | null, input: DeviceModelInput): Promise<DeviceModelView> {
  await assertModelsOn();
  const { values, productIds, accessoryIds, errors } = modelProblems(input);
  const all = [...productIds, ...accessoryIds];
  if (all.length && !errors.productIds && !errors.accessoryIds) {
    const known = new Set((await db.select({ id: products._id }).from(products).where(inArray(products._id, all))).map((row) => String(row.id)));
    if (productIds.some((each) => !known.has(each))) (errors.productIds ??= []).push("Unknown product");
    if (accessoryIds.some((each) => !known.has(each))) (errors.accessoryIds ??= []).push("Unknown product");
  }
  if (values.brandId && !errors.brandId) {
    const [brand] = await db.select({ id: brands._id }).from(brands).where(eq(brands._id, values.brandId)).limit(1);
    if (!brand) (errors.brandId ??= []).push("Unknown brand");
  }
  if (Object.keys(errors).length) throw new ValidationError(errors);
  try {
    const chosen = await withTransaction("deviceModels.save", async (tx) => {
      const now = new Date();
      let modelId = id;
      if (modelId) {
        const [updated] = await tx.update(deviceModels).set({ ...values, updatedAt: now }).where(eq(deviceModels._id, modelId)).returning({ id: deviceModels._id });
        if (!updated) throw new NotFoundError("Model not found");
        await tx.delete(modelProducts).where(eq(modelProducts.modelId, modelId));
        await tx.delete(modelAccessories).where(eq(modelAccessories.modelId, modelId));
      } else {
        modelId = newId();
        await tx.insert(deviceModels).values({ _id: modelId, ...values, createdAt: now, updatedAt: now });
      }
      if (productIds.length) {
        // A product of another model moves to this one.
        await tx.delete(modelProducts).where(and(inArray(modelProducts.productId, productIds), ne(modelProducts.modelId, modelId)));
        await tx.insert(modelProducts).values(productIds.map((productId) => ({ _id: newId(), modelId: modelId!, productId, createdAt: now, updatedAt: now })));
      }
      if (accessoryIds.length) {
        await tx.insert(modelAccessories).values(accessoryIds.map((productId) => ({ _id: newId(), modelId: modelId!, productId, createdAt: now, updatedAt: now })));
      }
      return modelId;
    });
    return readModel(chosen);
  } catch (error) {
    if (isUniqueViolation(error)) throw new ValidationError({ name: ["A model of this brand has this name already"] });
    throw error;
  }
}

export const createModel = (input: DeviceModelInput) => save(null, input);

export function updateModel(id: string, input: DeviceModelInput): Promise<DeviceModelView> {
  if (!isValidId(id)) throw new NotFoundError("Model not found");
  return save(id.toLowerCase(), input);
}

export interface ProductModelView {
  productId: string;
  productName: string;
  /** The model the product is sold as; null: none. */
  model: { id: string; name: string; code: string | null; releasedOn: string | null; brand: string | null } | null;
  /** The models it fits as an accessory. */
  fits: Array<{ id: string; name: string; code: string | null }>;
}

async function productOf(productId: string, executor: Executor = db) {
  if (!isValidId(productId)) throw new NotFoundError("Product not found");
  const [product] = await executor.select({ id: products._id, name: products.name }).from(products).where(eq(products._id, productId.toLowerCase())).limit(1);
  if (!product) throw new NotFoundError("Product not found");
  return product;
}

export async function readProductModel(productId: string, executor: Executor = db): Promise<ProductModelView> {
  const product = await productOf(productId, executor);
  const [mine, fits] = await Promise.all([
    executor
      .select({ id: deviceModels._id, name: deviceModels.name, code: deviceModels.code, releasedOn: deviceModels.releasedOn, brand: brands.name })
      .from(modelProducts)
      .innerJoin(deviceModels, eq(deviceModels._id, modelProducts.modelId))
      .leftJoin(brands, eq(brands._id, deviceModels.brandId))
      .where(eq(modelProducts.productId, product.id))
      .limit(1),
    executor
      .select({ id: deviceModels._id, name: deviceModels.name, code: deviceModels.code })
      .from(modelAccessories)
      .innerJoin(deviceModels, eq(deviceModels._id, modelAccessories.modelId))
      .where(eq(modelAccessories.productId, product.id))
      .orderBy(asc(deviceModels.name)),
  ]);
  const own = mine[0];
  return {
    productId: product.id,
    productName: product.name,
    model: own ? { id: own.id, name: own.name, code: own.code ?? null, releasedOn: own.releasedOn ?? null, brand: own.brand ?? null } : null,
    fits: fits.map((each) => ({ id: each.id, name: each.name, code: each.code ?? null })),
  };
}

/** Sets (or, with null, clears) the model a product is sold as, from its page. */
export async function setProductModel(productId: string, modelId: string | null): Promise<ProductModelView> {
  await assertModelsOn();
  const product = await productOf(productId);
  if (modelId !== null && !isValidId(modelId)) throw new ValidationError({ modelId: ["Unknown model"] });
  await withTransaction("deviceModels.product", async (tx) => {
    if (modelId) {
      const [model] = await tx.select({ id: deviceModels._id }).from(deviceModels).where(eq(deviceModels._id, modelId.toLowerCase())).limit(1);
      if (!model) throw new ValidationError({ modelId: ["Unknown model"] });
      const [accessory] = await tx.select({ id: modelAccessories._id }).from(modelAccessories).where(and(eq(modelAccessories.modelId, model.id), eq(modelAccessories.productId, product.id))).limit(1);
      if (accessory) throw new ValidationError({ modelId: ["The product is an accessory of this model"] });
      const now = new Date();
      await tx
        .insert(modelProducts)
        .values({ _id: newId(), modelId: model.id, productId: product.id, createdAt: now, updatedAt: now })
        .onConflictDoUpdate({ target: [modelProducts.productId], set: { modelId: model.id, updatedAt: now } });
    } else {
      await tx.delete(modelProducts).where(eq(modelProducts.productId, product.id));
    }
  });
  return readProductModel(product.id);
}

export interface AccessoryView {
  productId: string;
  name: string;
  sku: string | null;
  price: number;
  /** Available (on hand less reserved) at the asked branch; null when none was asked. */
  stockHere: number | null;
  /** The active stock-holding branches that have some, most first. */
  branches: Array<{ locationId: string; name: string; stock: number }>;
}

export interface AccessoriesView {
  model: { id: string; name: string; code: string | null } | null;
  accessories: AccessoryView[];
}

/**
 * The accessories that fit a product's model (or a model asked by its id): active products, those in stock at the asked
 * branch first, then by name. None for a product of no model.
 */
export async function accessoriesFor(query: { productId?: string | null; modelId?: string | null; locationId?: string | null }, executor: Executor = db): Promise<AccessoriesView> {
  let modelId: string | null = null;
  if (query.modelId) {
    if (!isValidId(query.modelId)) throw new NotFoundError("Model not found");
    modelId = query.modelId.toLowerCase();
  } else if (query.productId) {
    const product = await productOf(query.productId, executor);
    const [link] = await executor.select({ modelId: modelProducts.modelId }).from(modelProducts).where(eq(modelProducts.productId, product.id)).limit(1);
    modelId = link?.modelId ?? null;
  } else {
    throw new ValidationError({ productId: ["Ask by a product or a model"] });
  }
  if (!modelId) return { model: null, accessories: [] };
  const [model] = await executor.select({ id: deviceModels._id, name: deviceModels.name, code: deviceModels.code }).from(deviceModels).where(eq(deviceModels._id, modelId)).limit(1);
  if (!model) throw new NotFoundError("Model not found");
  const rows = await executor
    .select({ productId: products._id, name: products.name, sku: products.sku, price: products.price })
    .from(modelAccessories)
    .innerJoin(products, eq(products._id, modelAccessories.productId))
    .where(and(eq(modelAccessories.modelId, model.id), eq(products.status, "active"), sql`true`));
  const base = { model: { id: model.id, name: model.name, code: model.code ?? null }, accessories: [] as AccessoryView[] };
  if (rows.length === 0) return base;
  const productIds = rows.map((row) => row.productId);
  const levels = await executor
    .select({ productId: stockLevels.productId, locationId: stockLevels.locationId, name: locations.name, available: sql<string>`sum(${availableSql()})` })
    .from(stockLevels)
    .innerJoin(locations, eq(locations._id, stockLevels.locationId))
    .where(and(inArray(stockLevels.productId, productIds), eq(locations.isActive, true), eq(locations.stocksInventory, true)))
    .groupBy(stockLevels.productId, stockLevels.locationId, locations.name);
  const locationId = query.locationId && isValidId(query.locationId) ? query.locationId.toLowerCase() : null;
  const accessories = rows.map((row): AccessoryView => {
    const mine = levels.filter((level) => level.productId === row.productId);
    const here = locationId ? mine.find((level) => level.locationId === locationId) : undefined;
    return {
      productId: row.productId,
      name: row.name,
      sku: row.sku ?? null,
      price: Number(row.price),
      stockHere: locationId ? Number(Number(here?.available ?? 0).toFixed(6)) : null,
      branches: mine
        .map((level) => ({ locationId: level.locationId, name: level.name, stock: Number(Number(level.available).toFixed(6)) }))
        .filter((level) => level.stock > 0)
        .sort((a, b) => b.stock - a.stock || a.name.localeCompare(b.name)),
    };
  });
  accessories.sort((a, b) => Number((b.stockHere ?? 0) > 0) - Number((a.stockHere ?? 0) > 0) || a.name.localeCompare(b.name) || a.productId.localeCompare(b.productId));
  return { ...base, accessories };
}
