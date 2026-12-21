import { and, eq, inArray, or, sql } from "drizzle-orm";
import { db } from "@/lib/pg/client";
import { locations, modelAccessories, modelProducts, productRelations, products, stockLevels } from "@/lib/pg/schema";
import type { Executor } from "@/lib/pg/transaction";
import { ValidationError } from "@/lib/api/errors";
import { accessoriesFor, type AccessoriesView, type AccessoryView } from "@/lib/device-models/device-models";
import { isValidId } from "@/lib/ids";
import { availableSql } from "@/lib/inventory/stock-ledger-reservations";
import { mergeAccessories, otherEnd, type AccessorySource } from "./till-device-rules";

/**
 * BT Wave 2 Lane E2 Electronics (D-749): a device's accessories through both truths, as the salesman sees them at the till.
 *
 * - D-770's model list (`model_accessories`, Products → Models): a case or a charger saved on the model fits every SKU of it.
 * - D-774's product relations (`product_relations`, kind `compatible_with`, the product page's Related products card): an
 *   accessory linked to any SKU of a model fits the whole model, so the owner links it once from whichever SKU's page; a
 *   device with no model has its own links only.
 *
 * Each accessory once (`source`: model, product or both), active and for sale, with its price, the stock at the asked
 * branch and at the others, those in stock here first. Nothing is written here: the links are made by the existing cards
 * (the model page, the relations card), so there is no second table and no second writer.
 */

export interface DeviceAccessory extends AccessoryView {
  source: AccessorySource;
}

export interface DeviceAccessoriesView {
  productId: string;
  model: AccessoriesView["model"];
  accessories: DeviceAccessory[];
}

/** The device's SKUs that share its accessories: every product of its model, or the product alone. */
async function deviceIdsOf(productId: string, modelId: string | null, executor: Executor): Promise<Set<string>> {
  if (!modelId) return new Set([productId]);
  const rows = await executor.select({ productId: modelProducts.productId }).from(modelProducts).where(eq(modelProducts.modelId, modelId));
  return new Set([productId, ...rows.map((row) => String(row.productId))]);
}

/** The active, for-sale products linked `compatible_with` to any of these SKUs (the other end of each link). */
async function relatedAccessoryIds(deviceIds: ReadonlySet<string>, executor: Executor): Promise<string[]> {
  const ids = [...deviceIds];
  if (ids.length === 0) return [];
  const links = await executor
    .select({ productId: productRelations.productId, relatedProductId: productRelations.relatedProductId })
    .from(productRelations)
    .where(
      and(
        eq(productRelations.status, "active"),
        eq(productRelations.kind, "compatible_with"),
        or(inArray(productRelations.productId, ids), inArray(productRelations.relatedProductId, ids)),
      ),
    );
  const others = [...new Set(links.map((link) => otherEnd({ productId: String(link.productId), relatedProductId: String(link.relatedProductId) }, deviceIds)).filter((id): id is string => id !== null))];
  if (others.length === 0) return [];
  const live = await executor
    .select({ id: products._id })
    .from(products)
    .where(and(inArray(products._id, others), eq(products.status, "active"), sql`true`));
  return live.map((row) => String(row.id));
}

/** Price and stock of these products, as D-770's accessory view shows them. */
async function accessoryViews(ids: readonly string[], locationId: string | null, executor: Executor): Promise<AccessoryView[]> {
  if (ids.length === 0) return [];
  const rows = await executor.select({ productId: products._id, name: products.name, sku: products.sku, price: products.price }).from(products).where(inArray(products._id, [...ids]));
  const levels = await executor
    .select({ productId: stockLevels.productId, locationId: stockLevels.locationId, name: locations.name, available: sql<string>`sum(${availableSql()})` })
    .from(stockLevels)
    .innerJoin(locations, eq(locations._id, stockLevels.locationId))
    .where(and(inArray(stockLevels.productId, [...ids]), eq(locations.isActive, true), eq(locations.stocksInventory, true)))
    .groupBy(stockLevels.productId, stockLevels.locationId, locations.name);
  return rows.map((row): AccessoryView => {
    const mine = levels.filter((level) => String(level.productId) === String(row.productId));
    const here = locationId ? mine.find((level) => String(level.locationId) === locationId) : undefined;
    return {
      productId: String(row.productId),
      name: row.name,
      sku: row.sku ?? null,
      price: Number(row.price),
      stockHere: locationId ? Number(Number(here?.available ?? 0).toFixed(6)) : null,
      branches: mine
        .map((level) => ({ locationId: String(level.locationId), name: level.name, stock: Number(Number(level.available).toFixed(6)) }))
        .filter((level) => level.stock > 0)
        .sort((a, b) => b.stock - a.stock || a.name.localeCompare(b.name)),
    };
  });
}

/** A device's accessories: its model's and its (and its model's SKUs') `compatible_with` links, merged. */
export async function deviceAccessories(query: { productId: string; locationId?: string | null }, executor: Executor = db): Promise<DeviceAccessoriesView> {
  const locationId = query.locationId ? (isValidId(query.locationId) ? query.locationId.toLowerCase() : null) : null;
  if (query.locationId && !locationId) throw new ValidationError({ locationId: ["Unknown branch"] });
  // D-770's read checks the product (404) and gives the model's own list.
  const byModel = await accessoriesFor({ productId: query.productId, locationId }, executor);
  const productId = query.productId.toLowerCase();
  const deviceIds = await deviceIdsOf(productId, byModel.model?.id ?? null, executor);
  const byRelation = await accessoryViews(await relatedAccessoryIds(deviceIds, executor), locationId, executor);
  return { productId, model: byModel.model, accessories: mergeAccessories(byModel.accessories, byRelation, deviceIds) };
}

/**
 * For the till catalogue (`withModels`): how many distinct accessories fit each model through both truths, so the card
 * menu offers "Accessories" for a model whose accessories are linked on a SKU's page only. Models with none are absent.
 */
export async function modelAccessoryCounts(modelIds: readonly string[], executor: Executor = db): Promise<Map<string, number>> {
  const ids = [...new Set(modelIds)];
  const counts = new Map<string, number>();
  if (ids.length === 0) return counts;
  const [listed, skus] = await Promise.all([
    executor
      .select({ modelId: modelAccessories.modelId, productId: modelAccessories.productId })
      .from(modelAccessories)
      .innerJoin(products, eq(products._id, modelAccessories.productId))
      .where(and(inArray(modelAccessories.modelId, ids), eq(products.status, "active"), sql`true`)),
    executor.select({ modelId: modelProducts.modelId, productId: modelProducts.productId }).from(modelProducts).where(inArray(modelProducts.modelId, ids)),
  ]);
  const skusOf = new Map<string, Set<string>>();
  for (const row of skus) {
    const set = skusOf.get(String(row.modelId)) ?? new Set<string>();
    set.add(String(row.productId));
    skusOf.set(String(row.modelId), set);
  }
  const found = new Map<string, Set<string>>();
  for (const row of listed) {
    const set = found.get(String(row.modelId)) ?? new Set<string>();
    if (!skusOf.get(String(row.modelId))?.has(String(row.productId))) set.add(String(row.productId));
    found.set(String(row.modelId), set);
  }
  // One read of the links of every listed SKU, then each model's other ends among the live products.
  const allSkus = [...new Set(skus.map((row) => String(row.productId)))];
  const links = allSkus.length
    ? await executor
        .select({ productId: productRelations.productId, relatedProductId: productRelations.relatedProductId })
        .from(productRelations)
        .where(
          and(
            eq(productRelations.status, "active"),
            eq(productRelations.kind, "compatible_with"),
            or(inArray(productRelations.productId, allSkus), inArray(productRelations.relatedProductId, allSkus)),
          ),
        )
    : [];
  const candidates = new Map<string, Set<string>>();
  for (const [modelId, deviceIds] of skusOf) {
    for (const link of links) {
      const other = otherEnd({ productId: String(link.productId), relatedProductId: String(link.relatedProductId) }, deviceIds);
      if (!other) continue;
      const set = candidates.get(modelId) ?? new Set<string>();
      set.add(other);
      candidates.set(modelId, set);
    }
  }
  const everyCandidate = [...new Set([...candidates.values()].flatMap((set) => [...set]))];
  const live = everyCandidate.length
    ? new Set(
        (
          await executor
            .select({ id: products._id })
            .from(products)
            .where(and(inArray(products._id, everyCandidate), eq(products.status, "active"), sql`true`))
        ).map((row) => String(row.id)),
      )
    : new Set<string>();
  for (const [modelId, set] of candidates) {
    const mine = found.get(modelId) ?? new Set<string>();
    for (const id of set) if (live.has(id)) mine.add(id);
    found.set(modelId, mine);
  }
  for (const [modelId, set] of found) if (set.size > 0) counts.set(modelId, set.size);
  return counts;
}
