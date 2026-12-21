import "server-only";
import { isValidId } from "@/lib/ids";

import { inArray } from "drizzle-orm";
import { quantizeToCurrency } from "@/lib/intl/money";
import { getDb } from "@/lib/pg/client";
import { customerGroups, customers as customerTable } from "@/lib/pg/schema";
import type { ReportViewer } from "@/lib/reports/report-context";
import { brandNames, categoryNames, customerNames, locationNames, userNames } from "@/lib/reports/report-names";
import type { ReportColumn, ReportRow } from "@/lib/reports/report-types";
import { foldSaleFactsBy, NO_FACTS, type FactRow, type FactTotals, type SaleFactWindow } from "@/lib/reports/sales/sale-facts";

/**
 * The ways a report built on the sales facts can be grouped from its
 * toolbar (`groupBy`), named once for the discount, profit and customer
 * group reports: the label columns, the names looked up for the rows shown,
 * and the fold itself. A customer group is reached through the customer's
 * group today (as a category is through the product's): the facts are folded
 * per customer and the customers summed per group, which is exact because a
 * sale has one customer — its sales and customers add up.
 */

export const FACT_GROUP_BYS = ["product", "category", "brand", "customer", "customerGroup", "location", "staff", "day"] as const;
export type FactGroupBy = (typeof FACT_GROUP_BYS)[number];

export function factLabelColumns(by: FactGroupBy): ReportColumn[] {
  switch (by) {
    case "product":
      return [
        { key: "item", kind: "text" },
        { key: "sku", kind: "text" },
      ];
    case "customer":
      return [
        { key: "customer", kind: "text" },
        { key: "phone", kind: "text" },
      ];
    case "customerGroup":
      return [{ key: "customerGroup", kind: "text" }];
    case "location":
      return [{ key: "branch", kind: "text" }];
    case "day":
      return [{ key: "day", kind: "day" }];
    default:
      return [{ key: by, kind: "text" }];
  }
}

type Labelled = Pick<ReportRow, "cells" | "href" | "translate">;

/** The naming cells of each row, the names looked up once for the rows shown. */
export async function factLabeller(by: FactGroupBy, rows: readonly FactRow[]): Promise<(row: FactRow) => Labelled> {
  const keys = rows.map((row) => row.key);
  switch (by) {
    case "product":
      return (row) => ({ cells: { item: row.name ?? "", sku: row.sku ?? "" }, href: row.key ? `/products/${row.key}` : undefined });
    case "category": {
      const names = await categoryNames(keys);
      return (row) =>
        row.key ? { cells: { category: names.get(String(row.key)) ?? "" } } : { cells: { category: "reports.values.noCategory" }, translate: ["category"] };
    }
    case "brand": {
      const names = await brandNames(keys);
      return (row) => (row.key ? { cells: { brand: names.get(String(row.key)) ?? "" } } : { cells: { brand: "reports.values.noBrand" }, translate: ["brand"] });
    }
    case "customer": {
      const names = await customerNames(keys);
      return (row) => {
        if (!row.key) return { cells: { customer: "reports.values.walkIn", phone: "" }, translate: ["customer"] };
        const customer = names.get(String(row.key));
        return { cells: { customer: customer?.name ?? "", phone: customer?.phone ?? "" }, href: `/customers/${row.key}` };
      };
    }
    case "customerGroup": {
      const names = await customerGroupNames(keys.filter((key) => key !== WALK_IN));
      return (row) => {
        if (row.key === WALK_IN) return { cells: { customerGroup: "reports.values.walkIn" }, translate: ["customerGroup"] };
        if (!row.key) return { cells: { customerGroup: "reports.values.noCustomerGroup" }, translate: ["customerGroup"] };
        return { cells: { customerGroup: names.get(String(row.key)) ?? "" }, href: `/customers?groupId=${row.key}` };
      };
    }
    case "location": {
      const names = await locationNames(keys);
      return (row) => ({ cells: { branch: names.get(String(row.key)) ?? "" } });
    }
    case "staff": {
      const names = await userNames(keys);
      return (row) => ({ cells: { staff: names.get(String(row.key)) ?? "" } });
    }
    case "day":
      return (row) => ({ cells: { day: row.key === null ? "" : String(row.key) } });
  }
}

/** The customer group key of sales without a customer (walk-ins), apart from customers without a group (null). */
export const WALK_IN = "walk-in";

async function customerGroupNames(ids: Iterable<unknown>): Promise<Map<string, string>> {
  const valid = [...new Set([...ids].filter((id) => id && isValidId(String(id))).map((id) => String(id).toLowerCase()))];
  if (valid.length === 0) return new Map();
  const rows = await getDb()
    .select({ _id: customerGroups._id, name: customerGroups.name })
    .from(customerGroups)
    .where(inArray(customerGroups._id, valid));
  return new Map(rows.map((row) => [String(row._id), row.name ?? ""]));
}

/** Two folds added up (rounded figures, so a row's net + tax is still its collected + due). */
export function addFacts(a: FactTotals, b: FactTotals, currency: string): FactTotals {
  const money = (value: number) => quantizeToCurrency(value, currency);
  const net = money(a.net + b.net);
  const tax = money(a.tax + b.tax);
  const collected = money(a.collected + b.collected);
  const credited = money(a.credited + b.credited);
  return {
    sales: a.sales + b.sales,
    customers: a.customers + b.customers,
    qty: Math.round((a.qty + b.qty) * 1000) / 1000,
    net,
    returns: money(a.returns + b.returns),
    tax,
    collected,
    credited,
    due: money(net + tax - collected - credited),
    stillDue: money(a.stillDue + b.stillDue),
    discount: money(a.discount + b.discount),
    cost: money(a.cost + b.cost),
    costedNet: money(a.costedNet + b.costedNet),
    costed: a.costed || b.costed,
  };
}

/** Customer rows summed by each customer's group today; walk-ins on their own row. */
async function byCustomerGroup(customers: FactRow[], currency: string): Promise<FactRow[]> {
  const ids = customers.map((row) => row.key).filter((key): key is string => typeof key === "string" && isValidId(key));
  const groups = new Map(
    (ids.length
      ? await getDb().select({ _id: customerTable._id, groupId: customerTable.groupId }).from(customerTable).where(inArray(customerTable._id, ids))
      : []
    ).map((row) => [String(row._id), row.groupId ? String(row.groupId) : null]),
  );
  const sums = new Map<string | null, FactTotals>();
  for (const row of customers) {
    const group = row.key ? (groups.get(String(row.key)) ?? null) : WALK_IN;
    sums.set(group, addFacts(sums.get(group) ?? NO_FACTS, row, currency));
  }
  return [...sums.entries()].map(([key, totals]) => ({ key, ...totals }));
}

/** The facts folded by `by`, and the totals line (its own fold, so a sale counts once). */
export async function foldFactsBy(
  window: SaleFactWindow,
  viewer: Pick<ReportViewer, "scope">,
  by: FactGroupBy,
  currency: string,
): Promise<{ rows: FactRow[]; all: FactTotals }> {
  const group = by === "customerGroup" ? "customer" : by === "location" ? "branch" : by;
  const folds = await foldSaleFactsBy(window, viewer, [group, "all"], currency);
  const rows = by === "customerGroup" ? await byCustomerGroup(folds[group], currency) : folds[group];
  return { rows, all: folds.all[0] ?? NO_FACTS };
}
