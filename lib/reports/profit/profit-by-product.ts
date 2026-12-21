import "server-only";

import { defineReport, NoParams, resultFrame } from "@/lib/reports/report-module";
import type { ReportRow } from "@/lib/reports/report-types";
import { PROFIT_COLUMNS, PROFIT_NOTES, profitCells, profitTranslate } from "@/lib/reports/profit/profit-table";
import { comboPartsNotes } from "@/lib/reports/sales/combo-facts";
import { foldSaleFactsBy } from "@/lib/reports/sales/sale-facts";

/**
 * Margin by product (each variant its own row): the sales facts' net and
 * the cost the units left at, biggest margin first; rows whose cost is not
 * known sort last and say so. A combo's parts count under their own
 * products, with a note once the business has a combo.
 */
export const profitByProduct = defineReport({
  key: "profit-by-product",
  params: NoParams,
  run: async (input, viewer, clock) => {
    const window = { period: input.period!, timezone: clock.timezone, locationId: input.locationId };
    const [{ product: products, all: [all] }, comboNotes] = await Promise.all([
      foldSaleFactsBy(window, viewer, ["product", "all"], clock.currency),
      comboPartsNotes(),
    ]);
    const marginValue = (row: (typeof products)[number]) => (Math.abs(row.costedNet) > 0 ? row.costedNet - row.cost : Number.NEGATIVE_INFINITY);
    const ordered = products.sort((a, b) => marginValue(b) - marginValue(a) || b.net - a.net);
    const rows: ReportRow[] = ordered.slice(0, input.limit).map((row) => {
      const cells = profitCells(row, clock.currency);
      return {
        cells: { item: row.name ?? "", sku: row.sku ?? "", ...cells },
        translate: profitTranslate(cells),
        href: row.key ? `/products/${row.key}` : undefined,
        style: typeof cells.margin === "number" && cells.margin < 0 ? "warning" : undefined,
      };
    });
    const totals = all ? profitCells(all, clock.currency) : null;
    return {
      ...resultFrame("profit-by-product", input, viewer, clock),
      columns: [{ key: "item", kind: "text" }, { key: "sku", kind: "text" }, ...PROFIT_COLUMNS],
      rows,
      totals: totals ? { ...totals, margin: typeof totals.margin === "number" ? totals.margin : null } : null,
      notes: [...PROFIT_NOTES, ...comboNotes],
      totalRows: ordered.length,
    };
  },
});
