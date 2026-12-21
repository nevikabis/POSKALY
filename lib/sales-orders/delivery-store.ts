import { and, eq, inArray, sql } from "drizzle-orm";
import { NotFoundError, ValidationError } from "@/lib/api/errors";
import { audit } from "@/lib/audit";
import { hasPermission } from "@/lib/access/permissions";
import { applyStockMovements } from "@/lib/inventory/stock-ledger";
import { readStockProducts } from "@/lib/inventory/stock-db";
import type { StockLedgerResult, StockLineInput } from "@/lib/inventory/stock-types";
import { releaseHolderInTransaction, reservationsOf } from "@/lib/inventory/stock-ledger-reservations";
import { stockLocationOf } from "@/lib/locations/stock-source";
import { productTracksStock } from "@/lib/products/stock-policy";
import { nextDocumentNumberFor } from "@/lib/settings/document-numbers";
import { getSettingsLean } from "@/lib/settings/settings-store";
import { getDb } from "@/lib/pg/client";
import { DELIVERY_METHODS, deliveries, deliveryLines, locations, salesOrderLines, salesOrders, users as staff, stockLevels, type DeliveryMethod, type DeliveryProofFileJson, type SalesOrderStatus } from "@/lib/pg/schema";
import { withTransaction, type Executor, type Tx } from "@/lib/pg/transaction";
import { assertDeliveryAction, assertOrderAction, deliveryLineProblem, leftToPlan, roundQty, statusAfterDispatch } from "./order-rules";
import { orderFactsOf, lockOrder, orderLinesOf } from "./order-store";
import { itemKey, releaseOrderReservation, salesOrderHolder, syncOrderReservation } from "./order-stock";
import {
  assertScope,
  cleanDay,
  cleanText,
  emitDeliveryCompleted,
  emitSalesOrderUpdated,
  historyEvent,
  requireId,
  type DeliveryRow,
  type SalesOrderActor,
} from "./order-support";

/**
 * CG3 W3-T9 (G6.2; COM-SO4, COM-SO5): deliveries against a sales order: partial, with proof.
 *
 * - `createDelivery` sets units aside (`ready`): nothing moves, nothing is released.
 * - `dispatchDelivery` is when the goods leave: the units move through the single stock writer (kind `sale`, source
 *   `delivery`), the order's holds are released with the movement and what is still owed is held again, and the order's
 *   lines count them as delivered. A pickup is handed over in the same step (`delivered`); our delivery and a courier go
 *   `on_the_way` until `markDelivered` takes the proof.
 * - `cancelDelivery` is for a `ready` delivery only: the units go back to the order to deliver later.
 */

export interface DeliveryInput {
  /** Where the goods leave from; default the order's ship-from, else its branch. */
  fromLocationId?: string | null;
  lines: ReadonlyArray<{ orderLineId: string; qty: number }>;
  method?: DeliveryMethod;
  deliveryOn?: string | null;
  driverId?: string | null;
  note?: string | null;
  /** "Back-order the rest" (default true); false closes the order once this delivery has left. */
  backorderRest?: boolean;
  requestKey?: string | null;
}

export interface ProofInput {
  receivedBy?: string | null;
  /** PNG data URL from the signature pad. */
  signature?: string | null;
  files?: ReadonlyArray<DeliveryProofFileJson>;
  note?: string | null;
}

const MAX_SIGNATURE_CHARS = 300_000;
const MAX_PROOF_FILES = 10;

function problem(field: string, message: string): never {
  throw new ValidationError({ [field]: [message] });
}

function cleanProof(input: ProofInput | undefined, requireReceiver: boolean) {
  const receivedBy = cleanText(input?.receivedBy, 200);
  if (requireReceiver && !receivedBy) problem("receivedBy", "Enter who received the goods");
  const signature = input?.signature ? String(input.signature) : null;
  if (signature && (!signature.startsWith("data:image/png;base64,") || signature.length > MAX_SIGNATURE_CHARS)) problem("signature", "The signature is not a small PNG image");
  const files = (input?.files ?? []).slice(0, MAX_PROOF_FILES).map((file) => ({ name: String(file.name ?? "").trim().slice(0, 200), url: String(file.url ?? "").trim().slice(0, 600) }));
  if (files.some((file) => !file.name || !file.url)) problem("files", "A photo needs a name and an address");
  if ((input?.files?.length ?? 0) > MAX_PROOF_FILES) problem("files", `At most ${MAX_PROOF_FILES} photos`);
  return { receivedBy, signature, files, note: cleanText(input?.note, 1000) };
}

async function lockDelivery(tx: Tx, id: string, actor: SalesOrderActor): Promise<{ delivery: DeliveryRow; orderNumber: string }> {
  const [delivery] = await tx.select().from(deliveries).where(eq(deliveries._id, id)).limit(1).for("update");
  if (!delivery) throw new NotFoundError("Delivery");
  const [order] = await tx.select({ number: salesOrders.number, locationId: salesOrders.locationId }).from(salesOrders).where(eq(salesOrders._id, delivery.orderId)).limit(1);
  if (!order) throw new NotFoundError("Delivery");
  assertScope(order.locationId, actor, "Delivery");
  return { delivery, orderNumber: order.number };
}

/** Units set aside on `ready` deliveries, per order line. */
async function pendingByLine(orderId: string, executor: Pick<Executor, "select">): Promise<Map<string, number>> {
  const rows = await executor
    .select({ orderLineId: deliveryLines.orderLineId, qty: sql<number>`sum(${deliveryLines.qty})`.mapWith(Number) })
    .from(deliveryLines)
    .innerJoin(deliveries, eq(deliveries._id, deliveryLines.deliveryId))
    .where(and(eq(deliveries.orderId, orderId), eq(deliveries.status, "ready")))
    .groupBy(deliveryLines.orderLineId);
  return new Map(rows.map((row) => [row.orderLineId, row.qty]));
}

export async function createDelivery(orderId: string, input: DeliveryInput, actor: SalesOrderActor): Promise<{ id: string; number: string; replayed: boolean }> {
  const id = requireId(orderId, "Sales order");
  const method = input.method ?? "pickup";
  if (!(DELIVERY_METHODS as readonly string[]).includes(method)) problem("method", "Pickup, our delivery or courier");
  if (!Array.isArray(input.lines) || input.lines.length === 0) problem("lines", "Choose what to deliver");
  const deliveryOn = cleanDay(input.deliveryOn, "deliveryOn");
  const requestKey = cleanText(input.requestKey, 100);
  if (requestKey && !/^[A-Za-z0-9_-]{8,100}$/.test(requestKey)) problem("requestKey", "The request key is malformed");
  if (input.driverId && !(typeof input.driverId === "string" && /^[0-9a-f]{24}$/i.test(input.driverId))) problem("driverId", "Choose a driver");
  const settings = await getSettingsLean();

  return withTransaction("delivery.create", async (tx) => {
    if (requestKey) {
      const [again] = await tx.select({ id: deliveries._id, number: deliveries.number }).from(deliveries).where(eq(deliveries.requestKey, requestKey)).limit(1);
      if (again) return { id: again.id, number: again.number, replayed: true };
    }
    const order = await lockOrder(tx, id, actor);
    assertOrderAction("createDelivery", await orderFactsOf(order, tx));
    const lines = await orderLinesOf(id, tx);
    const byId = new Map(lines.map((line) => [line._id, line]));
    const pending = await pendingByLine(id, tx);

    const fromLocationId = (input.fromLocationId ?? order.shipFromLocationId ?? order.locationId).toLowerCase();
    const [from] = await tx.select({ id: locations._id, isActive: locations.isActive }).from(locations).where(eq(locations._id, fromLocationId)).limit(1);
    if (!from || !from.isActive) problem("fromLocationId", "Choose a branch or warehouse that is turned on");
    const stockAt = await stockLocationOf(fromLocationId, tx);

    const wanted = new Map<string, number>();
    input.lines.forEach((line, index) => {
      const orderLine = byId.get(String(line.orderLineId ?? "").toLowerCase());
      if (!orderLine) problem(`lines.${index}.orderLineId`, "This line is not on the order");
      const issue = deliveryLineProblem({ orderLineId: orderLine._id, qty: line.qty }, leftToPlan(orderLine, (pending.get(orderLine._id) ?? 0) + (wanted.get(orderLine._id) ?? 0)));
      if (issue) problem(`lines.${index}.qty`, issue);
      wanted.set(orderLine._id, roundQty((wanted.get(orderLine._id) ?? 0) + line.qty));
    });

    // What is here to take: on hand, less what others hold (this order's own holds are its to take).
    const picked = [...wanted].map(([lineId, qty]) => ({ line: byId.get(lineId)!, qty }));
    const products = await readStockProducts(tx, { ids: picked.map((entry) => entry.line.productId) });
    const levels = await tx
      .select({ productId: stockLevels.productId, variantId: stockLevels.variantId, onHand: stockLevels.onHand, reserved: stockLevels.reserved, bin: stockLevels.bin })
      .from(stockLevels)
      .where(and(eq(stockLevels.locationId, stockAt), inArray(stockLevels.productId, picked.map((entry) => entry.line.productId))));
    const levelOf = new Map(levels.map((level) => [itemKey(level), level]));
    const own = new Map<string, number>();
    for (const row of await reservationsOf(salesOrderHolder(id), tx)) if (row.locationId === stockAt) own.set(itemKey(row), roundQty((own.get(itemKey(row)) ?? 0) + row.qty));
    const mayOversell = hasPermission(actor.permissions, "inventory.sell_negative");
    const takenHere = new Map<string, number>();
    picked.forEach(({ line, qty }, index) => {
      const product = products.get(line.productId);
      if (!productTracksStock(product)) return;
      const key = itemKey(line);
      const level = levelOf.get(key);
      const available = level ? level.onHand - (level.reserved - (own.get(key) ?? 0)) : 0;
      const total = roundQty((takenHere.get(key) ?? 0) + qty);
      takenHere.set(key, total);
      if (total > available && !(mayOversell || product?.allowNegative === true)) problem(`lines.${index}.qty`, `Only ${Math.max(0, roundQty(available))} here`);
    });

    if (method === "own" && input.driverId) {
      const [driver] = await tx.select({ id: staff.id }).from(staff).where(eq(staff.id, input.driverId.toLowerCase())).limit(1);
      if (!driver) problem("driverId", "Unknown staff member");
    }

    const number = await nextDocumentNumberFor("delivery", { locationId: fromLocationId, settings, seedFrom: { column: deliveries.number }, tx });
    const [delivery] = await tx
      .insert(deliveries)
      .values({
        number,
        orderId: id,
        status: "ready",
        fromLocationId,
        method,
        deliveryOn,
        driverId: method === "own" && input.driverId ? input.driverId.toLowerCase() : null,
        note: cleanText(input.note, 1000),
        closesOrder: input.backorderRest === false,
        requestKey,
        createdBy: actor.userId,
        events: [historyEvent("created", actor, { units: [...wanted.values()].reduce((sum, qty) => sum + qty, 0) })],
      })
      .returning();
    await tx.insert(deliveryLines).values(
      picked.map(({ line, qty }) => ({ deliveryId: delivery!._id, orderLineId: line._id, productId: line.productId, variantId: line.variantId, qty, bin: levelOf.get(itemKey(line))?.bin ?? null })),
    );
    await tx.update(salesOrders).set({ events: [...order.events, historyEvent("delivery_created", actor, { delivery: number })], updatedAt: new Date() }).where(eq(salesOrders._id, id));
    await audit(actor.audit, { action: "CREATE", resource: "salesDelivery" as never, resourceId: delivery!._id, resourceName: number, changes: { after: { orderId: id, method }, summary: `Delivery ${number} created for ${order.number}` } }, { tx });
    return { id: delivery!._id, number, replayed: false };
  });
}

/**
 * The goods leave. Pickup: `ready` to `delivered` (proof optional here). Our delivery and courier: `ready` to
 * `on_the_way`. Stock moves once, under the key `delivery:<id>`; a delivery that already left is refused, not repeated.
 */
export async function dispatchDelivery(id: string, input: ProofInput | undefined, actor: SalesOrderActor): Promise<{ id: string; status: "on_the_way" | "delivered"; orderStatus: SalesOrderStatus }> {
  const deliveryId = requireId(id, "Delivery");
  let ledger: StockLedgerResult | null = null;
  const result = await withTransaction("delivery.dispatch", async (tx) => {
    const { delivery, orderNumber } = await lockDelivery(tx, deliveryId, actor);
    assertDeliveryAction(delivery.method === "pickup" ? "handOver" : "dispatch", delivery.status, delivery.method);
    const proof = cleanProof(input, false);
    const order = await lockOrder(tx, delivery.orderId, actor);
    const orderLines = await orderLinesOf(order._id, tx);
    const byId = new Map(orderLines.map((line) => [line._id, line]));
    const rows = await tx.select().from(deliveryLines).where(eq(deliveryLines.deliveryId, deliveryId));
    const stockAt = await stockLocationOf(delivery.fromLocationId, tx);
    const now = new Date();

    const stockLines: StockLineInput[] = rows.map((row) => ({
      productId: row.productId,
      variantId: row.variantId,
      locationId: stockAt,
      qty: -row.qty,
      kind: "sale",
      ref: row._id,
      source: { kind: "delivery", id: deliveryId, number: delivery.number },
      at: now,
    }));
    // BT port: Posify's ledger takes no `releaseReservation`; the order's holds are released here, in the same
    // transaction, and what is still owed is held again below.
    await releaseHolderInTransaction(salesOrderHolder(order._id), tx);
    ledger = await applyStockMovements(stockLines, {
      key: delivery.stockKey ?? `delivery:${deliveryId}`,
      actor: actor.userId ? { userId: actor.userId } : {},
      channel: "backoffice",
      allowOversell: hasPermission(actor.permissions, "inventory.sell_negative"),
      tx,
      at: now,
    });

    for (const row of rows) {
      const line = byId.get(row.orderLineId)!;
      const next = roundQty(line.qtyDelivered + row.qty);
      await tx.update(salesOrderLines).set({ qtyDelivered: next, updatedAt: now }).where(eq(salesOrderLines._id, line._id));
      line.qtyDelivered = next;
    }
    const pickup = delivery.method === "pickup";
    const status = pickup ? ("delivered" as const) : ("on_the_way" as const);
    await tx
      .update(deliveries)
      .set({
        status,
        stockKey: delivery.stockKey ?? `delivery:${deliveryId}`,
        dispatchedAt: now,
        ...(pickup ? { deliveredAt: now, receivedBy: proof.receivedBy, signature: proof.signature, proofFiles: proof.files, proofNote: proof.note } : {}),
        events: [...delivery.events, historyEvent(pickup ? "handed_over" : "on_the_way", actor, { units: rows.reduce((sum, row) => sum + row.qty, 0), from: stockAt })],
        updatedAt: now,
      })
      .where(eq(deliveries._id, deliveryId));

    const nextStatus = statusAfterDispatch(orderLines);
    const closing = delivery.closesOrder && nextStatus !== "delivered";
    const finalStatus = closing ? ("closed" as const) : nextStatus;
    const [after] = await tx
      .update(salesOrders)
      .set({
        status: finalStatus,
        ...(finalStatus === "closed" ? { closedAt: now } : {}),
        version: order.version + 1,
        events: [...order.events, historyEvent(pickup ? "delivery_handed_over" : "delivery_dispatched", actor, { delivery: delivery.number }), ...(closing ? [historyEvent("closed", actor, { reason: "rest not back-ordered" })] : [])],
        updatedAt: now,
      })
      .where(eq(salesOrders._id, order._id))
      .returning();
    if (finalStatus === "closed" || finalStatus === "delivered") await releaseOrderReservation(order._id, tx);
    else await syncOrderReservation(order._id, tx);
    await audit(actor.audit, { action: "STATUS_CHANGE", resource: "salesDelivery" as never, resourceId: deliveryId, resourceName: delivery.number, changes: { before: { status: "ready" }, after: { status }, summary: `Delivery ${delivery.number} ${pickup ? "handed over" : "on the way"}` } }, { tx });
    await emitSalesOrderUpdated(tx, after!, "delivery");
    if (pickup) await emitDeliveryCompleted(tx, delivery, orderNumber);
    return { id: deliveryId, status, orderStatus: finalStatus };
  });
  await (ledger as StockLedgerResult | null)?.afterCommit();
  return result;
}

/** On the way to delivered: who received it, the signature and photos. */
export async function markDelivered(id: string, input: ProofInput, actor: SalesOrderActor): Promise<{ id: string; status: "delivered" }> {
  const deliveryId = requireId(id, "Delivery");
  const proof = cleanProof(input, true);
  return withTransaction("delivery.markDelivered", async (tx) => {
    const { delivery, orderNumber } = await lockDelivery(tx, deliveryId, actor);
    assertDeliveryAction("markDelivered", delivery.status, delivery.method);
    const now = new Date();
    await tx
      .update(deliveries)
      .set({ status: "delivered", deliveredAt: now, receivedBy: proof.receivedBy, signature: proof.signature, proofFiles: proof.files, proofNote: proof.note, events: [...delivery.events, historyEvent("delivered", actor, { receivedBy: proof.receivedBy })], updatedAt: now })
      .where(eq(deliveries._id, deliveryId));
    await audit(actor.audit, { action: "STATUS_CHANGE", resource: "salesDelivery" as never, resourceId: deliveryId, resourceName: delivery.number, changes: { before: { status: "on_the_way" }, after: { status: "delivered" }, summary: `Delivery ${delivery.number} delivered to ${proof.receivedBy}` } }, { tx });
    await emitDeliveryCompleted(tx, delivery, orderNumber);
    return { id: deliveryId, status: "delivered" as const };
  });
}

/** Only a delivery that has not left: its units go back to the order to deliver later. */
export async function cancelDelivery(id: string, actor: SalesOrderActor): Promise<{ id: string; status: "cancelled" }> {
  const deliveryId = requireId(id, "Delivery");
  return withTransaction("delivery.cancel", async (tx) => {
    const { delivery } = await lockDelivery(tx, deliveryId, actor);
    assertDeliveryAction("cancel", delivery.status, delivery.method);
    const now = new Date();
    await tx.update(deliveries).set({ status: "cancelled", cancelledAt: now, events: [...delivery.events, historyEvent("cancelled", actor)], updatedAt: now }).where(eq(deliveries._id, deliveryId));
    await audit(actor.audit, { action: "STATUS_CHANGE", resource: "salesDelivery" as never, resourceId: deliveryId, resourceName: delivery.number, changes: { before: { status: "ready" }, after: { status: "cancelled" }, summary: `Delivery ${delivery.number} cancelled` } }, { tx });
    return { id: deliveryId, status: "cancelled" as const };
  });
}

/** The units of a delivery per order line (a read for the invoice step and the record). */
export async function deliveryLinesOf(deliveryId: string, executor: Pick<Executor, "select"> = getDb()) {
  return executor.select().from(deliveryLines).where(eq(deliveryLines.deliveryId, deliveryId));
}
