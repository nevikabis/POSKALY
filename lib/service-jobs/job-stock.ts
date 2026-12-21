import { and, eq, inArray, sql } from "drizzle-orm";
import { jobLines, serviceJobs, stockLevels } from "@/lib/pg/schema";
import type { Executor, Tx } from "@/lib/pg/transaction";
import { readStockProducts } from "@/lib/inventory/stock-db";
import { releaseStock, reserveStock } from "@/lib/inventory/stock-ledger-reservations";
import { stockLocationOf } from "@/lib/locations/stock-source";
import { productTracksStock } from "@/lib/products/stock-policy";
import { qty6 } from "./job-rules";

/**
 * CG3 W3-T5 (F8.2, SV16 Work tab): a job's parts are held on stock while the work goes on (`available = on_hand - reserved`),
 * never moved: the parts leave stock once, when the job is handed over (job-handover.ts, through the sale and the single
 * stock writer). This file decides how many units to hold and never writes `stock_levels` itself (the inventory writer's
 * `reserveStock` / `releaseStock` do). Holds are per item at the branch's stock location, the same product on two lines
 * held once for the sum.
 */
export const JOB_HOLDER_KIND = "service_job" as const;
export const jobHolder = (jobId: string) => ({ holderKind: JOB_HOLDER_KIND, holderId: jobId });

const keyOf = (line: { productId: string; variantId: string | null }) => `${line.productId}|${line.variantId ?? ""}`;

export interface PartStock {
  /** Per item: units this job holds. */
  held: Map<string, number>;
  /** Items that hold no stock (a service, Track stock off). */
  untracked: Set<string>;
}

/** What the job holds now, per item. */
export async function heldFor(executor: Executor, jobIds: readonly string[]): Promise<Map<string, Map<string, number>>> {
  const out = new Map<string, Map<string, number>>();
  if (jobIds.length === 0) return out;
  // BT port wave 4: the parts a job holds are not read back yet (wave 2's reservations now hold them: a follow-up reads them here).
  const rows: Array<{ holderId: string; productId: string; variantId: string | null; qty: number }> = [];
  for (const row of rows) {
    const perJob = out.get(row.holderId) ?? new Map<string, number>();
    perJob.set(keyOf(row), qty6((perJob.get(keyOf(row)) ?? 0) + row.qty));
    out.set(row.holderId, perJob);
  }
  return out;
}

/** Per item: how many of the part lines' units are held, and which items hold no stock. */
export async function partStockOf(executor: Executor, jobId: string, parts: readonly { productId: string | null; variantId: string | null }[]): Promise<PartStock> {
  const held = (await heldFor(executor, [jobId])).get(jobId) ?? new Map<string, number>();
  const ids = [...new Set(parts.map((part) => part.productId).filter((id): id is string => !!id))];
  const products = ids.length ? await readStockProducts(executor, { ids }) : new Map();
  const untracked = new Set<string>();
  for (const part of parts) if (part.productId && !productTracksStock(products.get(part.productId))) untracked.add(keyOf({ productId: part.productId, variantId: part.variantId }));
  return { held, untracked };
}

/**
 * Holds again what the job's part lines need, in the caller's transaction: lets go of the job's holds, then holds for each
 * tracked item what the branch can promise (on hand less everyone else's holds), up to the units asked. A line short of stock
 * holds what there is; the Work tab shows "Short n". A job that is finished holds nothing.
 */
export async function syncJobHolds(tx: Tx, jobId: string): Promise<void> {
  const [job] = await tx.select({ stage: serviceJobs.stage, locationId: serviceJobs.locationId }).from(serviceJobs).where(eq(serviceJobs._id, jobId)).limit(1);
  if (!job) return;
  await releaseStock({ ...jobHolder(jobId), tx });
  if (job.stage === "collected" || job.stage === "cancelled") return;
  const lines = await tx.select().from(jobLines).where(and(eq(jobLines.jobId, jobId), eq(jobLines.kind, "part")));
  const asked = new Map<string, { productId: string; variantId: string | null; qty: number }>();
  for (const line of lines) {
    if (!line.productId) continue;
    const key = keyOf({ productId: line.productId, variantId: line.variantId ?? null });
    const entry = asked.get(key) ?? { productId: line.productId, variantId: line.variantId ?? null, qty: 0 };
    entry.qty = qty6(entry.qty + line.qty);
    asked.set(key, entry);
  }
  if (asked.size === 0) return;
  const stockAt = await stockLocationOf(job.locationId, tx);
  const products = await readStockProducts(tx, { ids: [...new Set([...asked.values()].map((item) => item.productId))] });
  const levels = await tx
    .select({ productId: stockLevels.productId, variantId: stockLevels.variantId, onHand: stockLevels.onHand, reserved: sql<number>`0`.mapWith(Number) })
    .from(stockLevels)
    .where(and(eq(stockLevels.locationId, stockAt), inArray(stockLevels.productId, [...new Set([...asked.values()].map((item) => item.productId))])));
  const levelOf = new Map(levels.map((level) => [keyOf({ productId: level.productId, variantId: level.variantId ?? null }), level]));
  const hold: Array<{ productId: string; variantId: string | null; locationId: string; qty: number }> = [];
  for (const [key, item] of asked) {
    if (!productTracksStock(products.get(item.productId))) continue;
    const level = levelOf.get(key);
    const available = level ? level.onHand - level.reserved : 0;
    const units = qty6(Math.min(item.qty, Math.max(0, available)));
    if (units > 0) hold.push({ productId: item.productId, variantId: item.variantId, locationId: stockAt, qty: units });
  }
  if (hold.length > 0) await reserveStock(hold, { ...jobHolder(jobId), tx });
}

export async function releaseJobHolds(tx: Tx, jobId: string): Promise<void> {
  await releaseStock({ ...jobHolder(jobId), tx });
}
