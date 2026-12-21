import { and, asc, eq, inArray, sql } from "drizzle-orm";
import { getDb } from "@/lib/pg/client";
import { customers, deliveries, deliveryLines, locations, salesOrders } from "@/lib/pg/schema";
import { hasPermission } from "@/lib/access/permissions";
import { AuthorizationError } from "@/lib/api/errors";
import { isValidId } from "@/lib/ids";
import { deliveryActions } from "./order-rules";
import { scopeFilterIds, type SalesOrderActor } from "./order-support";

/**
 * CG3 W4-T13 (G2.8, AND-M8): a rider's own sales-order deliveries, beside the restaurant's `listMyDeliveries`. The
 * deliveries given to the person (`deliveries.driver_id`) that are still in hand: ready to leave, or on the way. Each
 * carries what the rider needs at the door (who, where, the phone, the units) and the steps the person may take now.
 * Nothing here is collected at the door: a sales delivery is invoiced as a credit sale, so the list names the delivery
 * note in place of a money line (`collect` is always null).
 *
 * Needs `sales_orders.deliver`; the branch scope narrows the list. Read only; the steps are `deliveries.dispatch`,
 * `deliveries.markDelivered` and `deliveries.cancel`.
 */

export interface MySalesDelivery {
  id: string;
  number: string;
  orderId: string;
  orderNumber: string;
  status: "ready" | "on_the_way";
  method: "pickup" | "own" | "courier";
  customerName: string;
  phone: string | null;
  /** The order's delivery address, as typed. */
  address: string | null;
  fromLocationId: string;
  fromName: string;
  deliveryOn: string | null;
  lines: number;
  units: number;
  note: string | null;
  dispatchedAt: string | null;
  actions: string[];
  /** Sales deliveries collect nothing at the door. */
  collect: null;
}

export async function listMySalesDeliveries(actor: Pick<SalesOrderActor, "userId" | "permissions" | "locationIds">): Promise<{ deliveries: MySalesDelivery[] }> {
  if (!hasPermission(actor.permissions, "sales_orders.deliver")) throw new AuthorizationError("You do not deliver orders");
  if (!actor.userId || !isValidId(actor.userId)) return { deliveries: [] };
  const ids = scopeFilterIds(actor);
  const db = getDb();
  const rows = await db
    .select({ delivery: deliveries, orderNumber: salesOrders.number, address: salesOrders.deliveryAddress, customerName: customers.name, phone: customers.phone, fromName: locations.name })
    .from(deliveries)
    .innerJoin(salesOrders, eq(salesOrders._id, deliveries.orderId))
    .innerJoin(customers, eq(customers._id, salesOrders.customerId))
    .innerJoin(locations, eq(locations._id, deliveries.fromLocationId))
    .where(and(eq(deliveries.driverId, actor.userId.toLowerCase()), inArray(deliveries.status, ["ready", "on_the_way"]), ids === null ? undefined : ids.length ? inArray(salesOrders.locationId, [...ids]) : sql`false`))
    .orderBy(asc(deliveries.deliveryOn), asc(deliveries.createdAt), asc(deliveries._id))
    .limit(200);
  const wanted = rows.map((row) => row.delivery._id);
  const totals = wanted.length
    ? await db
        .select({ id: deliveryLines.deliveryId, lines: sql<number>`count(*)::int`, units: sql<number>`coalesce(sum(${deliveryLines.qty}), 0)`.mapWith(Number) })
        .from(deliveryLines)
        .where(inArray(deliveryLines.deliveryId, wanted))
        .groupBy(deliveryLines.deliveryId)
    : [];
  const totalOf = new Map(totals.map((row) => [row.id, row]));
  return {
    deliveries: rows.map(({ delivery, orderNumber, address, customerName, phone, fromName }): MySalesDelivery => ({
      id: delivery._id,
      number: delivery.number,
      orderId: delivery.orderId,
      orderNumber,
      status: delivery.status as "ready" | "on_the_way",
      method: delivery.method,
      customerName,
      phone: phone ?? null,
      address: address ?? null,
      fromLocationId: delivery.fromLocationId,
      fromName,
      deliveryOn: delivery.deliveryOn,
      lines: totalOf.get(delivery._id)?.lines ?? 0,
      units: totalOf.get(delivery._id)?.units ?? 0,
      note: delivery.note,
      dispatchedAt: delivery.dispatchedAt ? delivery.dispatchedAt.toISOString() : null,
      actions: [...deliveryActions(delivery.status, delivery.method)],
      collect: null,
    })),
  };
}
