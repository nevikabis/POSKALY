import { hasPermission } from "@/lib/access/permissions";
import { roundQuantity } from "@/lib/inventory/stock-math";
import { PurchaseRuleError } from "./purchase-rule-error";
import type { PurchaseOrderStatus } from "./purchase-statuses";

/**
 * The purchase order workflow as plain rules, shared by the services and the
 * screens so both agree on what an order may do next and who may do it
 * (the shape of main-app's transfer rules):
 *
 * - **draft** — edited freely by someone with `purchasing.create`.
 * - **send** — sending is approving it (`purchasing.approve`): from then on
 *   the order is what the supplier was asked for. It can go back to draft
 *   while nothing has arrived.
 * - **receive** (`purchasing.receive`) — goods receipts add to each line's
 *   `receivedQuantity`, never past what was ordered and never changing it.
 *   The order is `partially_received` until every line is in, then
 *   `received`. Receipts are the only way to those two statuses.
 * - **close** (`purchasing.approve`) — the rest will not come (a part-received
 *   order) or the order is done with (a received one). Nothing more can be
 *   received.
 * - **cancel** — before anything arrived: a draft by whoever may create
 *   orders, a sent one by an approver. After a receipt, close it instead.
 * - A receipt entered by mistake is reversed (`planReceiptReversal`): its
 *   units are due on the order again.
 *
 * Client-safe.
 */

export const PURCHASE_ORDER_ACTIONS = ["edit", "send", "return_to_draft", "receive", "close", "cancel"] as const;
export type PurchaseOrderAction = (typeof PURCHASE_ORDER_ACTIONS)[number];

/** What each action asks of the caller (a draft's cancel also opens with `purchasing.create`). */
export const PURCHASE_ORDER_ACTION_PERMISSION: Record<PurchaseOrderAction, string> = {
  edit: "purchasing.create",
  send: "purchasing.approve",
  return_to_draft: "purchasing.approve",
  receive: "purchasing.receive",
  close: "purchasing.approve",
  cancel: "purchasing.approve",
};

export interface OrderLineProgress {
  quantity: number;
  receivedQuantity?: number;
}

/** Units of a line still to arrive. */
export function receivableQuantity(line: OrderLineProgress): number {
  return Math.max(0, roundQuantity((Number(line.quantity) || 0) - (Number(line.receivedQuantity) || 0)));
}

export function hasReceipts(lines: readonly OrderLineProgress[]): boolean {
  return lines.some((line) => (Number(line.receivedQuantity) || 0) > 0);
}

/** What an order's status lets anyone do with it, before permissions. */
export function purchaseOrderActions(order: { status: PurchaseOrderStatus; lines: readonly OrderLineProgress[] }): Set<PurchaseOrderAction> {
  const received = hasReceipts(order.lines);
  switch (order.status) {
    case "draft":
      return new Set<PurchaseOrderAction>(["edit", "send", "cancel"]);
    case "sent":
      return new Set<PurchaseOrderAction>(received ? ["receive", "close"] : ["return_to_draft", "receive", "cancel"]);
    case "partially_received":
      return new Set<PurchaseOrderAction>(["receive", "close"]);
    case "received":
      return new Set<PurchaseOrderAction>(["close"]);
    default:
      return new Set<PurchaseOrderAction>();
  }
}

/** Whether this caller may take this action on this order now. */
export function canActOnPurchaseOrder(
  action: PurchaseOrderAction,
  order: { status: PurchaseOrderStatus; lines: readonly OrderLineProgress[] },
  permissions: readonly string[],
): boolean {
  if (!purchaseOrderActions(order).has(action)) return false;
  if (action === "cancel" && order.status === "draft") {
    return hasPermission(permissions, ["purchasing.create", "purchasing.approve"]);
  }
  return hasPermission(permissions, PURCHASE_ORDER_ACTION_PERMISSION[action]);
}

/** Every action this caller may take on this order, for the detail screen's buttons. */
export function allowedPurchaseOrderActions(
  order: { status: PurchaseOrderStatus; lines: readonly OrderLineProgress[] },
  permissions: readonly string[],
): PurchaseOrderAction[] {
  return PURCHASE_ORDER_ACTIONS.filter((action) => canActOnPurchaseOrder(action, order, permissions));
}

/** After a receipt: everything in, or not yet. */
export function statusAfterReceipt(lines: readonly OrderLineProgress[]): Extract<PurchaseOrderStatus, "partially_received" | "received"> {
  return lines.every((line) => receivableQuantity(line) === 0) ? "received" : "partially_received";
}

export interface OrderReceiptLine extends OrderLineProgress {
  id: string;
}

export interface OrderReceiptInput {
  /** The order line's id. */
  lineId: string;
  quantity: number;
}

export interface OrderReceiptPlan {
  /** What this receipt takes from each line (lines with nothing are left out). */
  lines: Array<{ lineId: string; quantity: number }>;
  /** Every line's received quantity after it. */
  received: Map<string, number>;
  status: Extract<PurchaseOrderStatus, "partially_received" | "received">;
}

/**
 * One receipt against an order's lines: input naming the same line is added
 * together, zero lines are ignored, and nothing may take a line past what was
 * ordered. Quantities may carry decimals (a product bought by the kilogram).
 */
export function planOrderReceipt(lines: readonly OrderReceiptLine[], input: readonly OrderReceiptInput[]): OrderReceiptPlan {
  const byLine = new Map<string, number>();
  input.forEach((row, index) => {
    const quantity = roundQuantity(Number(row.quantity) || 0);
    if (quantity < 0) throw new PurchaseRuleError("A quantity cannot be negative", `lines.${index}.quantity`);
    if (quantity === 0) return;
    byLine.set(row.lineId, roundQuantity((byLine.get(row.lineId) ?? 0) + quantity));
  });
  if (byLine.size === 0) throw new PurchaseRuleError("Enter at least one unit that arrived", "lines");

  const known = new Map(lines.map((line) => [line.id, line]));
  const taken: Array<{ lineId: string; quantity: number }> = [];
  for (const [lineId, quantity] of byLine) {
    const line = known.get(lineId);
    if (!line) throw new PurchaseRuleError("A received line is not on this order", "lines");
    const room = receivableQuantity(line);
    if (quantity > room) {
      throw new PurchaseRuleError(
        room === 0 ? "This line has arrived in full" : `Only ${room} more of this line can arrive on this order`,
        `lines.${input.findIndex((row) => row.lineId === lineId)}.quantity`,
      );
    }
    taken.push({ lineId, quantity });
  }

  const received = new Map(
    lines.map((line) => [line.id, roundQuantity((Number(line.receivedQuantity) || 0) + (byLine.get(line.id) ?? 0))]),
  );
  const status = statusAfterReceipt(lines.map((line) => ({ quantity: line.quantity, receivedQuantity: received.get(line.id) })));
  return { lines: taken, received, status };
}

/**
 * A goods receipt undone: what it brought to each order line is due again.
 * The order is `partially_received` while anything else arrived on it, `sent`
 * once nothing has; a closed order stays closed (it was done with by hand).
 * The order can never show less received than the receipt brought.
 */
export function planReceiptReversal(
  order: { status: PurchaseOrderStatus; lines: readonly OrderReceiptLine[] },
  brought: ReadonlyArray<{ lineId: string; quantity: number }>,
): { received: Map<string, number>; status: PurchaseOrderStatus } {
  const back = new Map<string, number>();
  for (const row of brought) back.set(row.lineId, roundQuantity((back.get(row.lineId) ?? 0) + (Number(row.quantity) || 0)));
  const known = new Map(order.lines.map((line) => [line.id, line]));
  for (const [lineId, quantity] of back) {
    const line = known.get(lineId);
    if (!line) throw new PurchaseRuleError("A line of this receipt is not on its order", "lines");
    if (quantity > roundQuantity(Number(line.receivedQuantity) || 0)) {
      throw new PurchaseRuleError("The order shows less received than this receipt brought", "lines");
    }
  }
  const received = new Map(
    order.lines.map((line) => [line.id, roundQuantity((Number(line.receivedQuantity) || 0) - (back.get(line.id) ?? 0))]),
  );
  const status: PurchaseOrderStatus =
    order.status === "closed" ? "closed" : [...received.values()].some((value) => value > 0) ? "partially_received" : "sent";
  return { received, status };
}
