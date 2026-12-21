import { ApiError } from "@/lib/api/errors";
import type { SalesDeliveryStatus, SalesOrderStatus } from "@/lib/pg/schema";

/**
 * CG3 W3-T9 (COM-SO1 to SO7): the rules of a sales order and its deliveries, pure and client-safe.
 *
 * Quantities are the ledger's six places; every figure below is rounded to them so 0.1 + 0.2 never leaves a crumb.
 */

export const ORDER_ACTIONS = ["confirm", "edit", "createDelivery", "createInvoice", "releaseReservations", "close", "cancel", "duplicate"] as const;
export type OrderAction = (typeof ORDER_ACTIONS)[number];

export type OrderRuleCode = "SALES_ORDER_STATUS" | "SALES_ORDER_DELIVERY";

/** A refusal of the order's lifecycle: a client-visible 409. */
export class SalesOrderRuleError extends ApiError {
  constructor(message: string, code: OrderRuleCode = "SALES_ORDER_STATUS") {
    super(message, 409, code);
    this.name = "SalesOrderRuleError";
  }
}

const round6 = (value: number): number => Math.round((value + Number.EPSILON) * 1e6) / 1e6;
export { round6 as roundQty };

export interface OrderFacts {
  status: SalesOrderStatus;
  /** Units delivered across all lines. */
  delivered: number;
  /** Units ordered across all lines. */
  ordered: number;
  /** Delivered units not yet on an invoice. */
  uninvoiced: number;
  /** Units set aside on deliveries still `ready`. */
  pending: number;
  /** Delivery records of any state (a cancelled one still points at the order's lines): an order with any cannot be edited. */
  deliveryRows?: number;
}

/** What the order allows now (the Primary of COM-SO3 is the first of `createDelivery`, `createInvoice`, `confirm`). */
export function orderActions(facts: OrderFacts): Set<OrderAction> {
  const out = new Set<OrderAction>(["duplicate"]);
  const nothingDelivered = facts.delivered === 0 && facts.pending === 0;
  switch (facts.status) {
    case "draft":
      out.add("confirm").add("edit").add("cancel");
      break;
    case "confirmed":
      out.add("createDelivery").add("releaseReservations").add("close");
      if (nothingDelivered) out.add("cancel");
      if (nothingDelivered && (facts.deliveryRows ?? 0) === 0) out.add("edit");
      break;
    case "partly_delivered":
      out.add("createDelivery").add("releaseReservations").add("close");
      break;
    case "delivered":
      out.add("close");
      break;
    default:
      break;
  }
  if (facts.uninvoiced > 0 && (facts.status === "partly_delivered" || facts.status === "delivered" || facts.status === "closed")) out.add("createInvoice");
  // A delivery can only be planned while units remain that are neither delivered nor already on a ready delivery.
  if (out.has("createDelivery") && round6(facts.ordered - facts.delivered - facts.pending) <= 0) out.delete("createDelivery");
  return out;
}

export function assertOrderAction(action: OrderAction, facts: OrderFacts): void {
  if (orderActions(facts).has(action)) return;
  if (action === "edit" && (facts.delivered > 0 || facts.pending > 0)) throw new SalesOrderRuleError("An order with deliveries cannot be edited");
  if (action === "cancel" && (facts.delivered > 0 || facts.pending > 0)) throw new SalesOrderRuleError("An order with deliveries cannot be cancelled: close it instead");
  if (action === "createDelivery" && facts.status !== "draft" && (facts.status === "confirmed" || facts.status === "partly_delivered")) {
    throw new SalesOrderRuleError("Everything on this order is delivered or already on a delivery", "SALES_ORDER_DELIVERY");
  }
  throw new SalesOrderRuleError(`A ${facts.status.replace("_", " ")} order cannot be ${ACTION_WORD[action]}`);
}

const ACTION_WORD: Record<OrderAction, string> = {
  confirm: "confirmed",
  edit: "edited",
  createDelivery: "delivered",
  createInvoice: "invoiced",
  releaseReservations: "released",
  close: "closed",
  cancel: "cancelled",
  duplicate: "duplicated",
};

/** The order's status after its units moved: nothing delivered keeps `confirmed`; all of them is `delivered`. */
export function statusAfterDispatch(lines: ReadonlyArray<{ qty: number; qtyDelivered: number }>): SalesOrderStatus {
  const ordered = round6(lines.reduce((sum, line) => sum + line.qty, 0));
  const delivered = round6(lines.reduce((sum, line) => sum + line.qtyDelivered, 0));
  if (delivered <= 0) return "confirmed";
  return delivered >= ordered ? "delivered" : "partly_delivered";
}

export interface OrderLineFacts {
  qty: number;
  qtyDelivered: number;
  qtyInvoiced?: number;
}

/** Units neither delivered nor on a ready delivery. */
export function leftToPlan(line: OrderLineFacts, pendingOnReadyDeliveries: number): number {
  return Math.max(0, round6(line.qty - line.qtyDelivered - pendingOnReadyDeliveries));
}

/** Units still to leave: not yet delivered (a ready delivery's units are still to leave). */
export function leftToDeliver(line: OrderLineFacts): number {
  return Math.max(0, round6(line.qty - line.qtyDelivered));
}

/**
 * What a branch can hold for an order line: what is left, less what it can promise (`available`). The rest is
 * back-ordered (COM-SO2 "6 at Bole store · 4 will be back-ordered").
 */
export function holdOf(left: number, available: number): { hold: number; backordered: number } {
  const free = Math.max(0, round6(available));
  const hold = Math.min(Math.max(0, left), free);
  return { hold: round6(hold), backordered: round6(Math.max(0, left) - hold) };
}

/**
 * An order's held units are one figure per item (the reservation is per item and branch); the lines of the item take
 * them in position order, each up to what it has left. Returns each line's held units, same order as `lines`.
 */
export function allocateHold(lines: ReadonlyArray<{ key: string; left: number }>, heldByKey: ReadonlyMap<string, number>): number[] {
  const remaining = new Map(heldByKey);
  return lines.map((line) => {
    const have = remaining.get(line.key) ?? 0;
    const take = Math.min(Math.max(0, line.left), Math.max(0, have));
    remaining.set(line.key, round6(have - take));
    return round6(take);
  });
}

/** Back-ordered units of a line: what is left to deliver and not held by the order's reservation. */
export function backorderedOf(left: number, held: number): number {
  return Math.max(0, round6(left - Math.max(0, held)));
}

export interface DeliveryRequestLine {
  orderLineId: string;
  qty: number;
}

/**
 * Checks a new delivery's lines against what is left on the order: positive, whole against the product's unit is
 * the service's check, here only the order's limits. Returns the first problem as a field message, or null.
 */
export function deliveryLineProblem(line: DeliveryRequestLine, left: number): string | null {
  if (!(Number.isFinite(line.qty) && line.qty > 0)) return "Deliver more than 0";
  if (round6(line.qty) > round6(left)) return `Only ${trimQty(left)} left to deliver`;
  return null;
}

function trimQty(value: number): string {
  return String(round6(value));
}

export const DELIVERY_ACTIONS = ["dispatch", "handOver", "markDelivered", "cancel"] as const;
export type DeliveryAction = (typeof DELIVERY_ACTIONS)[number];

/**
 * A delivery's next step. A pickup is handed over at once (`ready` -> `delivered`: the units leave and the proof is
 * taken together); our delivery and a courier go `ready` -> `on_the_way` (the units leave) -> `delivered` (the proof).
 * Only a `ready` delivery can be cancelled: nothing has left yet.
 */
export function deliveryActions(status: SalesDeliveryStatus, method: "pickup" | "own" | "courier"): Set<DeliveryAction> {
  const out = new Set<DeliveryAction>();
  if (status === "ready") {
    out.add("cancel");
    out.add(method === "pickup" ? "handOver" : "dispatch");
  }
  if (status === "on_the_way") out.add("markDelivered");
  return out;
}

export function assertDeliveryAction(action: DeliveryAction, status: SalesDeliveryStatus, method: "pickup" | "own" | "courier"): void {
  if (deliveryActions(status, method).has(action)) return;
  if (action === "cancel") throw new SalesOrderRuleError("Only a delivery that has not left yet can be cancelled", "SALES_ORDER_DELIVERY");
  throw new SalesOrderRuleError(`A ${status.replace("_", " ")} delivery cannot be ${action === "markDelivered" ? "marked delivered" : action === "handOver" ? "handed over" : "sent"}`, "SALES_ORDER_DELIVERY");
}

/** Days a promise is past (0 when today or later, or the order is no longer open). */
export function daysLate(promisedOn: string | null, today: string, status: SalesOrderStatus): number {
  if (!promisedOn || !(status === "confirmed" || status === "partly_delivered")) return 0;
  if (promisedOn >= today) return 0;
  const days = Math.round((Date.parse(`${today}T00:00:00Z`) - Date.parse(`${promisedOn}T00:00:00Z`)) / 86_400_000);
  return Math.max(0, days);
}

/** Whether a customer's standing is over the credit limit by this order (COM-SO2 banner): the amount over, else 0. */
export function overCreditBy(order: { total: number }, standing: { creditLimit: number; due: number }): number {
  if (!(standing.creditLimit > 0)) return 0;
  const over = standing.due + order.total - standing.creditLimit;
  return over > 0 ? Math.round(over * 10_000) / 10_000 : 0;
}

/** Which invoice a set of deliveries makes: per delivery, one sale each; at the end, one for all, once the order is delivered. */
export function invoiceGroups(mode: "per_delivery" | "at_end", deliveryIds: readonly string[]): string[][] {
  if (deliveryIds.length === 0) return [];
  return mode === "per_delivery" ? deliveryIds.map((id) => [id]) : [[...deliveryIds]];
}
