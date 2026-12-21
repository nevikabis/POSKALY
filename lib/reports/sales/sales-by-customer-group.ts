import "server-only";

import { defineReport, NoParams, resultFrame } from "@/lib/reports/report-module";
import { factLabelColumns, factLabeller, foldFactsBy } from "@/lib/reports/sales/fact-groups";
import { SALES_COLUMNS, SALES_NOTE, salesCells, VOIDS_NOTE } from "@/lib/reports/sales/sales-table";
import type { ReportRow } from "@/lib/reports/report-types";

/**
 * Sales by customer group (G3 of the 2026-10-18 report mapping): Wholesale,
 * Retail, VIP side by side, through each customer's group today; walk-ins
 * and customers in no group on their own rows. The sales table's columns,
 * plus how many customers bought.
 */
export const salesByCustomerGroup = defineReport({
  key: "sales-by-customer-group",
  params: NoParams,
  run: async (input, viewer, clock) => {
    const window = { period: input.period!, timezone: clock.timezone, locationId: input.locationId };
    const { rows: folded, all } = await foldFactsBy(window, viewer, "customerGroup", clock.currency);
    const ordered = folded.sort((a, b) => b.net - a.net);
    const shown = ordered.slice(0, input.limit);
    const label = await factLabeller("customerGroup", shown);
    const rows: ReportRow[] = shown.map((row) => {
      const labelled = label(row);
      return { ...labelled, cells: { ...labelled.cells, customers: row.customers, ...salesCells(row, clock.currency) } };
    });
    return {
      ...resultFrame("sales-by-customer-group", input, viewer, clock),
      columns: [...factLabelColumns("customerGroup"), { key: "customers", kind: "number" }, ...SALES_COLUMNS],
      rows,
      totals: { customers: all.customers, ...salesCells(all, clock.currency) },
      notes: [SALES_NOTE, VOIDS_NOTE, { key: "reports.notes.customerGroups" }],
      totalRows: ordered.length,
    };
  },
});
