import "server-only";

import { and, eq } from "drizzle-orm";
import { audit } from "@/lib/audit";
import { ConflictError, NotFoundError } from "@/lib/api/errors";
import { isValidId } from "@/lib/ids";
import { kioskOrders, sales } from "@/lib/pg/schema";
import { withTransaction } from "@/lib/pg/transaction";
import type { PosActor } from "@/lib/pos/pos-actor";
import { decideKioskTransition } from "./order-status";
import { requireKioskTill } from "./order-claims";

export type KioskFulfillmentAction = "ready" | "hand_over";

export interface KioskFulfillmentResult {
  status: "ready" | "handed_over";
  idempotent: boolean;
}

/**
 * Move a settled kiosk order through its saved fulfilment mode.  Every
 * participant that can change a paid kiosk order locks in this order:
 * kiosk_orders first, then its linked sale.  That prevents a void/return
 * path from observing a half-handed-over order.
 */
export async function fulfillKioskOrder(input: {
  actor: PosActor;
  registerId: string;
  orderId: string;
  action: KioskFulfillmentAction;
  now?: Date;
}): Promise<KioskFulfillmentResult> {
  const till = await requireKioskTill(input.actor, input.registerId);
  const now = input.now ?? new Date();
  if (!isValidId(input.orderId)) throw new NotFoundError("Kiosk order");

  const result = await withTransaction(`kiosk.${input.action}`, async (tx) => {
    const [order] = await tx
      .select()
      .from(kioskOrders)
      .where(and(eq(kioskOrders._id, input.orderId), eq(kioskOrders.locationId, till.locationId)))
      .for("update")
      .limit(1);
    if (!order) throw new NotFoundError("Kiosk order");

    if (input.action === "ready" && order.handoverMode !== "separate") {
      throw new ConflictError("This kiosk order was handed over at payment");
    }
    const decision = decideKioskTransition(order.status, input.action, order.handoverMode);
    if (!decision.allowed) throw new ConflictError(decision.reason);
    // A lost response retries the immutable outcome. It stays safe even if a
    // later ordinary return/void has changed the linked sale history.
    if (decision.idempotent) return { status: decision.next as "ready" | "handed_over", idempotent: true };

    // Payment must have produced the one-to-one sale link before fulfilment.
    // This is deliberately the second lock after kiosk_orders.
    if (!order.saleId) throw new ConflictError("This kiosk order has not been paid");
    const [sale] = await tx
      .select({ id: sales._id, kioskOrderId: sales.kioskOrderId, status: sales.status, due: sales.due, paymentStatus: sales.paymentStatus })
      .from(sales)
      .where(eq(sales._id, order.saleId))
      .for("update")
      .limit(1);
    if (!sale || sale.kioskOrderId !== order._id || sale.status !== "completed" || sale.paymentStatus !== "paid" || Number(sale.due) !== 0) {
      throw new ConflictError("The linked kiosk sale is not fully paid");
    }

    const changed = await tx
      .update(kioskOrders)
      .set(input.action === "ready"
        ? { status: "ready", readyAt: now }
        : { status: "handed_over", handedOverAt: now, handedOverBy: input.actor.operator.id })
      .where(and(eq(kioskOrders._id, order._id), eq(kioskOrders.status, order.status)))
      .returning({ status: kioskOrders.status });
    if (changed.length !== 1) throw new ConflictError("This kiosk order changed while it was being fulfilled");
    return { status: decision.next as "ready" | "handed_over", idempotent: false };
  });

  if (!result.idempotent) {
    await audit(input.actor.audit, {
      action: "UPDATE",
      resource: "sale",
      resourceId: input.orderId,
      resourceName: input.orderId,
      changes: { summary: result.status === "ready" ? "Kiosk order marked ready" : "Kiosk order handed over" },
      metadata: { registerId: till.registerId },
    });
  }
  return result;
}
