import "server-only";

import { and, desc, eq, gt, isNotNull, lt, sql, type SQL } from "drizzle-orm";
import { quantizeToCurrency } from "@/lib/intl/money";
import { getDb } from "@/lib/pg/client";
import { stockMovements } from "@/lib/pg/schema";
import { movementsWhere, saleReturnLineSaleLines, saleStockKey } from "@/lib/accounting/posting-sources";
import { journalKey } from "@/lib/accounting/journal-lines";
import type { JournalSourceKind } from "@/lib/accounting/journal-sources";
import type { JournalDraft, PostingContext } from "@/lib/accounting/postings";

/**
 * Oversold stock refilled at another cost (owner, 2026-10-12).
 *
 * The till may sell past zero (D-E8). Those units leave at the branch's
 * average cost of the moment: the sale books cost of goods at it, and the
 * inventory account goes below zero by as much. When stock then comes in at a
 * different cost, I1's ledger re-costs the level (an arrival at a level at or
 * below zero sets its average to the arrival's cost), so the units sold short
 * are now worth what the new stock cost, while the books still hold them at
 * the old cost. Nothing booked the difference; the books check found it.
 *
 * The true-up books it, at the arrival, to cost of goods (it corrects what
 * those sales cost): for a stock-in movement that found its level below zero,
 *
 *   difference = value after − value before − what the arrival's own journal
 *                put in
 *
 * with the values signed as the ledger holds them (units × average; units
 * whose cost was never known are worth nothing on either side, as the sale
 * booked no cost for them). What the arrival's journal put in is qty × the
 * movement's cost for goods in (a receipt, an adjustment or count, an opening
 * import, a transfer at the source's cost), but qty × what the sale booked for
 * goods back from a sale (a void's restock, a return: G1's `soldCosts`), which
 * is nothing when the sale booked none (G2, 2026-10-12: a sale whose branch
 * had no cost yet, voided). Below zero: Dr cost of goods / Cr inventory;
 * above: the reverse. A level that was not below zero gives no true-up (an
 * ordinary moving average books exactly what arrived).
 *
 * One journal per movement (`stock_trueup:<movementId>`), traced to the
 * movement's document. The document's own event plans it (so it posts with the
 * document), and the reconcile scans the movements as well (`stock_trueup`):
 * both build it here, so they cannot differ.
 */

/** Movements that may need one: an arrival with a known cost at a level that was below zero. */
export const TRUE_UP_MOVEMENT_FILTER: SQL = and(
  gt(stockMovements.qty, 0),
  isNotNull(stockMovements.unitCost),
  lt(stockMovements.qtyAfter, stockMovements.qty),
)!;

/** A stock movement as the true-up reads it. */
export interface TrueUpMovement {
  _id: unknown;
  key: string;
  kind?: string;
  at: Date;
  productId?: unknown;
  variantId?: unknown;
  locationId: unknown;
  qty: number;
  unitCost?: number | null;
  qtyAfter: number;
  avgCostAfter?: number | null;
  source?: { kind?: string | null; id?: unknown; number?: string | null } | null;
}

const known = (value: unknown): value is number => typeof value === "number" && Number.isFinite(value);

/**
 * The amount to book (pure): + inventory is worth more than the books say
 * (Dr inventory / Cr cost of goods), − worth less (Dr cost of goods / Cr
 * inventory). 0 when nothing to book. `bookedUnitCost` is what the arrival's
 * own journal put in a unit (null: nothing); the movement's cost by default.
 */
export function trueUpAmount(
  movement: { qty: number; unitCost?: number | null; qtyAfter: number; avgCostAfter?: number | null },
  avgCostBefore: number | null | undefined,
  currency: string,
  bookedUnitCost: number | null | undefined = movement.unitCost,
): number {
  const before = movement.qtyAfter - movement.qty;
  if (!(movement.qty > 0) || !(before < 0) || !known(movement.unitCost) || !known(movement.avgCostAfter)) return 0;
  const valueAfter = movement.qtyAfter * movement.avgCostAfter;
  const valueBefore = before * (known(avgCostBefore) ? avgCostBefore : 0);
  const bookedIn = known(bookedUnitCost) ? quantizeToCurrency(movement.qty * bookedUnitCost, currency) : 0;
  return quantizeToCurrency(valueAfter - valueBefore - bookedIn, currency);
}

/** The document a movement came from, as a journal names it. */
export function trueUpSource(movement: Pick<TrueUpMovement, "key" | "source">): JournalDraft["source"] {
  const id = movement.source?.id ? String(movement.source.id) : null;
  const ref = movement.source?.number ?? null;
  const kinds: Record<string, JournalSourceKind> = {
    goods_receipt: "goods_receipt",
    stock_adjustment: "stock_adjustment",
    stock_count: "stock_count",
    transfer: "transfer",
  };
  switch (movement.source?.kind) {
    case "sale_return":
      // A void puts its sale's units back under the sale's id (lib/sales/void-sale.ts).
      return movement.key.startsWith("void:") ? { kind: "sale", id, ref } : { kind: "sale_return", id, ref };
    case "opening_import":
      return { kind: "opening_stock", id: null, ref };
    default:
      return { kind: kinds[movement.source?.kind ?? ""] ?? "stock_adjustment", id, ref };
  }
}

/** The true-up of one movement (pure), or null. */
export function trueUpDraft(
  movement: TrueUpMovement,
  avgCostBefore: number | null | undefined,
  ctx: Pick<PostingContext, "currency">,
  bookedUnitCost: number | null | undefined = movement.unitCost,
): JournalDraft | null {
  const amount = trueUpAmount(movement, avgCostBefore, ctx.currency, bookedUnitCost);
  if (amount === 0) return null;
  const locationId = String(movement.locationId);
  const units = movement.qty - movement.qtyAfter;
  const memo = `Oversold stock re-costed: ${units} unit(s) short at ${known(avgCostBefore) ? avgCostBefore : "no cost"}, now ${movement.avgCostAfter}`;
  const value = Math.abs(amount);
  return {
    key: journalKey("stock_trueup", movement._id),
    date: new Date(movement.at),
    source: trueUpSource(movement),
    memo,
    locationId,
    lines:
      amount < 0
        ? [
            { account: { systemKey: "cost_of_goods" }, debit: value, locationId, memo: "oversold re-costed" },
            { account: { systemKey: "inventory" }, credit: value, locationId, memo: "oversold re-costed" },
          ]
        : [
            { account: { systemKey: "inventory" }, debit: value, locationId, memo: "oversold re-costed" },
            { account: { systemKey: "cost_of_goods" }, credit: value, locationId, memo: "oversold re-costed" },
          ],
  };
}

/** The level's average just before a movement: the previous movement's `avgCostAfter` at the same level. */
async function averageBefore(movement: Required<Pick<TrueUpMovement, "_id" | "productId" | "variantId" | "locationId">>): Promise<number | null> {
  const [previous] = await getDb()
    .select({ avgCostAfter: stockMovements.avgCostAfter })
    .from(stockMovements)
    .where(
      and(
        eq(stockMovements.productId, String(movement.productId)),
        movement.variantId ? eq(stockMovements.variantId, String(movement.variantId)) : sql`${stockMovements.variantId} is null`,
        eq(stockMovements.locationId, String(movement.locationId)),
        lt(stockMovements._id, String(movement._id)),
      ),
    )
    .orderBy(desc(stockMovements._id))
    .limit(1);
  const average = previous?.avgCostAfter === null || previous?.avgCostAfter === undefined ? null : Number(previous.avgCostAfter);
  return known(average) ? average : null;
}

/**
 * What the arrival's own journal put into inventory a unit. Goods in come in
 * at the movement's cost. Goods back from a sale come back at what the sale
 * booked when they left (G1's `soldCosts`: the sale's own movement, keyed
 * `<sale.stockKey>:<sale line id>`), null when it booked none. A void's restock
 * is `void:<sale id>:<sale line id>`; a return's is `<its stockKey>:<return
 * line id>`, the return line naming its sale line.
 */
async function bookedUnitCostOf(movement: TrueUpMovement): Promise<number | null> {
  if (movement.kind !== "sale_return") return known(movement.unitCost) ? movement.unitCost : null;
  const ref = movement.key.slice(movement.key.lastIndexOf(":") + 1);
  let saleId: unknown = movement.source?.id;
  let saleLineId = ref;
  if (!movement.key.startsWith("void:")) {
    const saleReturn = movement.source?.id ? await saleReturnLineSaleLines(String(movement.source.id)) : null;
    const returned = saleReturn?.lines.find((line) => line._id === ref);
    if (!saleReturn || !returned) return null;
    saleId = saleReturn.saleId;
    saleLineId = returned.saleLineId;
  }
  const stockKey = await saleStockKey(saleId);
  if (!stockKey) return null;
  const [sold] = await getDb()
    .select({ unitCost: stockMovements.unitCost })
    .from(stockMovements)
    .where(and(eq(stockMovements.key, `${stockKey}:${saleLineId}`), eq(stockMovements.kind, "sale")))
    .limit(1);
  const cost = sold?.unitCost === null || sold?.unitCost === undefined ? null : Number(sold.unitCost);
  return known(cost) ? cost : null;
}

/** The true-ups of the movements matching `where` (a document's, or one movement). */
export async function stockTrueUpDrafts(where: SQL, ctx: Pick<PostingContext, "currency">): Promise<JournalDraft[]> {
  const movements = await movementsWhere(and(where, TRUE_UP_MOVEMENT_FILTER)!);
  const drafts: JournalDraft[] = [];
  for (const movement of movements) {
    const draft = trueUpDraft(movement, await averageBefore(movement), ctx, await bookedUnitCostOf(movement));
    if (draft) drafts.push(draft);
  }
  return drafts;
}
