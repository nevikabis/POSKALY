import { inArray, sql } from "drizzle-orm";
import { NotFoundError, ValidationError } from "@/lib/api/errors";
import type { AuditContext } from "@/lib/audit";
import { emitEvent } from "@/lib/port-shims/events";
import { isValidId } from "@/lib/ids";
import type { Executor } from "@/lib/pg/transaction";
import { deliveries, deliveryLines, locations, salesOrderLines, salesOrders, type SalesOrderEventJson } from "@/lib/pg/schema";

/**
 * CG3 W3-T9: what the order, delivery and warehouse services share: who is acting, the history entries, the branch
 * scope, the events the developer platform hears.
 */

export interface SalesOrderActor {
  audit: AuditContext;
  /** The staff member; null for the owner without a staff row. */
  userId: string | null;
  /** The member's permission keys (price overrides and credit follow the sale rules). */
  permissions: readonly string[];
  /** Null is every branch; an empty list is deliberately no branches. */
  locationIds?: readonly string[] | null;
}

export type SalesOrderRow = typeof salesOrders.$inferSelect;
export type SalesOrderLineRow = typeof salesOrderLines.$inferSelect;
export type DeliveryRow = typeof deliveries.$inferSelect;
export type DeliveryLineRow = typeof deliveryLines.$inferSelect;

/** A history entry (COM-SO3 History tab, K14 list). */
export function historyEvent(type: string, actor: Pick<SalesOrderActor, "userId">, extra: Record<string, unknown> = {}): SalesOrderEventJson {
  return { type, at: new Date().toISOString(), actor: { userId: actor.userId }, ...extra };
}

/** A branch outside the member's scope is a 404, as a quotation's is. */
export function assertScope(locationId: string, scope: Pick<SalesOrderActor, "locationIds">, what = "Sales order"): void {
  const allowed = scope.locationIds;
  if (allowed !== undefined && allowed !== null && !allowed.includes(locationId)) throw new NotFoundError(what);
}

export function requireId(value: unknown, what: string): string {
  if (typeof value !== "string" || !isValidId(value)) throw new NotFoundError(what);
  return value.toLowerCase();
}

export function cleanText(value: unknown, max: number): string | null {
  if (value === null || value === undefined) return null;
  const text = String(value).trim().slice(0, max);
  return text ? text : null;
}

/** A `YYYY-MM-DD` day, or null; anything else is a field error. */
export function cleanDay(value: unknown, field: string): string | null {
  if (value === null || value === undefined || value === "") return null;
  const day = String(value).trim();
  if (!/^\d{4}-\d{2}-\d{2}$/.test(day) || new Date(`${day}T00:00:00Z`).toISOString().slice(0, 10) !== day) throw new ValidationError({ [field]: ["Enter a valid date"] });
  return day;
}

/** Who may see these branches: the ids a read narrows to (null: no narrowing). */
export function scopeFilterIds(scope: Pick<SalesOrderActor, "locationIds">): readonly string[] | null {
  return scope.locationIds === undefined ? null : scope.locationIds;
}

/** The branches that exist, by id: a name for a screen and a check that an id is real. */
export async function branchNames(executor: Pick<Executor, "select">, ids: readonly string[]): Promise<Map<string, { name: string; kind: string; isActive: boolean }>> {
  const unique = [...new Set(ids.filter((id) => isValidId(id)))];
  if (unique.length === 0) return new Map();
  const rows = await executor.select({ id: locations._id, name: locations.name, kind: sql<string>`'branch'`, isActive: locations.isActive }).from(locations).where(inArray(locations._id, unique));
  return new Map(rows.map((row) => [row.id, { name: row.name, kind: row.kind, isActive: row.isActive }]));
}

/** `sales_order.updated`: the order's status or lines moved (a webhook event; data stays small). */
export async function emitSalesOrderUpdated(executor: Executor, order: Pick<SalesOrderRow, "_id" | "number" | "status" | "customerId">, change: string): Promise<void> {
  await emitEvent(executor, { channel: "dashboard", type: "sales_order.updated" as never, id: order._id, data: { number: order.number, status: order.status, customerId: order.customerId, change } });
}

/** `delivery.completed`: a delivery reached the customer. */
export async function emitDeliveryCompleted(executor: Executor, delivery: Pick<DeliveryRow, "_id" | "number" | "orderId">, orderNumber: string): Promise<void> {
  await emitEvent(executor, { channel: "dashboard", type: "delivery.completed" as never, id: delivery._id, data: { number: delivery.number, orderId: delivery.orderId, orderNumber } });
}


/**
 * BT port wave 2: posmic warehouse-store `placeOptions` (the places an order may ship from). Posify has no warehouses
 * under a branch, so every active branch that keeps stock is one place of its own.
 */
export async function placeOptions(scope: { locationIds?: readonly string[] | null }): Promise<Array<{ id: string; name: string; kind: string; parentId: string | null; parentName: string | null }>> {
  const { and, asc, eq } = await import("drizzle-orm");
  const { getDb } = await import("@/lib/pg/client");
  const ids = scope.locationIds;
  const rows = await getDb()
    .select({ id: locations._id, name: locations.name })
    .from(locations)
    .where(and(eq(locations.isActive, true), eq(locations.stocksInventory, true), ids === null || ids === undefined ? undefined : ids.length ? inArray(locations._id, [...ids]) : sql`false`))
    .orderBy(asc(locations.name));
  return rows.map((row) => ({ ...row, kind: "branch", parentId: null, parentName: null }));
}
