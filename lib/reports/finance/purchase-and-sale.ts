import "server-only";

import { hasPermission } from "@/lib/access/permissions";
import { quantizeToCurrency } from "@/lib/intl/money";
import { receivablesAging } from "@/lib/receivables/statements";
import { payablesAging } from "@/lib/payables/statements";
import { branchCondition, periodInstants } from "@/lib/reports/report-context";
import { defineReport, NoParams, resultFrame } from "@/lib/reports/report-module";
import type { ReportRow } from "@/lib/reports/report-types";
import { purchaseSums, type Sum } from "@/lib/reports/purchasing/purchases-by-supplier";
import { foldSaleFactsBy, NO_FACTS } from "@/lib/reports/sales/sale-facts";

/**
 * Buying and selling on one page (G4 of the 2026-10-18 report mapping): the
 * period's sales from the sales facts (as every sales report counts them),
 * its buying from the purchasing documents (as purchases by supplier counts
 * them), what the sales left above the goods bought, and — for a viewer who
 * may read money owed — what customers and suppliers owed at the period's
 * end (the agings as of that day; today for a period not over). Each line
 * opens the report it comes from.
 */

export const purchaseAndSale = defineReport({
  key: "purchase-and-sale",
  params: NoParams,
  run: async (input, viewer, clock) => {
    const period = input.period!;
    const { start, end } = periodInstants(period, clock.timezone);
    const owed = hasPermission(viewer.permissions, "reports.finance");
    const asOfDay = period.to < clock.today ? period.to : null;
    const [folds, buying, receivables, payables] = await Promise.all([
      foldSaleFactsBy({ period, timezone: clock.timezone, locationId: input.locationId }, viewer, ["all"], clock.currency),
      purchaseSums((column) => branchCondition(viewer.scope, input.locationId, column), start, end),
      owed ? receivablesAging(viewer, { locationId: input.locationId, asOfDay }) : null,
      owed ? payablesAging(viewer, { locationId: input.locationId, asOfDay }) : null,
    ]);
    const sales = folds.all[0] ?? NO_FACTS;
    const money = (amount: number) => quantizeToCurrency(amount, clock.currency);
    const total = (rows: Sum[]) => money(rows.reduce((sum, row) => sum + row.amount, 0));
    const received = total(buying.received);
    const returned = total(buying.returned);
    const netBought = money(received - returned);
    const range = new URLSearchParams({ from: period.from, to: period.to, ...(input.locationId ? { location: input.locationId } : {}) }).toString();
    const line = (metric: string, amount: number, href?: string, style?: ReportRow["style"]): ReportRow => ({
      cells: { metric: `reports.values.ps_${metric}`, amount },
      translate: ["metric"],
      href,
      style,
    });
    const salesHref = `/reports/sales?report=sales-by-day&${range}`;
    const buyingHref = `/reports/purchasing?report=purchases-by-supplier&${range}`;
    const rows: ReportRow[] = [
      line("netSales", sales.net, salesHref),
      line("salesReturns", sales.returns, salesHref, "muted"),
      line("salesTax", sales.tax, salesHref),
      line("salesTotal", money(sales.net + sales.tax), salesHref),
      line("collected", sales.collected, salesHref),
      line("salesDue", sales.due, salesHref),
      line("received", received, buyingHref),
      line("purchaseReturns", returned, buyingHref, "muted"),
      line("netBought", netBought, buyingHref),
      line("billed", total(buying.billed), buyingHref),
      line("paid", total(buying.paid), `/reports/purchasing?report=supplier-payments&${range}`),
      line("difference", money(sales.net - netBought), undefined, sales.net - netBought < 0 ? "warning" : undefined),
    ];
    if (receivables && payables) {
      const asOf = asOfDay ? `&asOf=${asOfDay}` : "";
      const branch = input.locationId ? `&location=${input.locationId}` : "";
      rows.push(
        line("customersOwe", receivables.totals.aging.total, `/reports/finance?report=receivables-aging${asOf}${branch}`),
        line("owedToSuppliers", payables.totals.aging.total, `/reports/finance?report=payables-aging${asOf}${branch}`),
      );
    }
    return {
      ...resultFrame("purchase-and-sale", input, viewer, clock),
      columns: [
        { key: "metric", kind: "text" },
        { key: "amount", kind: "money" },
      ],
      rows,
      totals: null,
      notes: [{ key: "reports.notes.purchaseAndSale" }, ...(owed ? [{ key: "reports.notes.purchaseAndSaleOwed", values: { day: asOfDay ?? clock.today } }] : [])],
      totalRows: rows.length,
    };
  },
});
