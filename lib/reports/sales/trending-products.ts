import "server-only";

import * as z from "zod";
import { addDays } from "@/lib/dates/business-time";
import { quantizeToCurrency } from "@/lib/intl/money";
import { defineReport, resultFrame } from "@/lib/reports/report-module";
import { daysInPeriod } from "@/lib/reports/report-period";
import type { ReportRow } from "@/lib/reports/report-types";
import { comboPartsNotes } from "@/lib/reports/sales/combo-facts";
import { foldSaleFactsBy, type FactRow } from "@/lib/reports/sales/sale-facts";

/**
 * The best sellers (G9 of the 2026-10-18 report mapping): the top 10, 20 or
 * 50 items of the period by net sales or by units, each beside what it did
 * in the same number of days just before — so a rising item and a falling
 * one stand out. An item that did not sell before has no percent (it is
 * new). Each variant is its own row, as in sales by item, and a combo's
 * parts count under their own products.
 */

const productKey = (row: Pick<FactRow, "key" | "variantId">) => `${row.key}:${row.variantId ?? ""}`;

export const trendingProducts = defineReport({
  key: "trending-products",
  params: z.object({ rankBy: z.enum(["net", "qty"]).default("net"), top: z.enum(["10", "20", "50"]).default("20") }),
  run: async (input, viewer, clock) => {
    const period = input.period!;
    const days = daysInPeriod(period.from, period.to);
    const before = { from: addDays(period.from, -days), to: addDays(period.from, -1) };
    const window = { timezone: clock.timezone, locationId: input.locationId };
    const [now, then, comboNotes] = await Promise.all([
      foldSaleFactsBy({ ...window, period }, viewer, ["product"], clock.currency),
      foldSaleFactsBy({ ...window, period: before }, viewer, ["product"], clock.currency),
      comboPartsNotes(),
    ]);
    const previous = new Map(then.product.map((row) => [productKey(row), row]));
    const rank = input.params.rankBy;
    const top = Math.min(Number(input.params.top), input.limit);
    const ranked = now.product.filter((row) => row[rank] > 0).sort((a, b) => b[rank] - a[rank] || b.net - a.net);
    const shown = ranked.slice(0, top);
    const rows: ReportRow[] = shown.map((row, index) => {
      const old = previous.get(productKey(row));
      const was = old?.[rank] ?? 0;
      const change = rank === "net" ? quantizeToCurrency(row.net - was, clock.currency) : Math.round((row.qty - was) * 1000) / 1000;
      return {
        cells: {
          rank: index + 1,
          item: row.name ?? "",
          sku: row.sku ?? "",
          qty: row.qty,
          net: row.net,
          previousQty: old?.qty ?? 0,
          previousNet: old?.net ?? 0,
          change,
          changePercent: was > 0 ? Math.round(((row[rank] - was) / was) * 10000) / 100 : null,
        },
        href: row.key ? `/products/${row.key}` : undefined,
        style: was > 0 && row[rank] < was ? "warning" : undefined,
      };
    });
    const sum = (key: "qty" | "net" | "previousQty" | "previousNet") => rows.reduce((total, row) => total + Number(row.cells[key] ?? 0), 0);
    return {
      ...resultFrame("trending-products", input, viewer, clock),
      columns: [
        { key: "rank", kind: "number" },
        { key: "item", kind: "text" },
        { key: "sku", kind: "text" },
        { key: "qty", kind: "number" },
        { key: "net", kind: "money" },
        { key: "previousQty", kind: "number" },
        { key: "previousNet", kind: "money" },
        { key: "change", label: rank === "net" ? "reports.columns.changeNet" : "reports.columns.changeQty", kind: rank === "net" ? "money" : "number" },
        { key: "changePercent", kind: "percent" },
      ],
      rows,
      totals: {
        qty: Math.round(sum("qty") * 1000) / 1000,
        net: quantizeToCurrency(sum("net"), clock.currency),
        previousQty: Math.round(sum("previousQty") * 1000) / 1000,
        previousNet: quantizeToCurrency(sum("previousNet"), clock.currency),
      },
      notes: [{ key: "reports.notes.trending", values: { from: before.from, to: before.to, days } }, ...comboNotes],
      totalRows: shown.length,
    };
  },
});
