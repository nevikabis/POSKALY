import "server-only";

import { sql } from "drizzle-orm";
import { newId } from "@/lib/ids";
import { atItems } from "@/lib/inventory/stock-db";
import { isKnownCost, roundCost, roundQuantity } from "@/lib/inventory/stock-math";
import { levelKey, type PreparedStockLine } from "@/lib/inventory/stock-lines";
import { stockBatches } from "@/lib/pg/schema";
import type { Tx } from "@/lib/pg/transaction";

/**
 * G11: the batch layer of the stock ledger, for products with Track batches
 * on. Called only by `applyStockMovements` (lib/inventory/stock-ledger.ts),
 * inside its transaction, after a line has passed the level's own checks:
 * the level stays the truth of how many units a branch holds and at what
 * average cost; this says which batches they are.
 *
 * - An inbound line puts its named batches up by their units (a new batch is
 *   made with the line's expiry and cost — or the portion's own cost, for a
 *   transfer); units it names no batch for land as "no batch" — the level
 *   less its batches. A receipt, an opening or a transfer into a batch that
 *   already holds units weights its cost with theirs.
 * - An outbound line takes from the batches it names first (as far as they
 *   hold), then soonest expiry first (FEFO; no expiry last, then the oldest),
 *   then from "no batch". A sale skips expired batches: when only expired
 *   ones are left to fill it, the line is refused (`expiredShort`), unless
 *   someone allowed it — then they are taken last. Any other outflow (a
 *   write-off, a count, a transfer, a return to a supplier) takes expired
 *   batches first like any other: the oldest stock leaves first.
 * - What is still unfilled after that is oversold units no batch held.
 *
 * Written as the levels are: read once (and locked, in a fixed order),
 * worked through in memory, each batch written once, pinned to the figure
 * read.
 */

/** `manufactured` is there only when the batch has a made day (MFG). */
export type BatchPortion = { number: string; expiry: string | null; manufactured?: string; qty: number };

export interface BatchState {
  _id?: string;
  number: string;
  expiry: string | null;
  /** The day it was made (MFG): set by the first arrival that names one. */
  manufactured?: string | null;
  readOnHand?: number;
  onHand: number;
  unitCost: number | null;
  receivedAt: Date;
  lastMovementAt?: Date;
  moved: boolean;
  /** `unitCost` changed: an existing batch's write sets it too. */
  costMoved?: boolean;
}

/**
 * Kinds that bring a batch new goods at a cost of their own: a receipt, an
 * opening, a transfer. A return to the shelf, a count or an adjustment puts
 * back units the batch already costed, and leaves its cost as it is.
 */
const COSTED_INBOUND = new Set(["purchase_receipt", "opening", "transfer_in"]);

/**
 * A batch's cost after `qty` units at `unitCost` arrive: the units on hand and
 * the new ones, weighted; a batch that held none (or had no cost) takes the
 * new cost.
 */
export function blendBatchCost(batch: Pick<BatchState, "onHand" | "unitCost">, qty: number, unitCost: number): number {
  const held = Math.max(0, batch.onHand);
  if (batch.unitCost === null || held <= 0) return roundCost(unitCost);
  return roundCost((held * batch.unitCost + qty * unitCost) / (held + qty));
}

/** An item's batches at one branch, by number. */
export type ItemBatches = Map<string, BatchState>;

/** FEFO order: soonest expiry first, no expiry last, then the oldest. */
export function fefo(a: Pick<BatchState, "expiry" | "receivedAt" | "number">, b: Pick<BatchState, "expiry" | "receivedAt" | "number">): number {
  if (a.expiry !== b.expiry) {
    if (a.expiry === null) return 1;
    if (b.expiry === null) return -1;
    return a.expiry < b.expiry ? -1 : 1;
  }
  return a.receivedAt.getTime() - b.receivedAt.getTime() || a.number.localeCompare(b.number);
}

export const isExpired = (batch: Pick<BatchState, "expiry">, today: string) => batch.expiry !== null && batch.expiry < today;

/**
 * One line through an item's batches (pure; mutates `batches`). `levelBefore`
 * is the level's on-hand before the line, for the "no batch" units.
 */
export function allocateBatches(input: {
  qty: number;
  kind: string;
  levelBefore: number;
  batches: ItemBatches;
  named?: ReadonlyArray<BatchPortion & { unitCost?: number }>;
  /** Outbound: only the named batches, the rest from "no batch" (a count that found which batch is short). */
  namedOnly?: boolean;
  allowExpired: boolean;
  today: string;
  unitCost?: number;
  at: Date;
}): { portions: BatchPortion[]; expiredShort: number; expiredBatches: Array<{ number: string; expiry: string | null }> } {
  const { batches, at } = input;
  const touch = (batch: BatchState, delta: number) => {
    batch.onHand = roundQuantity(batch.onHand + delta);
    batch.moved = true;
    if (!batch.lastMovementAt || at > batch.lastMovementAt) batch.lastMovementAt = at;
  };
  const portionOf = (batch: BatchState, qty: number): BatchPortion => ({
    number: batch.number,
    expiry: batch.expiry,
    ...(batch.manufactured ? { manufactured: batch.manufactured } : {}),
    qty,
  });

  if (input.qty > 0) {
    const portions: BatchPortion[] = [];
    for (const portion of input.named ?? []) {
      // The portion's own cost (a transfer's sender batch), else the line's.
      const cost = isKnownCost(portion.unitCost) ? portion.unitCost : isKnownCost(input.unitCost) ? input.unitCost : undefined;
      let batch = batches.get(portion.number);
      if (!batch) {
        batch = {
          number: portion.number,
          expiry: portion.expiry ?? null,
          manufactured: portion.manufactured || null,
          onHand: 0,
          unitCost: cost === undefined ? null : roundCost(cost),
          receivedAt: at,
          moved: false,
        };
        batches.set(portion.number, batch);
      } else {
        if (batch.expiry === null && portion.expiry) batch.expiry = portion.expiry;
        // A made day is the batch's own: the first arrival that names one sets it, later ones do not move it.
        if (!batch.manufactured && portion.manufactured) batch.manufactured = portion.manufactured;
        // The same batch arriving again at another price: its cost is weighted, not the first one kept.
        if (cost !== undefined && (COSTED_INBOUND.has(input.kind) || batch.unitCost === null)) {
          const next = blendBatchCost(batch, portion.qty, cost);
          if (next !== batch.unitCost) {
            batch.unitCost = next;
            batch.costMoved = true;
          }
        }
      }
      touch(batch, portion.qty);
      portions.push(portionOf(batch, portion.qty));
    }
    return { portions, expiredShort: 0, expiredBatches: [] };
  }

  const taken = new Map<string, number>();
  const take = (batch: BatchState, wanted: number) => {
    const qty = roundQuantity(Math.min(wanted, Math.max(0, batch.onHand)));
    if (qty <= 0) return 0;
    touch(batch, -qty);
    taken.set(batch.number, roundQuantity((taken.get(batch.number) ?? 0) + qty));
    return qty;
  };
  const inBatches = [...batches.values()].reduce((sum, batch) => sum + Math.max(0, batch.onHand), 0);
  let unbatched = Math.max(0, roundQuantity(input.levelBefore - inBatches));
  let need = roundQuantity(-input.qty);

  // 1. The batches the line names (a purchase return from its receipt's batch).
  for (const portion of input.named ?? []) {
    const batch = batches.get(portion.number);
    if (batch && need > 0) need = roundQuantity(need - take(batch, Math.min(portion.qty, need)));
  }
  // 2. FEFO; a sale leaves expired batches for last. A line limited to its named batches skips this.
  const sale = input.kind === "sale" && !input.namedOnly;
  const ordered = input.namedOnly ? [] : [...batches.values()].filter((batch) => batch.onHand > 0).sort(fefo);
  const fresh = sale ? ordered.filter((batch) => !isExpired(batch, input.today)) : ordered;
  for (const batch of fresh) {
    if (need <= 0) break;
    need = roundQuantity(need - take(batch, need));
  }
  // 3. Units no batch holds.
  if (need > 0 && unbatched > 0) {
    const qty = Math.min(need, unbatched);
    unbatched = roundQuantity(unbatched - qty);
    need = roundQuantity(need - qty);
  }
  // 4. A sale with only expired batches left: refused, unless allowed.
  let expiredShort = 0;
  const expiredBatches: Array<{ number: string; expiry: string | null }> = [];
  if (sale && need > 0) {
    for (const batch of ordered.filter((row) => isExpired(row, input.today) && row.onHand > 0)) {
      if (need <= 0) break;
      expiredBatches.push({ number: batch.number, expiry: batch.expiry });
      if (input.allowExpired) need = roundQuantity(need - take(batch, need));
      else {
        const qty = Math.min(need, batch.onHand);
        expiredShort = roundQuantity(expiredShort + qty);
        need = roundQuantity(need - qty);
      }
    }
  }
  const portions = [...taken].map(([number, qty]) => portionOf(batches.get(number)!, qty));
  return { portions, expiredShort, expiredBatches };
}

/**
 * The batches of the items these lines move, as this transaction reads them,
 * by `levelKey`. Locked as they are read, in a fixed order (their ids), so
 * two calls moving the same batches queue instead of deadlocking; one that
 * changed since this transaction began is a serialization failure, and the
 * transaction runs again.
 */
export async function readBatches(lines: readonly PreparedStockLine[], tx: Tx): Promise<Map<string, ItemBatches>> {
  const book = new Map<string, ItemBatches>();
  if (lines.length === 0) return book;
  const wanted = [...new Set(lines.map(levelKey))];
  for (const key of wanted) book.set(key, new Map());
  const rows = await tx
    .select({
      _id: stockBatches._id,
      productId: stockBatches.productId,
      variantId: stockBatches.variantId,
      locationId: stockBatches.locationId,
      number: stockBatches.number,
      expiry: stockBatches.expiry,
      manufactured: stockBatches.manufactured,
      onHand: stockBatches.onHand,
      unitCost: stockBatches.unitCost,
      receivedAt: stockBatches.receivedAt,
      lastMovementAt: stockBatches.lastMovementAt,
    })
    .from(stockBatches)
    .where(atItems(stockBatches, wanted))
    .orderBy(stockBatches._id)
    .for("update");
  for (const row of rows) {
    const item = book.get(levelKey(row));
    if (!item) continue;
    item.set(row.number, {
      _id: row._id,
      number: row.number,
      expiry: row.expiry ?? null,
      manufactured: row.manufactured ?? null,
      readOnHand: row.onHand,
      onHand: row.onHand,
      unitCost: isKnownCost(row.unitCost) ? row.unitCost : null,
      receivedAt: row.receivedAt,
      ...(row.lastMovementAt ? { lastMovementAt: row.lastMovementAt } : {}),
      moved: false,
    });
  }
  return book;
}

/**
 * Every batch the call moved, written once: the existing ones in one
 * statement, pinned to the figure read, then the new ones in another. A new
 * batch another call made a moment ago is a unique-key collision, which the
 * ledger turns into a rerun. Returns false when a pinned write missed.
 */
export async function writeBatches(book: ReadonlyMap<string, ItemBatches>, tx: Tx): Promise<boolean> {
  const now = new Date();
  const updates: Array<{ _id: string; batch: BatchState }> = [];
  const inserts: Array<typeof stockBatches.$inferInsert> = [];
  for (const [key, item] of [...book].sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))) {
    const [productId, variantId, locationId] = key.split("|") as [string, string, string];
    for (const batch of [...item.values()].filter((row) => row.moved).sort((a, b) => a.number.localeCompare(b.number))) {
      if (batch._id) {
        updates.push({ _id: batch._id, batch });
        continue;
      }
      inserts.push({
        _id: newId(),
        productId,
        variantId: variantId || null,
        locationId,
        number: batch.number,
        expiry: batch.expiry,
        manufactured: batch.manufactured ?? null,
        onHand: batch.onHand,
        unitCost: batch.unitCost,
        receivedAt: batch.receivedAt,
        lastMovementAt: batch.lastMovementAt ?? null,
        createdAt: now,
        updatedAt: now,
      });
    }
  }

  if (updates.length > 0) {
    const values = sql.join(
      updates.map(
        ({ _id, batch }) =>
          sql`(${_id}::varchar, ${batch.readOnHand ?? 0}::numeric, ${batch.onHand}::numeric, ${batch.expiry}::date, ${batch.manufactured ?? null}::date,
            ${batch.lastMovementAt?.toISOString() ?? null}::timestamptz, ${batch.costMoved === true}::boolean, ${batch.unitCost}::numeric)`,
      ),
      sql`, `,
    );
    // A cost the arrival did not move is left as stored, as Mongo's `$set` left it out.
    const written = await tx.execute<{ id: string }>(sql`
      update ${stockBatches} as b
      set on_hand = v.on_hand, expiry = v.expiry, manufactured = v.manufactured, last_movement_at = v.last_movement_at, updated_at = ${now.toISOString()}::timestamptz,
        unit_cost = case when v.cost_moved then v.unit_cost else b.unit_cost end
      from (values ${values}) as v(id, read_on_hand, on_hand, expiry, manufactured, last_movement_at, cost_moved, unit_cost)
      where b.id = v.id and b.on_hand = v.read_on_hand
      returning b.id`);
    if (written.rows.length !== updates.length) return false;
  }
  if (inserts.length > 0) await tx.insert(stockBatches).values(inserts);
  return true;
}
