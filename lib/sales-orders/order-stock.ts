import { and, eq, inArray, isNull } from "drizzle-orm";
import { InsufficientStockError } from "@/lib/inventory/stock-errors";
import { readStockProducts } from "@/lib/inventory/stock-db";
import { releaseStock, reservationsOf, reserveStock, type ReservationLineInput } from "@/lib/inventory/stock-ledger-reservations";
import { stockLocationOf } from "@/lib/locations/stock-source";
import { productTracksStock } from "@/lib/products/stock-policy";
import { SALES_ORDER_HOLDER_KIND, salesOrderLines, salesOrders, stockLevels, stockReservations } from "@/lib/pg/schema";
import { withTransaction, type Executor, type Tx } from "@/lib/pg/transaction";
import { holdOf, leftToDeliver, roundQty } from "./order-rules";

/**
 * CG3 W3-T9 (G6.2): a sales order's holds on stock. The holds are the inventory writer's (`reserveStock`, holder kind
 * `sales_order`): this file only decides how many units to hold, never touching `stock_levels` itself.
 *
 * - An order that reserves holds, per item, the units it still has to deliver, as far as the branch can promise them
 *   (`on_hand` less everyone else's holds); the rest of the line is back-ordered.
 * - A delivery that leaves releases the order's holds with its movement (`releaseReservation`), and the remainder is held
 *   again here, so `available = on_hand - reserved` never counts a unit twice.
 */

export const salesOrderHolder = (orderId: string) => ({ holderKind: SALES_ORDER_HOLDER_KIND, holderId: orderId }) as const;

/** The item an order line is, for holds that are per item (not per line). */
export const itemKey = (line: { productId: string; variantId: string | null }): string => `${line.productId}|${line.variantId ?? ""}`;

interface HoldPlan {
  stockAt: string;
  /** Units to hold per item. */
  hold: Map<string, number>;
  /** Items that hold no stock (a service, Track stock off): never back-ordered. */
  untracked: Set<string>;
  /** Units still to deliver per item. */
  left: Map<string, number>;
}

/** Per item: what is left to deliver, what can be held at `stockAt`, and which items hold nothing. */
async function planHolds(orderId: string, tx: Tx): Promise<{ plan: HoldPlan; reserves: boolean } | null> {
  const [order] = await tx.select().from(salesOrders).where(eq(salesOrders._id, orderId)).limit(1);
  if (!order) return null;
  const lines = await tx.select().from(salesOrderLines).where(eq(salesOrderLines.orderId, orderId));
  const stockAt = await stockLocationOf(order.shipFromLocationId ?? order.locationId, tx);
  const left = new Map<string, number>();
  for (const line of lines) {
    const key = itemKey(line);
    left.set(key, roundQty((left.get(key) ?? 0) + leftToDeliver(line)));
  }
  const products = await readStockProducts(tx, { ids: lines.map((line) => line.productId) });
  const untracked = new Set<string>();
  for (const line of lines) if (!productTracksStock(products.get(line.productId))) untracked.add(itemKey(line));

  const own = await reservationsOf(salesOrderHolder(orderId), tx);
  const ownHeld = new Map<string, number>();
  for (const row of own) if (row.locationId === stockAt) ownHeld.set(itemKey(row), roundQty((ownHeld.get(itemKey(row)) ?? 0) + row.qty));

  const levels = lines.length
    ? await tx
        .select({ productId: stockLevels.productId, variantId: stockLevels.variantId, onHand: stockLevels.onHand, reserved: stockLevels.reserved })
        .from(stockLevels)
        .where(and(eq(stockLevels.locationId, stockAt), inArray(stockLevels.productId, [...new Set(lines.map((line) => line.productId))])))
    : [];
  const levelOf = new Map(levels.map((level) => [itemKey(level), level]));
  const hold = new Map<string, number>();
  for (const [key, units] of left) {
    if (untracked.has(key) || units <= 0) continue;
    const level = levelOf.get(key);
    // What the branch can promise this order: on hand, less the holds of everyone but this order.
    const available = level ? level.onHand - (level.reserved - (ownHeld.get(key) ?? 0)) : 0;
    const { hold: units_ } = holdOf(units, available);
    if (units_ > 0) hold.set(key, units_);
  }
  return { plan: { stockAt, hold, untracked, left }, reserves: order.reserveStock && (order.status === "confirmed" || order.status === "partly_delivered") };
}

/**
 * Sets the order's holds to what it still needs and the branch can promise (none when it is not live, or does not
 * reserve). Safe to call again: the writer's `reserveStock` sets, never adds.
 */
export async function syncOrderReservation(orderId: string, tx: Tx): Promise<{ held: Map<string, number>; stockAt: string | null }> {
  const planned = await planHolds(orderId, tx);
  if (!planned) return { held: new Map(), stockAt: null };
  if (!planned.reserves) {
    await releaseStock({ ...salesOrderHolder(orderId), tx });
    return { held: new Map(), stockAt: planned.plan.stockAt };
  }
  const lines: ReservationLineInput[] = [...planned.plan.hold].map(([key, qty]) => {
    const [productId, variantId] = key.split("|") as [string, string];
    return { productId, variantId: variantId || null, locationId: planned.plan.stockAt, qty };
  });
  try {
    await reserveStock(lines, { ...salesOrderHolder(orderId), tx, channel: "backoffice" });
  } catch (error) {
    // Another order took the units between the read and the hold: hold what is left, never fail the order for it.
    if (!(error instanceof InsufficientStockError)) throw error;
    const again = await planHolds(orderId, tx);
    const retry: ReservationLineInput[] = again
      ? [...again.plan.hold].map(([key, qty]) => {
          const [productId, variantId] = key.split("|") as [string, string];
          return { productId, variantId: variantId || null, locationId: again.plan.stockAt, qty };
        })
      : [];
    await reserveStock(retry, { ...salesOrderHolder(orderId), tx, channel: "backoffice", allowShort: true });
  }
  return { held: planned.plan.hold, stockAt: planned.plan.stockAt };
}

/** Lets go of everything the order holds (cancelled, closed, or a person asked). */
export async function releaseOrderReservation(orderId: string, tx: Tx): Promise<number> {
  return (await releaseStock({ ...salesOrderHolder(orderId), tx })).released;
}

/** The live holds of these orders, per order and item (a read: the lists, the record and the back-orders view). */
export async function heldByOrder(orderIds: readonly string[], executor: Pick<Executor, "select">): Promise<Map<string, Map<string, number>>> {
  const out = new Map<string, Map<string, number>>();
  if (orderIds.length === 0) return out;
  const rows = await executor
    .select({ holderId: stockReservations.holderId, productId: stockReservations.productId, variantId: stockReservations.variantId, qty: stockReservations.qty })
    .from(stockReservations)
    .where(and(eq(stockReservations.holderKind, SALES_ORDER_HOLDER_KIND), inArray(stockReservations.holderId, [...orderIds]), isNull(stockReservations.releasedAt)));
  for (const row of rows) {
    const per = out.get(row.holderId) ?? new Map<string, number>();
    per.set(itemKey(row), roundQty((per.get(itemKey(row)) ?? 0) + row.qty));
    out.set(row.holderId, per);
  }
  return out;
}

/** Products that hold no stock, among these (never back-ordered). */
export async function untrackedProducts(productIds: readonly string[], executor: Executor): Promise<Set<string>> {
  const products = await readStockProducts(executor, { ids: productIds });
  return new Set([...new Set(productIds)].filter((id) => !productTracksStock(products.get(id))));
}

/**
 * After goods arrive (a goods receipt, a transfer in, an adjustment), orders waiting on those items may hold them.
 * Called by the join with the products that moved; each order is synced in its own transaction.
 */
/**
 * CG3 (W3-J2, G6.2): the call after a goods receipt, a transfer in, an adjustment or a count has committed. It takes the
 * ledger results of the commit, picks the products whose stock went up, and tops up the orders waiting on them. Best
 * effort: it never throws (the stock is already in; the next edit, delivery or confirm tops an order up the same way).
 */
export async function reallocateAfterArrival(...ledgers: Array<{ lines?: ReadonlyArray<{ productId: string; qty: number }>; afterCommit?: unknown } | null | undefined>): Promise<void> {
  try {
    const arrived = new Set<string>();
    for (const ledger of ledgers) for (const line of ledger?.lines ?? []) if (line.qty > 0) arrived.add(line.productId);
    if (arrived.size === 0) return;
    await reallocateWaitingOrders([...arrived], (work) => withTransaction("sales-orders.reallocate", work));
  } catch {
    // Waiting orders are topped up by their next edit, delivery or confirm.
  }
}

export async function reallocateWaitingOrders(productIds: readonly string[], run: <T>(work: (tx: Tx) => Promise<T>) => Promise<T>): Promise<number> {
  if (productIds.length === 0) return 0;
  const waiting = await run(async (tx) =>
    tx
      .selectDistinct({ id: salesOrders._id })
      .from(salesOrders)
      .innerJoin(salesOrderLines, eq(salesOrderLines.orderId, salesOrders._id))
      .where(and(inArray(salesOrders.status, ["confirmed", "partly_delivered"]), eq(salesOrders.reserveStock, true), inArray(salesOrderLines.productId, [...productIds]))),
  );
  for (const order of waiting) await run((tx) => syncOrderReservation(order.id, tx));
  return waiting.length;
}
