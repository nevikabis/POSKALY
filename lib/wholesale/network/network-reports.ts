import { and, eq, inArray, isNotNull, sql, type SQL } from "drizzle-orm";
import { db } from "@/lib/pg/client";
import { customerNetwork, customers, saleLines, sales, salesAreas, salesTerritories, users as staff } from "@/lib/pg/schema";
import type { LocationScope } from "../../access/scope";
import { ValidationError } from "../../api/errors";
import { resolveTimeZone } from "../../dates/business-time";
import { isValidId } from "../../ids";
import { getSettingsLean } from "../../settings/settings-store";
import { rollUpTo } from "./network-rules";

/**
 * BT W1 Wholesale (D-763; 04-wholesale.md "Dealer/distributor report"): sales and gross profit over business days, by
 *
 *   dealer       each Dealer with its Sub-dealers' and Retailers' sales rolled up into it (the chain, network-rules.ts);
 *   distributor  each Distributor with everything under it;
 *   territory    by the customer's area's territory;
 *   area         by the customer's area;
 *   rep          by the customer's rep (own, else the area's, else the territory's).
 *
 * Customers outside the grouping fall in one `none` row; walk-in sales are left out (the network is named customers).
 * Voided sales are left out; returns come off (`returned`, and the profit of what came back). Gross profit is the lines'
 * amount after the sale discount less their cost, for what was kept; a line without a cost counts at none
 * (`costCoverage` says how much of the revenue had one). Within the viewer's branches. D-750's `salesByTradeType`
 * stays the report by trade type.
 */

export const NETWORK_REPORT_GROUPS = ["dealer", "distributor", "territory", "area", "rep"] as const;
export type NetworkReportGroup = (typeof NETWORK_REPORT_GROUPS)[number];

const DAY = /^\d{4}-\d{2}-\d{2}$/;
const round2 = (value: number) => Math.round(value * 100) / 100;

export interface NetworkReportRow {
  /** The dealer's, distributor's, territory's, area's or rep's id; `none` for the rest. */
  key: string;
  label: string;
  customers: number;
  sales: number;
  total: number;
  returned: number;
  net: number;
  cost: number;
  grossProfit: number;
  /** Percent of net; null when net is 0. */
  margin: number | null;
  /** Share of the kept revenue whose lines had a cost, percent. */
  costCoverage: number | null;
}

export interface NetworkReportQuery {
  by: NetworkReportGroup;
  fromDay: string;
  toDay: string;
  locationId?: string | null;
  territoryId?: string | null;
  areaId?: string | null;
}

interface CustomerFigures {
  sales: number;
  total: number;
  returned: number;
  revenue: number;
  cost: number;
  costed: number;
}

export async function salesByNetwork(query: NetworkReportQuery, viewer: { scope: LocationScope }): Promise<{ by: NetworkReportGroup; fromDay: string; toDay: string; rows: NetworkReportRow[] }> {
  if (!NETWORK_REPORT_GROUPS.includes(query.by)) throw new ValidationError({ by: ["dealer, distributor, territory, area or rep"] });
  if (!DAY.test(query.fromDay) || !DAY.test(query.toDay) || query.toDay < query.fromDay) throw new ValidationError({ toDay: ["From a day to the same day or a later one"] });
  const empty = { by: query.by, fromDay: query.fromDay, toDay: query.toDay, rows: [] as NetworkReportRow[] };
  const timeZone = resolveTimeZone((await getSettingsLean()).general?.timezone);
  const where: SQL[] = [sql`${sales.status} <> 'voided'`, isNotNull(sales.customerId), sql`(${sales.soldAt} at time zone ${timeZone})::date between ${query.fromDay}::date and ${query.toDay}::date`];
  if (query.locationId) {
    if (!isValidId(query.locationId)) return empty;
    where.push(eq(sales.locationId, query.locationId.toLowerCase()));
  }
  if (viewer.scope.locationIds !== null) {
    if (viewer.scope.locationIds.length === 0) return empty;
    where.push(inArray(sales.locationId, [...viewer.scope.locationIds]));
  }
  const totals = await db
    .select({ customerId: sales.customerId, sales: sql<number>`count(*)::int`, total: sql<string>`coalesce(sum(${sales.total}), 0)`, returned: sql<string>`coalesce(sum(${sales.returnedTotal}), 0)` })
    .from(sales)
    .where(and(...where))
    .groupBy(sales.customerId);
  if (totals.length === 0) return empty;
  const kept = sql`(${saleLines.qty} - ${saleLines.returnedQty}) / nullif(${saleLines.qty}, 0)`;
  const revenue = sql<string>`coalesce(sum((${saleLines.amount} - ${saleLines.saleDiscount}) * ${kept}), 0)`;
  const lines = await db
    .select({
      customerId: sales.customerId,
      revenue,
      cost: sql<string>`coalesce(sum(${saleLines.unitCost} * (${saleLines.qty} - ${saleLines.returnedQty})), 0)`,
      costed: sql<string>`coalesce(sum(case when ${saleLines.unitCost} is null then 0 else (${saleLines.amount} - ${saleLines.saleDiscount}) * ${kept} end), 0)`,
    })
    .from(saleLines)
    .innerJoin(sales, eq(sales._id, saleLines.saleId))
    .where(and(...where))
    .groupBy(sales.customerId);
  const figures = new Map<string, CustomerFigures>();
  for (const row of totals) figures.set(String(row.customerId), { sales: Number(row.sales), total: Number(row.total), returned: Number(row.returned), revenue: 0, cost: 0, costed: 0 });
  for (const row of lines) {
    const entry = figures.get(String(row.customerId));
    if (entry) Object.assign(entry, { revenue: Number(row.revenue), cost: Number(row.cost), costed: Number(row.costed) });
  }

  // Every customer's place, and the network's links for the roll-ups.
  const places = await db
    .select({
      customerId: customers._id,
      tradeType: customers.tradeType,
      parentId: customerNetwork.parentId,
      areaId: customerNetwork.areaId,
      areaName: salesAreas.name,
      territoryId: salesAreas.territoryId,
      territoryName: salesTerritories.name,
      repId: sql<string | null>`coalesce(${customerNetwork.repId}, ${salesAreas.repId}, ${salesTerritories.repId})`,
    })
    .from(customers)
    .leftJoin(customerNetwork, eq(customerNetwork.customerId, customers._id))
    .leftJoin(salesAreas, eq(salesAreas._id, customerNetwork.areaId))
    .leftJoin(salesTerritories, eq(salesTerritories._id, salesAreas.territoryId))
    .where(sql`${customers.tradeType} is not null or ${customerNetwork._id} is not null`);
  const placeOf = new Map(places.map((row) => [String(row.customerId), row]));
  const parentOf = new Map(places.map((row) => [String(row.customerId), row.parentId ? String(row.parentId) : null]));
  const tradeOf = new Map(places.map((row) => [String(row.customerId), row.tradeType ?? null]));
  const names = new Map<string, string>();

  const keyOf = (customerId: string): string | null | undefined => {
    const place = placeOf.get(customerId);
    if (query.territoryId && String(place?.territoryId ?? "") !== query.territoryId.toLowerCase()) return undefined;
    if (query.areaId && String(place?.areaId ?? "") !== query.areaId.toLowerCase()) return undefined;
    switch (query.by) {
      case "dealer":
        return rollUpTo(parentOf, tradeOf, customerId, "dealer");
      case "distributor":
        return rollUpTo(parentOf, tradeOf, customerId, "distributor");
      case "territory":
        if (place?.territoryId) names.set(String(place.territoryId), place.territoryName ?? "");
        return place?.territoryId ? String(place.territoryId) : null;
      case "area":
        if (place?.areaId) names.set(String(place.areaId), place.areaName ?? "");
        return place?.areaId ? String(place.areaId) : null;
      case "rep":
        return place?.repId ? String(place.repId) : null;
    }
  };

  const groups = new Map<string, { customers: Set<string> } & CustomerFigures>();
  for (const [customerId, entry] of figures) {
    const key = keyOf(customerId);
    if (key === undefined) continue; // outside the territory or area asked for
    const bucket = key ?? "none";
    const group = groups.get(bucket) ?? { customers: new Set<string>(), sales: 0, total: 0, returned: 0, revenue: 0, cost: 0, costed: 0 };
    group.customers.add(customerId);
    group.sales += entry.sales;
    group.total += entry.total;
    group.returned += entry.returned;
    group.revenue += entry.revenue;
    group.cost += entry.cost;
    group.costed += entry.costed;
    groups.set(bucket, group);
  }

  const keys = [...groups.keys()].filter((key) => key !== "none");
  if (keys.length && (query.by === "dealer" || query.by === "distributor")) {
    const rows = await db.select({ id: customers._id, name: customers.name }).from(customers).where(inArray(customers._id, keys));
    for (const row of rows) names.set(String(row.id), row.name);
  }
  if (keys.length && query.by === "rep") {
    const rows = await db.select({ id: staff.id, name: staff.name }).from(staff).where(inArray(staff.id, keys));
    for (const row of rows) names.set(String(row.id), row.name);
  }
  const noneLabel: Record<NetworkReportGroup, string> = { dealer: "Not under a dealer", distributor: "Not under a distributor", territory: "No territory", area: "No area", rep: "No rep" };
  const out: NetworkReportRow[] = [...groups.entries()].map(([key, group]) => {
    const total = round2(group.total);
    const returned = round2(group.returned);
    const grossProfit = round2(group.revenue - group.cost);
    const net = round2(total - returned);
    return {
      key,
      label: key === "none" ? noneLabel[query.by] : (names.get(key) ?? key),
      customers: group.customers.size,
      sales: group.sales,
      total,
      returned,
      net,
      cost: round2(group.cost),
      grossProfit,
      margin: group.revenue > 0 ? round2((grossProfit / group.revenue) * 100) : null,
      costCoverage: group.revenue > 0 ? round2((group.costed / group.revenue) * 100) : null,
    };
  });
  out.sort((a, b) => Number(a.key === "none") - Number(b.key === "none") || b.net - a.net || a.label.localeCompare(b.label));
  return { by: query.by, fromDay: query.fromDay, toDay: query.toDay, rows: out };
}
