import "server-only";

import { inArray, sql } from "drizzle-orm";
import { ValidationError } from "@/lib/api/errors";
import { isValidQuantity } from "@/lib/catalog/unit-rules";
import { isValidId, newId } from "@/lib/ids";
import { ExpiredStockError, InsufficientStockError, StockKeyReusedError, type ExpiredStockLine } from "@/lib/inventory/stock-errors";
import { actorOf, atItems, readLocations, readStockProducts, retryOnUnique, type StockProductRow } from "@/lib/inventory/stock-db";
import { allocateBatches, readBatches, writeBatches, type BatchPortion } from "@/lib/inventory/stock-ledger-batches";
import { businessDay } from "@/lib/dates/business-time";
import { runStockAftermath } from "@/lib/inventory/low-stock";
import { mayGoNegative } from "@/lib/inventory/negative-stock";
import { MAX_STOCK_LINES, levelKey, prepareStockLines, type PreparedStockLine } from "@/lib/inventory/stock-lines";
import { isKnownCost, movingAverageCost, roundQuantity } from "@/lib/inventory/stock-math";
import type {
  AppliedStockLine,
  ApplyStockOptions,
  SkippedStockLine,
  StockLedgerResult,
  StockLineInput,
  StockShortage,
} from "@/lib/inventory/stock-types";
import { stockLevels, stockMovements, type StockBatchPortion } from "@/lib/pg/schema";
import { inStockTransaction as inLedgerTransaction, TransactionRetryError, type Tx } from "@/lib/pg/transaction";
import { incrementProductStockCaches, type StockCacheDelta } from "@/lib/products/product-stock-cache";
import { productTracksStock } from "@/lib/products/stock-policy";
import { normalizeInventorySettings, type InventorySettings } from "@/lib/settings/sections/inventory";
import { normalizePosSettings, type PosSettings } from "@/lib/settings/sections/pos";
import { getSettingsLean } from "@/lib/settings/settings-store";

/**
 * THE stock writer (PLAN §4.4, the "ONE stock-adjust" rule). A sale, a goods
 * receipt, an adjustment, a transfer, a count, an opening import: each builds
 * movement lines and calls `applyStockMovements`. Nothing else writes
 * `stock_levels` or `stock_movements`; `tests/stock-ledger-single-writer.test.ts`
 * fails on any other writer.
 *
 * One call, one transaction (lib/pg/transaction.ts, REPEATABLE READ):
 *
 *  1. The key. Each line is stored under `<key>:<line ref>`; a call whose keys
 *     are already in the ledger returns the first call's result and changes
 *     nothing (replay-safe). The same key with different lines is refused.
 *  2. The levels the lines move are read once, inside the transaction, and
 *     locked as they are read, in a fixed order; the lines are worked through
 *     them in a fixed order: `onHand` by the signed quantity, and on an
 *     inbound line with a known cost the moving weighted average (D-E7,
 *     `movingAverageCost`). An outbound line is refused when its level holds
 *     less than it takes (`onHand >= quantity`), unless the negative-stock
 *     policy lets it go below zero (`lib/inventory/negative-stock.ts`, D-E8).
 *  3. Each level is written once, pinned to the figure the transaction read
 *     (G8: one statement for every level, not one per line). Concurrent
 *     decrements of one level therefore never both succeed on the same last
 *     unit: the second waits for the first's lock, finds the row changed
 *     since its snapshot, and its transaction runs again on the first one's
 *     figure.
 *  4. The movements are inserted with the figures the level held right after,
 *     and the products' cached stock fields move by the same deltas in the
 *     same transaction (`incrementProductStockCaches`), so a list never shows
 *     a number the ledger does not hold.
 *
 * After the commit (`result.afterCommit()`), the low-stock and oversold alerts
 * go out. A caller that passes its own `tx` calls it after its own commit;
 * without one the ledger opens the transaction and runs it itself.
 *
 * Lines for a product that holds no stock (a service, a gift card, Track
 * stock off) are skipped and reported in `result.skipped`: a cart can pass
 * every line without sorting them first.
 */

/**
 * A level as one call works it: the figures its transaction read, then each
 * line's in turn. G8: the levels a call moves are read once and written once
 * each — one round trip for the read and one for the writes, however many
 * lines.
 */
interface LevelState {
  /** Absent for a level this call creates. */
  _id?: string;
  /** The on-hand figure the transaction read; the write is pinned to it. */
  readOnHand?: number;
  onHand: number;
  avgCost: number | null;
  lastMovementAt?: Date;
  moved: boolean;
}

/**
 * The levels these lines move, as this transaction reads them, by `levelKey`:
 * locked in id order, so two calls moving the same levels queue instead of
 * deadlocking.
 */
async function readLevels(lines: readonly PreparedStockLine[], tx: Tx): Promise<Map<string, LevelState>> {
  const levels = new Map<string, LevelState>();
  if (lines.length === 0) return levels;
  const rows = await tx
    .select({
      _id: stockLevels._id,
      productId: stockLevels.productId,
      variantId: stockLevels.variantId,
      locationId: stockLevels.locationId,
      onHand: stockLevels.onHand,
      avgCost: stockLevels.avgCost,
      lastMovementAt: stockLevels.lastMovementAt,
    })
    .from(stockLevels)
    .where(atItems(stockLevels, lines.map(levelKey)))
    .orderBy(stockLevels._id)
    .for("update");
  for (const row of rows) {
    levels.set(levelKey(row), {
      _id: row._id,
      readOnHand: row.onHand,
      onHand: row.onHand,
      avgCost: isKnownCost(row.avgCost) ? row.avgCost : null,
      ...(row.lastMovementAt ? { lastMovementAt: row.lastMovementAt } : {}),
      moved: false,
    });
  }
  return levels;
}

/**
 * Writes every level the call moved, once: the existing ones in one
 * statement, pinned to the figure the transaction read (a write that matches
 * nothing is a lost race, run again), then the new ones in another. A new
 * level a concurrent call created first is a duplicate key, run again too.
 */
async function writeLevels(levels: ReadonlyMap<string, LevelState>, tx: Tx): Promise<void> {
  const now = new Date();
  const moved = [...levels].filter(([, level]) => level.moved).sort(([left], [right]) => (left < right ? -1 : left > right ? 1 : 0));
  const existing = moved.filter(([, level]) => level._id);
  const created = moved.filter(([, level]) => !level._id);

  if (existing.length > 0) {
    const values = sql.join(
      existing.map(
        ([, level]) =>
          sql`(${level._id}::varchar, ${level.readOnHand ?? 0}::numeric, ${level.onHand}::numeric, ${level.avgCost}::numeric,
            ${level.lastMovementAt?.toISOString() ?? null}::timestamptz)`,
      ),
      sql`, `,
    );
    const written = await tx.execute<{ id: string }>(sql`
      update ${stockLevels} as l
      set on_hand = v.on_hand, avg_cost = v.avg_cost, last_movement_at = v.last_movement_at, updated_at = ${now.toISOString()}::timestamptz
      from (values ${values}) as v(id, read_on_hand, on_hand, avg_cost, last_movement_at)
      where l.id = v.id and l.on_hand = v.read_on_hand
      returning l.id`);
    if (written.rows.length !== existing.length) {
      throw new TransactionRetryError("A stock level changed between the ledger's read and its write");
    }
  }
  if (created.length > 0) {
    try {
      await tx.insert(stockLevels).values(
        created.map(([key, level]) => {
          const [productId, variantId, locationId] = key.split("|") as [string, string, string];
          return {
            _id: newId(),
            productId,
            variantId: variantId || null,
            locationId,
            onHand: level.onHand,
            avgCost: level.avgCost,
            reorderLevel: null,
            lastMovementAt: level.lastMovementAt ?? null,
            createdAt: now,
            updatedAt: now,
          };
        }),
      );
    } catch (error) {
      retryOnUnique(error, "The stock ledger lost a race and is trying again");
    }
  }
}

function lineProblem(line: PreparedStockLine, message: string): never {
  throw new ValidationError({ [`lines.${line.index}`]: [message] });
}

function checkVariant(line: PreparedStockLine, product: StockProductRow): void {
  const variants = product.variants;
  if (variants.length === 0) {
    if (line.variantId) lineProblem(line, "This product has no variants");
    return;
  }
  if (!line.variantId) lineProblem(line, "Name the variant: this product has variants");
  if (!variants.some((variant) => variant._id === line.variantId)) lineProblem(line, "Unknown variant");
}

type StoredMovement = Pick<
  typeof stockMovements.$inferSelect,
  "_id" | "key" | "productId" | "variantId" | "locationId" | "kind" | "qty" | "qtyAfter" | "unitCost" | "avgCostAfter" | "oversold" | "batches"
>;

/** Rebuilds the first call's result from the rows it left. */
function replayedLines(prepared: readonly PreparedStockLine[], stored: readonly StoredMovement[]) {
  const byKey = new Map(stored.map((movement) => [movement.key, movement]));
  const lines: AppliedStockLine[] = [];
  const missing: PreparedStockLine[] = [];

  for (const line of prepared) {
    const movement = byKey.get(line.movementKey);
    if (!movement) {
      missing.push(line);
      continue;
    }
    const sameRequest =
      movement.productId === line.productId &&
      (movement.variantId ?? null) === line.variantId &&
      movement.locationId === line.locationId &&
      movement.kind === line.kind &&
      roundQuantity(movement.qty) === line.qty;
    if (!sameRequest) throw new StockKeyReusedError(line.movementKey);
    lines.push({
      index: line.index,
      movementId: movement._id,
      key: movement.key,
      productId: line.productId,
      variantId: line.variantId,
      locationId: line.locationId,
      kind: movement.kind,
      qty: movement.qty,
      qtyAfter: movement.qtyAfter,
      ...(isKnownCost(movement.unitCost) ? { unitCost: movement.unitCost } : {}),
      ...(isKnownCost(movement.avgCostAfter) ? { avgCostAfter: movement.avgCostAfter } : {}),
      oversold: movement.oversold === true,
      ...(movement.batches && movement.batches.length > 0
        ? {
            batches: movement.batches.map((portion) => ({
              number: portion.number,
              expiry: portion.expiry ?? null,
              ...(portion.manufactured ? { manufactured: portion.manufactured } : {}),
              qty: portion.qty,
            })),
          }
        : {}),
    });
  }
  return { lines, missing };
}

function noop(): Promise<void> {
  return Promise.resolve();
}

async function applyInTransaction(
  prepared: readonly PreparedStockLine[],
  options: ApplyStockOptions,
  settings: { inventory: InventorySettings; pos: PosSettings; today: string },
  tx: Tx,
): Promise<StockLedgerResult> {
  // 1. Replay: the keys are in the ledger already.
  const keys = prepared.map((line) => line.movementKey);
  const stored = await tx
    .select({
      _id: stockMovements._id,
      key: stockMovements.key,
      productId: stockMovements.productId,
      variantId: stockMovements.variantId,
      locationId: stockMovements.locationId,
      kind: stockMovements.kind,
      qty: stockMovements.qty,
      qtyAfter: stockMovements.qtyAfter,
      unitCost: stockMovements.unitCost,
      avgCostAfter: stockMovements.avgCostAfter,
      oversold: stockMovements.oversold,
      batches: stockMovements.batches,
    })
    .from(stockMovements)
    .where(inArray(stockMovements.key, keys));
  if (stored.length > 0) {
    const { lines, missing } = replayedLines(prepared, stored);
    const skipped: SkippedStockLine[] = [];
    if (missing.length > 0) {
      // A line without a movement is fine only when its product holds no stock.
      const products = await readStockProducts(tx, { ids: missing.map((line) => line.productId) });
      for (const line of missing) {
        const product = products.get(line.productId);
        if (product && productTracksStock(product)) throw new StockKeyReusedError(line.movementKey);
        skipped.push({ index: line.index, productId: line.productId, reason: "untracked" });
      }
    }
    return { key: options.key, replayed: true, lines: lines.sort((a, b) => a.index - b.index), skipped, afterCommit: noop };
  }

  // 2. What the lines point at.
  const products = await readStockProducts(tx, { ids: prepared.map((line) => line.productId) });
  const locations = await readLocations(tx, prepared.map((line) => line.locationId));

  const skipped: SkippedStockLine[] = [];
  const tracked: PreparedStockLine[] = [];
  for (const line of prepared) {
    const product = products.get(line.productId);
    if (!product) lineProblem(line, "Unknown product");
    checkVariant(line, product);
    if (!productTracksStock(product)) {
      skipped.push({ index: line.index, productId: line.productId, reason: "untracked" });
      continue;
    }
    const location = locations.get(line.locationId);
    if (!location) lineProblem(line, "Unknown branch");
    if (location.stocksInventory === false) lineProblem(line, "This branch does not hold stock");
    const decimals = product.unit?.decimals ?? 0;
    if (!isValidQuantity(Math.abs(line.qty), decimals)) {
      lineProblem(line, decimals === 0 ? "This product is counted in whole units" : `This unit allows up to ${decimals} decimals`);
    }
    // A batch is made by the day it arrives: never on a day still to come.
    if (line.qty > 0 && line.batches?.some((portion) => portion.manufactured && portion.manufactured > settings.today)) {
      lineProblem(line, "The manufacture date cannot be in the future");
    }
    tracked.push(line);
  }

  // 3. Work the lines through the levels as read, in a fixed order: each
  // outbound line that may not go below zero is checked against what its level
  // holds at that point (earlier lines of the call included), each inbound one
  // at a known cost moves the average (`movingAverageCost`, D-E7).
  const ordered = [...tracked].sort((a, b) => {
    const left = levelKey(a);
    const right = levelKey(b);
    return left < right ? -1 : left > right ? 1 : a.index - b.index;
  });
  const applied: AppliedStockLine[] = [];
  const rows: Array<typeof stockMovements.$inferInsert> = [];
  const shortages: StockShortage[] = [];
  const channel = options.channel ?? "backoffice";
  const levels = await readLevels(ordered, tx);
  // G11: the batches of the items kept by batch, worked through beside their levels.
  const batchLines = ordered.filter((line) => products.get(line.productId)?.trackBatches === true);
  const batchBook = await readBatches(batchLines, tx);
  const expired: ExpiredStockLine[] = [];
  const actor = options.actor && (options.actor.userId || options.actor.name) ? actorOf(options.actor, isValidId) : null;
  const now = new Date();

  for (const line of ordered) {
    const product = products.get(line.productId) as StockProductRow;
    const allowNegative =
      line.qty < 0 &&
      mayGoNegative({
        channel,
        allowOversell: line.allowOversell || options.allowOversell === true,
        productAllowsNegative: product.allowNegative === true,
        pos: settings.pos,
        inventory: settings.inventory,
      });
    const guarded = line.qty < 0 && !allowNegative;

    // A level the branch has never held reads as 0: a guarded line finds it short, any other creates it.
    const key = levelKey(line);
    const level = levels.get(key) ?? { onHand: 0, avgCost: null, moved: false };
    if (guarded && !(level.onHand >= -line.qty)) {
      shortages.push({
        index: line.index,
        productId: line.productId,
        variantId: line.variantId,
        locationId: line.locationId,
        requested: -line.qty,
        available: Math.max(0, level.onHand),
      });
      continue;
    }
    let portions: BatchPortion[] = [];
    if (product.trackBatches === true) {
      const allocation = allocateBatches({
        qty: line.qty,
        kind: line.kind,
        levelBefore: level.onHand,
        batches: batchBook.get(key) ?? new Map(),
        named: line.batches,
        namedOnly: line.batchesOnly,
        allowExpired: line.allowExpired,
        today: settings.today,
        unitCost: line.unitCost,
        at: line.at,
      });
      if (allocation.expiredShort > 0) {
        expired.push({
          index: line.index,
          productId: line.productId,
          variantId: line.variantId,
          locationId: line.locationId,
          expiredQty: allocation.expiredShort,
          batches: allocation.expiredBatches,
        });
        continue;
      }
      portions = allocation.portions;
    }
    if (line.qty > 0 && isKnownCost(line.unitCost)) {
      level.avgCost = movingAverageCost({ onHand: level.onHand, avgCost: level.avgCost, qty: line.qty, unitCost: line.unitCost });
    }
    level.onHand = roundQuantity(level.onHand + line.qty);
    if (!level.lastMovementAt || line.at > level.lastMovementAt) level.lastMovementAt = line.at;
    level.moved = true;
    levels.set(key, level);
    const after = { onHand: level.onHand, avgCost: level.avgCost };

    const unitCost = isKnownCost(line.unitCost) ? line.unitCost : isKnownCost(after.avgCost) ? after.avgCost : undefined;
    const oversold = line.qty < 0 && after.onHand < 0;
    const _id = newId();
    applied.push({
      index: line.index,
      movementId: _id,
      key: line.movementKey,
      productId: line.productId,
      variantId: line.variantId,
      locationId: line.locationId,
      kind: line.kind,
      qty: line.qty,
      qtyAfter: after.onHand,
      ...(unitCost !== undefined ? { unitCost } : {}),
      ...(isKnownCost(after.avgCost) ? { avgCostAfter: after.avgCost } : {}),
      oversold,
      ...(portions.length > 0 ? { batches: portions } : {}),
    });
    const source = line.source;
    rows.push({
      _id,
      key: line.movementKey,
      at: line.at,
      kind: line.kind,
      productId: line.productId,
      variantId: line.variantId,
      locationId: line.locationId,
      qty: line.qty,
      unitCost: unitCost ?? null,
      qtyAfter: after.onHand,
      avgCostAfter: isKnownCost(after.avgCost) ? after.avgCost : null,
      oversold,
      sourceKind: source?.kind ?? null,
      sourceId: source && isValidId(source.id) ? source.id.toLowerCase() : null,
      sourceNumber: source?.number?.trim() || null,
      actorUserId: actor?.userId ?? null,
      actorName: actor?.name ?? null,
      reason: line.reason ?? null,
      batches: portions.length > 0 ? (portions satisfies StockBatchPortion[]) : null,
      createdAt: now,
    });
  }

  if (shortages.length > 0) throw new InsufficientStockError(shortages.sort((a, b) => a.index - b.index));
  if (expired.length > 0) throw new ExpiredStockError(expired.sort((a, b) => a.index - b.index));

  // 4. The levels, the batches, the ledger rows, then the product caches: a statement each, whatever the call's size.
  if (rows.length > 0) {
    await writeLevels(levels, tx);
    if (batchLines.length > 0) {
      let written: boolean;
      try {
        written = await writeBatches(batchBook, tx);
      } catch (error) {
        retryOnUnique(error, "The stock ledger lost a race and is trying again");
      }
      if (!written) throw new TransactionRetryError("A stock batch changed between the ledger's read and its write");
    }
    try {
      await tx.insert(stockMovements).values(rows);
    } catch (error) {
      retryOnUnique(error, "The stock ledger lost a race and is trying again");
    }

    const deltas = new Map<string, StockCacheDelta[]>();
    for (const line of applied) {
      const list = deltas.get(line.productId) ?? [];
      list.push({ variantId: line.variantId, delta: line.qty });
      deltas.set(line.productId, list);
    }
    await incrementProductStockCaches(deltas, tx);
  }

  const lines = applied.sort((a, b) => a.index - b.index);
  let aftermath: Promise<void> | null = null;
  return {
    key: options.key,
    replayed: false,
    lines,
    skipped,
    afterCommit: () => {
      aftermath ??= runStockAftermath(lines);
      return aftermath;
    },
  };
}

/**
 * Applies signed stock movements, all or nothing. See the module comment for
 * the rules; the short version for a caller:
 *
 * ```ts
 * const result = await applyStockMovements(
 *   [{ productId, variantId, locationId, qty: -2, kind: "sale", ref: line.id,
 *      source: { kind: "sale", id: sale.id, number: sale.number } }],
 *   { key: `sale:${clientRequestId}`, actor: { userId: operator.id }, channel: "pos", tx },
 * );
 * // result.lines[i].unitCost is the sale line's COGS snapshot
 * await result.afterCommit(); // after YOUR commit, when you passed a tx
 * ```
 *
 * Throws `InsufficientStockError` (409) when a guarded line finds too little,
 * `StockKeyReusedError` (409) when the key was used for other lines, and
 * `ValidationError` (400) for a malformed line.
 */
export async function applyStockMovements(
  lines: readonly StockLineInput[],
  options: ApplyStockOptions,
): Promise<StockLedgerResult> {
  const prepared = prepareStockLines(lines, options);

  const raw = await getSettingsLean();
  const settings = {
    inventory: normalizeInventorySettings(raw.inventory),
    pos: normalizePosSettings(raw.pos),
    // G11: expired means before this business day.
    today: businessDay(new Date(), raw.general?.timezone || "UTC"),
  };

  if (options.tx) {
    return applyInTransaction(prepared, options, settings, options.tx);
  }
  const result = await inLedgerTransaction("stock.apply", (tx) => applyInTransaction(prepared, options, settings, tx));
  await result.afterCommit();
  return result;
}

/**
 * `applyStockMovements` for a document with more lines than one call holds
 * (`MAX_STOCK_LINES`): a full count's variance may name thousands of items
 * (G1: a count with 501 differing lines could never be approved). The lines
 * go in slices under the same key, inside the caller's transaction, so they
 * still land all or nothing. Every line keeps its own movement key
 * (`<key>:<line ref>`), which is why the refs must be unique over the whole
 * call, not just within a slice: a ref seen in an earlier slice would read as
 * a replay. One result answers for every slice, its `index` counted over the
 * whole call.
 */
export async function applyStockMovementsInSlices(
  lines: readonly StockLineInput[],
  options: ApplyStockOptions & { tx: Tx },
): Promise<StockLedgerResult> {
  if (lines.length <= MAX_STOCK_LINES) return applyStockMovements(lines, options);

  // A line without a ref is known by its position: over the whole call, not within its slice.
  const referenced = lines.map((line, index) => (line.ref === undefined ? { ...line, ref: String(index) } : line));
  const refs = new Set<string>();
  referenced.forEach((line, index) => {
    const ref = String(line.ref).trim();
    if (refs.has(ref)) throw new ValidationError({ [`lines.${index}.ref`]: ["Two lines share a reference"] });
    refs.add(ref);
  });

  const results: StockLedgerResult[] = [];
  for (let start = 0; start < referenced.length; start += MAX_STOCK_LINES) {
    results.push(await applyStockMovements(referenced.slice(start, start + MAX_STOCK_LINES), options));
  }
  const shifted = <T extends { index: number }>(rows: readonly T[], slice: number) =>
    rows.map((row) => ({ ...row, index: row.index + slice * MAX_STOCK_LINES }));
  return {
    key: options.key,
    replayed: results.every((result) => result.replayed),
    lines: results.flatMap((result, slice) => shifted(result.lines, slice)),
    skipped: results.flatMap((result, slice) => shifted(result.skipped, slice)),
    afterCommit: async () => {
      for (const result of results) await result.afterCommit();
    },
  };
}

export { InsufficientStockError, StockKeyReusedError } from "@/lib/inventory/stock-errors";
export { isAvailable, purchasableQuantity, onHandOf } from "@/lib/inventory/stock-availability";
export type {
  AppliedStockLine,
  ApplyStockOptions,
  StockActor,
  StockLedgerResult,
  StockLineInput,
  StockShortage,
  StockSource,
} from "@/lib/inventory/stock-types";
