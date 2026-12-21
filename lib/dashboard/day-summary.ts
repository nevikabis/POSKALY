import "server-only";

import { and, eq, gte, lte, sql } from "drizzle-orm";
import { hasPermission } from "@/lib/access/permissions";
import { dashboardLowStock, dashboardRegisters, type DashboardScope } from "@/lib/dashboard/dashboard-data";
import { dashboardKpiExtras } from "@/lib/dashboard/overview-data";
import type { DashboardDays } from "@/lib/dates/dashboard-period";
import { listLowStock } from "@/lib/inventory/low-stock-list";
import { stockValuation } from "@/lib/inventory/valuation";
import { roundQuantity } from "@/lib/inventory/stock-math";
import { quantizeToCurrency } from "@/lib/intl/money";
import { db } from "@/lib/pg/client";
import { expenses, products, productVariants, stockLevels } from "@/lib/pg/schema";
import { TENDER_KINDS } from "@/lib/settings/sections/tenders";
import { branchCondition, periodInstants } from "@/lib/reports/report-context";
import { purchaseSums, type Sum } from "@/lib/reports/purchasing/purchases-by-supplier";
import { averageSale, foldSaleFactsBy, marginOf, NO_FACTS } from "@/lib/reports/sales/sale-facts";
import { moneyByTender } from "@/lib/reports/sales/sales-by-tender";

/**
 * The header's "Today's summary" (2026-10-28): the day's selling, buying,
 * stock, money by way of paying and profit on one screen, for an owner who
 * wants the whole day at a glance. Nothing is counted here: each part reads
 * the report it summarises (sale facts, purchases by supplier, stock
 * valuation, sales by tender), so the modal and the reports always agree.
 * Each part needs the permission its report needs, and is null without it.
 */

export interface DaySummary {
  from: string;
  to: string;
  today: string;
  sales: {
    transactions: number;
    /** List price of what was sold, before discounts and returns. */
    gross: number;
    discount: number;
    returns: number;
    /** After discounts and returns, before tax. */
    net: number;
    tax: number;
    total: number;
    collected: number;
    due: number;
    items: number;
    average: number;
  } | null;
  purchases: {
    receipts: number;
    received: number;
    returns: number;
    net: number;
    billed: number;
    paid: number;
  } | null;
  stock: {
    units: number;
    /** Null without `products.view_cost`. */
    cost: number | null;
    retail: number;
    margin: number | null;
    out: number;
    low: number;
  } | null;
  payments: {
    rows: Array<{ method: string; labelKey: string; in: number; out: number; net: number }>;
    in: number;
    out: number;
    net: number;
  } | null;
  profit: {
    /** Cost of what was sold; only the lines whose cost is known. */
    cost: number;
    gross: number | null;
    grossPercent: number | null;
    expenses: number;
    net: number | null;
    /** The share of net sales whose cost is known. */
    coverage: number | null;
  } | null;
  counts: {
    newCustomers: number | null;
    lowStock: number | null;
    onShift: number | null;
  };
}

const total = (rows: Sum[]) => rows.reduce((sum, row) => sum + row.amount, 0);
const count = (rows: Sum[]) => rows.reduce((sum, row) => sum + row.count, 0);

/** Units on the shelves, and at the shelf price: each level's units at its variant's price, else its product's. */
async function shelfStock({ viewer, locationId }: DashboardScope): Promise<{ units: number; retail: number }> {
  const onShelf = sql`greatest(${stockLevels.onHand}, 0)`;
  const [row] = await db
    .select({
      units: sql<number>`coalesce(sum(${onShelf}), 0)`.mapWith(Number),
      retail: sql<number>`coalesce(sum(${onShelf} * coalesce(${productVariants.price}, ${products.price})), 0)`.mapWith(Number),
    })
    .from(stockLevels)
    .innerJoin(products, eq(products._id, stockLevels.productId))
    .leftJoin(productVariants, eq(productVariants._id, stockLevels.variantId))
    .where(branchCondition(viewer.scope, locationId, stockLevels.locationId));
  return { units: roundQuantity(row?.units ?? 0), retail: Math.round((row?.retail ?? 0) * 100) / 100 };
}

/** Expenses of the days, before their reclaimable tax, voided ones left out. */
async function expensesOf({ viewer, locationId }: DashboardScope, from: string, to: string): Promise<number> {
  const [row] = await db
    .select({ amount: sql<number>`coalesce(sum(${expenses.amount} - ${expenses.taxAmount}), 0)`.mapWith(Number) })
    .from(expenses)
    .where(and(branchCondition(viewer.scope, locationId, expenses.locationId), eq(expenses.status, "active"), gte(expenses.day, from), lte(expenses.day, to)));
  return row?.amount ?? 0;
}

export async function daySummary(scope: DashboardScope & { period: DashboardDays }): Promise<DaySummary> {
  const { viewer, clock, locationId } = scope;
  const { from, to } = scope.period;
  const can = (key: string | string[]) => hasPermission(viewer.permissions, key);
  const money = (amount: number) => quantizeToCurrency(amount, clock.currency);
  const window = { period: { from, to }, timezone: clock.timezone, locationId };
  const canSales = can("reports.sales");
  const canProfit = can("reports.finance") && viewer.canViewCost;
  const { start, end } = periodInstants({ from, to }, clock.timezone);

  const [folds, buying, valuation, shelf, out, tenders, expenseTotal, extras, low, registers] = await Promise.all([
    canSales || canProfit ? foldSaleFactsBy(window, viewer, ["all"], clock.currency) : null,
    can("reports.purchasing") ? purchaseSums((column) => branchCondition(viewer.scope, locationId, column), start, end) : null,
    can("reports.inventory") && viewer.canViewCost ? stockValuation({ groupBy: "location", locationId: locationId ?? undefined }, viewer) : null,
    can("reports.inventory") ? shelfStock(scope) : null,
    can("reports.inventory") ? listLowStock({ page: 1, limit: 1, status: "out", ...(locationId ? { location: locationId } : {}) }, viewer).then((r) => r.total) : null,
    canSales ? moneyByTender(window, viewer) : null,
    canProfit ? expensesOf(scope, from, to) : null,
    canSales ? dashboardKpiExtras(scope) : null,
    can("inventory.view") ? dashboardLowStock(scope) : null,
    can(["sales.view", "reports.sales"]) ? dashboardRegisters(scope) : null,
  ]);

  const facts = folds?.all[0] ?? NO_FACTS;
  const sales: DaySummary["sales"] = canSales
    ? {
        transactions: facts.sales,
        gross: money(facts.net + facts.returns + facts.discount),
        discount: money(facts.discount),
        returns: money(facts.returns),
        net: money(facts.net),
        tax: money(facts.tax),
        total: money(facts.net + facts.tax),
        collected: money(facts.collected),
        due: money(facts.due),
        items: roundQuantity(facts.qty),
        average: averageSale(facts, clock.currency),
      }
    : null;

  const purchases: DaySummary["purchases"] = buying
    ? {
        receipts: count(buying.received),
        received: money(total(buying.received)),
        returns: money(total(buying.returned)),
        net: money(total(buying.received) - total(buying.returned)),
        billed: money(total(buying.billed)),
        paid: money(total(buying.paid)),
      }
    : null;

  let stock: DaySummary["stock"] = null;
  if (shelf) {
    // The valuation's own total: branches, in transit, less what was sold below zero.
    const cost = valuation ? money(valuation.total.value + valuation.inTransit.value + valuation.total.oversoldValue) : null;
    stock = { units: shelf.units, cost, retail: shelf.retail, margin: cost === null ? null : money(shelf.retail - cost), out: out ?? 0, low: low ?? 0 };
  }

  const known: readonly string[] = TENDER_KINDS;
  const payments: DaySummary["payments"] = tenders
    ? {
        rows: tenders.map((row) => ({
          method: row.method,
          labelKey: known.includes(row.method) ? `pos.tenders.${row.method}` : `reports.values.refund_${row.method}`,
          in: money(row.collected),
          out: money(row.refunded),
          net: money(row.collected - row.refunded),
        })),
        in: money(tenders.reduce((sum, row) => sum + row.collected, 0)),
        out: money(tenders.reduce((sum, row) => sum + row.refunded, 0)),
        net: money(tenders.reduce((sum, row) => sum + row.collected - row.refunded, 0)),
      }
    : null;

  let profit: DaySummary["profit"] = null;
  if (canProfit) {
    const margin = marginOf(facts, clock.currency);
    const spent = money(expenseTotal ?? 0);
    profit = {
      cost: money(facts.cost),
      gross: margin.margin,
      grossPercent: margin.marginPercent,
      expenses: spent,
      net: margin.margin === null ? null : money(margin.margin - spent),
      coverage: margin.coverage,
    };
  }

  return {
    from,
    to,
    today: clock.today,
    sales,
    purchases,
    stock,
    payments,
    profit,
    counts: {
      newCustomers: extras?.newCustomers ?? null,
      lowStock: low,
      onShift: registers?.open ?? null,
    },
  };
}
