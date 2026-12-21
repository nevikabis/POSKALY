import "server-only";

import * as z from "zod";
import { defineReport, resultFrame } from "@/lib/reports/report-module";
import type { ReportRow } from "@/lib/reports/report-types";
import { PROFIT_COLUMNS, PROFIT_NOTES, profitCells, profitTranslate } from "@/lib/reports/profit/profit-table";
import { factLabelColumns, factLabeller, foldFactsBy } from "@/lib/reports/sales/fact-groups";
import type { FactRow } from "@/lib/reports/sales/sale-facts";

/**
 * Margin by category, brand, customer, customer group, branch or cashier
 * (G8 of the 2026-10-18 report mapping): the profit table of profit by item,
 * folded another way. Biggest margin first; rows with no known cost last,
 * saying so.
 */

const BY = ["category", "brand", "customer", "customerGroup", "location", "staff"] as const;

const marginValue = (row: FactRow) => (Math.abs(row.costedNet) > 0 ? row.costedNet - row.cost : Number.NEGATIVE_INFINITY);

export const profitByGroup = defineReport({
  key: "profit-by-group",
  params: z.object({ groupBy: z.enum(BY).default("category") }),
  run: async (input, viewer, clock) => {
    const by = input.params.groupBy;
    const window = { period: input.period!, timezone: clock.timezone, locationId: input.locationId };
    const { rows: folded, all } = await foldFactsBy(window, viewer, by, clock.currency);
    const ordered = folded.sort((a, b) => marginValue(b) - marginValue(a) || b.net - a.net);
    const shown = ordered.slice(0, input.limit);
    const label = await factLabeller(by, shown);
    const rows: ReportRow[] = shown.map((row) => {
      const labelled = label(row);
      const cells = profitCells(row, clock.currency);
      const translate = [...(labelled.translate ?? []), ...(profitTranslate(cells) ?? [])];
      return {
        ...labelled,
        cells: { ...labelled.cells, ...cells },
        translate: translate.length > 0 ? translate : undefined,
        style: typeof cells.margin === "number" && cells.margin < 0 ? "warning" : undefined,
      };
    });
    const totals = profitCells(all, clock.currency);
    return {
      ...resultFrame("profit-by-group", input, viewer, clock),
      columns: [...factLabelColumns(by), ...PROFIT_COLUMNS],
      rows,
      totals: { ...totals, margin: typeof totals.margin === "number" ? totals.margin : null },
      notes: by === "customerGroup" ? [...PROFIT_NOTES, { key: "reports.notes.customerGroups" }] : PROFIT_NOTES,
      totalRows: ordered.length,
    };
  },
});
