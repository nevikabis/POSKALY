import { and, asc, eq, gt, inArray, sql } from "drizzle-orm";
import { db } from "@/lib/pg/client";
import { locations, medicineProfiles, products, stockBatches, stockLevels } from "@/lib/pg/schema";
import type { Executor } from "@/lib/pg/transaction";
import { COLD_STORAGE, type ColdStorage, type DosageForm } from "@/lib/pg/vocab/products/medicines";
import { NotFoundError } from "../api/errors";
import { businessDay, resolveTimeZone } from "../dates/business-time";
import { isValidId } from "../ids";
import { shownBatchNumber } from "../inventory/batch-number";
import { getSettingsLean } from "../settings/settings-store";
import { medicineSummaries } from "./medicine-profiles";

/**
 * BT T3 Pharmacy (D-759): the branch's fridge list, what must be kept cold there: every active stock product whose medicine
 * is kept refrigerated (2–8 °C) or frozen, the fridge's first, then by name; its units on hand at the branch, and each batch
 * there that still has some with its expiry (soonest first, expired ones said), so the pharmacist checks the fridge
 * against it and prints it for the fridge door. A product with none on hand stays on the list (the fridge's empty slot).
 */

export interface FridgeBatch {
  /** Blank for a batch known only by its expiry. */
  number: string;
  expiry: string | null;
  onHand: number;
  /** Past its expiry on the business's today. */
  expired: boolean;
}

export interface FridgeItem {
  productId: string;
  name: string;
  sku: string | null;
  label: string;
  dosageForm: DosageForm | null;
  storage: ColdStorage;
  prescriptionRequired: boolean;
  controlled: boolean;
  highRisk: boolean;
  onHand: number;
  batches: FridgeBatch[];
  /** Units on hand no batch holds (from before batches were tracked, or not tracked). */
  withoutBatch: number;
}

export interface FridgeList {
  location: { id: string; name: string };
  /** The business's day the list is for. */
  today: string;
  products: FridgeItem[];
}

const round = (value: number) => Math.round(value * 1e6) / 1e6;

export async function fridgeList(locationId: string, executor: Executor = db): Promise<FridgeList> {
  const id = String(locationId ?? "").toLowerCase();
  if (!isValidId(id)) throw new NotFoundError("Branch");
  const [location] = await executor
    .select({ _id: locations._id, name: locations.name })
    .from(locations)
    .where(and(eq(locations._id, id), eq(locations.isActive, true), eq(locations.stocksInventory, true)))
    .limit(1);
  if (!location) throw new NotFoundError("Branch");
  const settings = await getSettingsLean();
  const today = businessDay(new Date(), resolveTimeZone(settings.general?.timezone));

  const cold = await executor
    .select({ productId: products._id, name: products.name, sku: products.sku, storage: medicineProfiles.storage })
    .from(medicineProfiles)
    .innerJoin(products, eq(products._id, medicineProfiles.productId))
    .where(and(inArray(medicineProfiles.storage, [...COLD_STORAGE]), eq(products.status, "active"), eq(products.kind, "stock")));
  if (cold.length === 0) return { location: { id: location._id, name: location.name }, today, products: [] };
  const ids = cold.map((row) => row.productId);

  const [summaries, levels, batches] = await Promise.all([
    medicineSummaries(ids, executor),
    executor
      .select({ productId: stockLevels.productId, onHand: sql<string>`sum(${stockLevels.onHand})` })
      .from(stockLevels)
      .where(and(inArray(stockLevels.productId, ids), eq(stockLevels.locationId, location._id)))
      .groupBy(stockLevels.productId),
    executor
      .select({ productId: stockBatches.productId, number: stockBatches.number, expiry: stockBatches.expiry, onHand: stockBatches.onHand })
      .from(stockBatches)
      .where(and(inArray(stockBatches.productId, ids), eq(stockBatches.locationId, location._id), gt(stockBatches.onHand, 0)))
      .orderBy(sql`${stockBatches.expiry} asc nulls last`, asc(stockBatches.number)),
  ]);
  const onHandOf = new Map(levels.map((level) => [level.productId, round(Number(level.onHand))]));

  const items = cold.map((row): FridgeItem => {
    const summary = summaries.get(row.productId);
    const own = batches
      .filter((batch) => batch.productId === row.productId)
      .map((batch) => ({
        number: shownBatchNumber(batch.number, batch.expiry),
        expiry: batch.expiry,
        onHand: round(Number(batch.onHand)),
        expired: batch.expiry !== null && batch.expiry < today,
      }));
    const onHand = onHandOf.get(row.productId) ?? 0;
    return {
      productId: row.productId,
      name: row.name,
      sku: row.sku ?? null,
      label: summary?.label ?? "",
      dosageForm: summary?.dosageForm ?? null,
      storage: row.storage as ColdStorage,
      prescriptionRequired: summary?.prescriptionRequired === true,
      controlled: summary?.controlled === true,
      highRisk: summary?.highRisk === true,
      onHand,
      batches: own,
      withoutBatch: Math.max(0, round(onHand - own.reduce((sum, batch) => sum + batch.onHand, 0))),
    };
  });
  const order: Record<ColdStorage, number> = { refrigerated: 0, frozen: 1 };
  items.sort((a, b) => order[a.storage] - order[b.storage] || a.name.localeCompare(b.name) || a.productId.localeCompare(b.productId));
  return { location: { id: location._id, name: location.name }, today, products: items };
}

/** BT T3 (D-759): the medicine lines of the given products (receiving's cold-chain mark and badges); none for a non-medicine. */
export async function medicineMarksOf(productIds: readonly string[], executor: Executor = db) {
  const summaries = await medicineSummaries(productIds.slice(0, 200), executor);
  return { medicines: [...summaries.entries()].map(([productId, summary]) => ({ productId, ...summary })) };
}
