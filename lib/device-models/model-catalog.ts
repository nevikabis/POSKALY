import { and, eq, exists, ilike, inArray, or, sql, type SQL } from "drizzle-orm";
import { db } from "@/lib/pg/client";
import { deviceModels, modelAccessories, modelProducts, products } from "@/lib/pg/schema";
import { escapeLike } from "@/lib/catalog/db-helpers";
import { modelsOn } from "./device-models";
import { modelAccessoryCounts } from "@/lib/electronics/device-accessories";

/**
 * BT T2 Electronics (D-770): the till catalogue's products with their model (`POSProduct.model`: its name and how many
 * active accessories fit it), while Settings → Inventory "Models" is on, so the card menu offers "Accessories" for a device
 * that has some, and the offline search finds a device by its model's name. One read of the listed ids (and of the switch
 * when one of them has a model).
 */
export async function withModels<T extends { _id: string; model?: { id: string; name: string; accessories: number } }>(items: T[]): Promise<T[]> {
  if (items.length === 0) return items;
  const ids = [...new Set(items.map((item) => item._id))];
  const rows = await db
    .select({
      productId: modelProducts.productId,
      id: deviceModels._id,
      name: deviceModels.name,
      accessories: sql<number>`(select count(*)::int from ${modelAccessories} inner join ${products} on ${products._id} = ${modelAccessories.productId} where ${modelAccessories.modelId} = ${deviceModels._id} and ${products.status} = 'active')`,
    })
    .from(modelProducts)
    .innerJoin(deviceModels, eq(deviceModels._id, modelProducts.modelId))
    .where(and(inArray(modelProducts.productId, ids), eq(deviceModels.status, "active")));
  // The switch is read only when some listed product has a model.
  if (rows.length === 0 || !(await modelsOn())) return items;
  // BT E2 (D-749): accessories linked on a SKU's page (D-774's compatible_with) count for the model too.
  const counts = await modelAccessoryCounts(rows.map((row) => String(row.id)));
  const byProduct = new Map(rows.map((row) => [String(row.productId), { id: row.id, name: row.name, accessories: Math.max(Number(row.accessories), counts.get(String(row.id)) ?? 0) }]));
  return items.map((item) => {
    const model = byProduct.get(item._id);
    return model ? { ...item, model } : item;
  });
}

/**
 * The till search's condition (online): the product is sold as an active model whose name or code holds the typed word
 * ("a15", "SM-A155"). The offline search matches the model's name the catalogue carries.
 */
export function modelMatches(productId: SQL | typeof products._id, search: string): SQL {
  const like = `%${escapeLike(search.trim())}%`;
  return exists(
    db
      .select({ one: sql`1` })
      .from(modelProducts)
      .innerJoin(deviceModels, eq(deviceModels._id, modelProducts.modelId))
      .where(and(eq(modelProducts.productId, productId), eq(deviceModels.status, "active"), or(ilike(deviceModels.name, like), ilike(deviceModels.code, like)))),
  );
}
