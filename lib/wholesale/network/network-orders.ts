import { and, desc, eq, inArray, type SQL } from "drizzle-orm";
import { db } from "@/lib/pg/client";
import { customers, salesOrders } from "@/lib/pg/schema";
import type { LocationScope } from "../../access/scope";
import { isValidId } from "../../ids";
import { customerIdsWhere, type NetworkFilter } from "./customer-network";

/**
 * BT W1 Wholesale (D-763; 04-wholesale.md "Territory & area"): the sales orders of the customers a network filter names
 * (trade type, territory, area, rep, parent), newest first, within the viewer's branches. The Sales orders screen stays
 * as it is; this is the wholesale screens' list by place.
 */

export interface NetworkOrderRow {
  id: string;
  number: string;
  status: string;
  customerId: string;
  customerName: string;
  total: number;
  createdAt: string;
}

export async function listNetworkOrders(filter: NetworkFilter & { status?: string | null; locationId?: string | null }, viewer: { scope: LocationScope }): Promise<{ orders: NetworkOrderRow[] }> {
  const where: SQL[] = [];
  const ids = await customerIdsWhere(filter);
  if (ids !== null) {
    if (ids.length === 0) return { orders: [] };
    where.push(inArray(salesOrders.customerId, ids));
  }
  if (filter.status) where.push(eq(salesOrders.status, filter.status as never));
  if (filter.locationId) {
    if (!isValidId(filter.locationId)) return { orders: [] };
    where.push(eq(salesOrders.locationId, filter.locationId.toLowerCase()));
  }
  if (viewer.scope.locationIds !== null) {
    if (viewer.scope.locationIds.length === 0) return { orders: [] };
    where.push(inArray(salesOrders.locationId, [...viewer.scope.locationIds]));
  }
  const limit = Math.min(Math.max(Number(filter.limit ?? 100) || 100, 1), 500);
  const rows = await db
    .select({ id: salesOrders._id, number: salesOrders.number, status: salesOrders.status, customerId: salesOrders.customerId, customerName: customers.name, total: salesOrders.total, createdAt: salesOrders.createdAt })
    .from(salesOrders)
    .innerJoin(customers, eq(customers._id, salesOrders.customerId))
    .where(where.length ? and(...where) : undefined)
    .orderBy(desc(salesOrders.createdAt))
    .limit(limit);
  return {
    orders: rows.map((row) => ({ id: String(row.id), number: row.number, status: String(row.status), customerId: String(row.customerId), customerName: row.customerName, total: Number(row.total), createdAt: row.createdAt.toISOString() })),
  };
}
