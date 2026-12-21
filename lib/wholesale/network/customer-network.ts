import { and, asc, eq, ilike, inArray, isNotNull, or, sql, type SQL } from "drizzle-orm";
import { db } from "@/lib/pg/client";
import { customerNetwork, customers, salesAreas, salesTerritories, users as staff } from "@/lib/pg/schema";
import { withTransaction } from "@/lib/pg/transaction";
import { NotFoundError, ValidationError } from "../../api/errors";
import { audit } from "../../audit";
import { tradeTypeLabel } from "../../customers/trade-types";
import { isValidId, newId } from "../../ids";
import { parentAllowed, wouldCycle } from "./network-rules";
import { openAreaOf, repOrNull, type NetworkActor } from "./territories";

/**
 * BT W1 Wholesale (D-763; 04-wholesale.md "Customer type & terms", "Territory & area"): a customer's place in the dealer
 * network: its parent Dealer/Distributor (the rules of `network-rules.ts`: the parent's trade may hold the customer's,
 * no loop), its area (so its territory) and its own rep. The customer's trade type stays D-774's (`customers.trade_type`).
 *
 * The lists the wholesale screens filter by (trade type, territory, area, rep, parent) read this table beside customers.
 */

export interface CustomerPlaceView {
  customerId: string;
  name: string;
  tradeType: string | null;
  tradeLabel: string | null;
  parentId: string | null;
  parentName: string | null;
  areaId: string | null;
  areaName: string | null;
  territoryId: string | null;
  territoryName: string | null;
  /** The customer's own rep, else the area's, else the territory's. */
  repId: string | null;
  repName: string | null;
  ownRepId: string | null;
  /** Customers directly under this one. */
  children: number;
}

export interface NetworkFilter {
  tradeType?: string | null;
  territoryId?: string | null;
  areaId?: string | null;
  repId?: string | null;
  parentId?: string | null;
  search?: string | null;
  limit?: number;
}

async function customerRow(customerId: string) {
  if (!isValidId(customerId)) throw new NotFoundError("Customer not found");
  const [row] = await db.select({ id: customers._id, name: customers.name, tradeType: customers.tradeType }).from(customers).where(eq(customers._id, customerId.toLowerCase())).limit(1);
  if (!row) throw new NotFoundError("Customer not found");
  return { id: String(row.id), name: row.name, tradeType: row.tradeType ?? null };
}

/** The whole network's parent links (customer → parent), for the cycle check and the roll-up. */
export async function parentLinks(): Promise<Map<string, string | null>> {
  const rows = await db.select({ customerId: customerNetwork.customerId, parentId: customerNetwork.parentId }).from(customerNetwork).where(isNotNull(customerNetwork.parentId));
  return new Map(rows.map((row) => [String(row.customerId), row.parentId ? String(row.parentId) : null]));
}

function placeSelect() {
  const parentCustomer = sql`(select p.name from customers p where p.id = ${customerNetwork.parentId})`;
  const children = sql<number>`(select count(*)::int from customer_network c where c.parent_id = ${customers._id})`;
  const territoryRep = sql<string | null>`(select t.rep_id from sales_territories t where t.id = ${salesAreas.territoryId})`;
  const repId = sql<string | null>`coalesce(${customerNetwork.repId}, ${salesAreas.repId}, ${territoryRep})`;
  return {
    customerId: customers._id,
    name: customers.name,
    tradeType: customers.tradeType,
    parentId: customerNetwork.parentId,
    parentName: sql<string | null>`${parentCustomer}`,
    areaId: customerNetwork.areaId,
    areaName: salesAreas.name,
    territoryId: salesAreas.territoryId,
    territoryName: salesTerritories.name,
    repId,
    repName: sql<string | null>`(select s.name from users s where s.id = ${repId})`,
    ownRepId: customerNetwork.repId,
    children,
  };
}

type PlaceRow = { customerId: string; name: string; tradeType: string | null; parentId: string | null; parentName: string | null; areaId: string | null; areaName: string | null; territoryId: string | null; territoryName: string | null; repId: string | null; repName: string | null; ownRepId: string | null; children: number };

function viewOf(row: PlaceRow): CustomerPlaceView {
  return {
    customerId: String(row.customerId),
    name: row.name,
    tradeType: row.tradeType ?? null,
    tradeLabel: row.tradeType ? tradeTypeLabel(row.tradeType) : null,
    parentId: row.parentId ? String(row.parentId) : null,
    parentName: row.parentName ?? null,
    areaId: row.areaId ? String(row.areaId) : null,
    areaName: row.areaName ?? null,
    territoryId: row.territoryId ? String(row.territoryId) : null,
    territoryName: row.territoryName ?? null,
    repId: row.repId ? String(row.repId) : null,
    repName: row.repName ?? null,
    ownRepId: row.ownRepId ? String(row.ownRepId) : null,
    children: Number(row.children ?? 0),
  };
}

function baseQuery(where: SQL | undefined) {
  return db
    .select(placeSelect())
    .from(customers)
    .leftJoin(customerNetwork, eq(customerNetwork.customerId, customers._id))
    .leftJoin(salesAreas, eq(salesAreas._id, customerNetwork.areaId))
    .leftJoin(salesTerritories, eq(salesTerritories._id, salesAreas.territoryId))
    .where(where);
}

/** A customer's place (none set: the customer with empty places). */
export async function customerPlace(customerId: string): Promise<CustomerPlaceView> {
  const customer = await customerRow(customerId);
  const [row] = await baseQuery(eq(customers._id, customer.id)).limit(1);
  return viewOf(row as unknown as PlaceRow);
}

/** The SQL conditions of a network filter over `customers` joined as in `baseQuery` (shared with the orders list). */
function filterWhere(filter: NetworkFilter): SQL[] | null {
  const where: SQL[] = [eq(customers.isActive, true)];
  if (filter.tradeType) where.push(eq(customers.tradeType, String(filter.tradeType).toLowerCase()));
  for (const [key, column] of [["territoryId", salesAreas.territoryId], ["areaId", customerNetwork.areaId], ["parentId", customerNetwork.parentId]] as const) {
    const value = filter[key];
    if (!value) continue;
    if (!isValidId(value)) return null;
    where.push(eq(column, value.toLowerCase()));
  }
  if (filter.repId) {
    const rep = String(filter.repId);
    where.push(sql`coalesce(${customerNetwork.repId}, ${salesAreas.repId}, (select t.rep_id from sales_territories t where t.id = ${salesAreas.territoryId})) = ${rep}`);
  }
  if (filter.search?.trim()) {
    const words = `%${filter.search.trim().replace(/[%_\\]/g, (match) => `\\${match}`)}%`;
    where.push(or(ilike(customers.name, words), ilike(customers.phone, words))!);
  }
  return where;
}

/** The wholesale customer list: by trade type, territory, area, rep, parent and words; the name order, at most 500. */
export async function listNetworkCustomers(filter: NetworkFilter = {}): Promise<{ customers: CustomerPlaceView[] }> {
  const where = filterWhere(filter);
  if (!where) return { customers: [] };
  const limit = Math.min(Math.max(Number(filter.limit ?? 200) || 200, 1), 500);
  const rows = await baseQuery(and(...where)).orderBy(asc(customers.name)).limit(limit);
  return { customers: (rows as unknown as PlaceRow[]).map(viewOf) };
}

/** The ids of the customers a filter names (the orders and reports filters); null: the filter names nothing to narrow by. */
export async function customerIdsWhere(filter: NetworkFilter): Promise<string[] | null> {
  if (!filter.tradeType && !filter.territoryId && !filter.areaId && !filter.repId && !filter.parentId) return null;
  const where = filterWhere(filter);
  if (!where) return [];
  const rows = await db
    .select({ id: customers._id })
    .from(customers)
    .leftJoin(customerNetwork, eq(customerNetwork.customerId, customers._id))
    .leftJoin(salesAreas, eq(salesAreas._id, customerNetwork.areaId))
    // Every customer the filter names, inactive ones too: their past sales still count in a report.
    .where(and(...where.slice(1)));
  return rows.map((row) => String(row.id));
}

export interface CustomerPlaceInput {
  parentId?: string | null;
  areaId?: string | null;
  repId?: string | null;
}

/**
 * Sets a customer's place (each field given replaces the old; null clears it). The parent must be a Dealer or a
 * Distributor whose trade may hold this customer's, and never one below it (no loop). Audited.
 */
export async function setCustomerPlace(customerId: string, input: CustomerPlaceInput, actor: NetworkActor): Promise<CustomerPlaceView> {
  const customer = await customerRow(customerId);
  const set: Partial<typeof customerNetwork.$inferInsert> = {};
  if (input.parentId !== undefined) {
    if (input.parentId === null || input.parentId === "") set.parentId = null;
    else {
      const parentRow = await customerRow(input.parentId).catch(() => {
        throw new ValidationError({ parentId: ["Unknown customer"] });
      });
      const allowed = parentAllowed(customer.tradeType, parentRow.tradeType);
      if (!allowed.ok) throw new ValidationError({ parentId: [allowed.reason] });
      set.parentId = parentRow.id;
    }
  }
  if (input.areaId !== undefined) set.areaId = input.areaId ? (await openAreaOf(input.areaId)).areaId : null;
  if (input.repId !== undefined) set.repId = await repOrNull(input.repId);
  await withTransaction("customer.network", async (tx) => {
    // One writer at a time over the network's links: the cycle check reads the links as they are under the lock.
    await tx.execute(sql`select pg_advisory_xact_lock(hashtext('customer_network'))`);
    const [before] = await tx.select().from(customerNetwork).where(eq(customerNetwork.customerId, customer.id)).limit(1);
    if (set.parentId) {
      const links = await tx.select({ customerId: customerNetwork.customerId, parentId: customerNetwork.parentId }).from(customerNetwork).where(isNotNull(customerNetwork.parentId));
      const parentOf = new Map(links.map((row) => [String(row.customerId), row.parentId ? String(row.parentId) : null]));
      if (wouldCycle(parentOf, customer.id, set.parentId)) throw new ValidationError({ parentId: ["That customer buys under this one: the network would go round in a loop"] });
    }
    const now = new Date();
    if (before) await tx.update(customerNetwork).set({ ...set, setBy: actor.userId, updatedAt: now }).where(eq(customerNetwork._id, before._id));
    else await tx.insert(customerNetwork).values({ _id: newId(), customerId: customer.id, parentId: set.parentId ?? null, areaId: set.areaId ?? null, repId: set.repId ?? null, setBy: actor.userId, createdAt: now, updatedAt: now });
    await audit(
      actor.audit,
      {
        action: "UPDATE",
        resource: "customer",
        resourceId: customer.id,
        resourceName: customer.name,
        changes: { summary: `Set the dealer network place of ${customer.name}`, before: before ? { parentId: before.parentId, areaId: before.areaId, repId: before.repId } : undefined, after: set, fields: Object.keys(set) },
      },
      { tx },
    );
  });
  return customerPlace(customer.id);
}

/** What a sale's promotion check reads of a customer: their trade type and territory (null each when none). */
export async function shopperNetworkFacts(customerId: string | null | undefined): Promise<{ tradeType: string | null; territoryId: string | null }> {
  if (!customerId || !isValidId(customerId)) return { tradeType: null, territoryId: null };
  const [row] = await db
    .select({ tradeType: customers.tradeType, territoryId: salesAreas.territoryId })
    .from(customers)
    .leftJoin(customerNetwork, eq(customerNetwork.customerId, customers._id))
    .leftJoin(salesAreas, eq(salesAreas._id, customerNetwork.areaId))
    .where(eq(customers._id, customerId.toLowerCase()))
    .limit(1);
  return { tradeType: row?.tradeType ?? null, territoryId: row?.territoryId ? String(row.territoryId) : null };
}

/** The reps the screens offer: the business's active staff, by name. */
export async function listReps(): Promise<{ reps: Array<{ id: string; name: string }> }> {
  const rows = await db.select({ id: staff.id, name: staff.name }).from(staff).where(eq(staff.status, "active")).orderBy(asc(staff.name));
  return { reps: rows.map((row) => ({ id: String(row.id), name: row.name })) };
}

/** The customers that may be a parent (Dealers and Distributors), for the screens' picker. */
export async function listParents(): Promise<{ parents: Array<{ id: string; name: string; tradeType: string }> }> {
  const rows = await db
    .select({ id: customers._id, name: customers.name, tradeType: customers.tradeType })
    .from(customers)
    .where(and(eq(customers.isActive, true), inArray(customers.tradeType, ["dealer", "distributor"])))
    .orderBy(asc(customers.name))
    .limit(1000);
  return { parents: rows.map((row) => ({ id: String(row.id), name: row.name, tradeType: String(row.tradeType) })) };
}
