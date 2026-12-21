import "server-only";

import { quantizeToCurrency } from "@/lib/intl/money";
import { defineReport, NoParams, resultFrame } from "@/lib/reports/report-module";
import type { ReportColumn, ReportRow } from "@/lib/reports/report-types";
import { comboSalesBy, type ComboSalesRow } from "@/lib/reports/sales/combo-facts";
import { marginOf } from "@/lib/reports/sales/sale-facts";
import { VOIDS_NOTE } from "@/lib/reports/sales/sales-table";

/**
 * Combo sales (docs/COMBO_PLAN.md §6 Phase 4A, gap B13): each combo, how many
 * went and came back, what its parts would have come to bought one by one,
 * the saving the combo gave, any discount on top, the net, and — for those
 * who may see cost — the cost and the margin. Net sales is the same money
 * the item reports count under the parts (combo-facts.ts), so the two agree.
 * Biggest net first.
 */

function comboCells(row: ComboSalesRow, currency: string, cost: boolean) {
  const { margin, marginPercent } = marginOf(row, currency);
  return {
    sales: row.sales,
    sold: row.sold,
    returned: row.returned,
    listValue: row.list,
    comboSaving: row.saving,
    otherDiscount: quantizeToCurrency(row.list - row.saving - row.net, currency),
    net: row.net,
    ...(cost
      ? {
          cost: margin === null ? null : row.cost,
          margin: margin === null ? "reports.values.marginUnknown" : margin,
          marginPercent,
        }
      : {}),
  };
}

export const comboSales = defineReport({
  key: "combo-sales",
  params: NoParams,
  run: async (input, viewer, clock) => {
    const window = { period: input.period!, timezone: clock.timezone, locationId: input.locationId };
    const { rows: combos, all } = await comboSalesBy(window, viewer, clock.currency);
    const cost = viewer.canViewCost;
    const ordered = combos.sort((a, b) => b.net - a.net || a.name.localeCompare(b.name));
    const rows: ReportRow[] = ordered.slice(0, input.limit).map((row) => {
      const cells = comboCells(row, clock.currency, cost);
      return {
        cells: { item: row.name, sku: row.sku, ...cells },
        href: row.productId ? `/products/${row.productId}` : undefined,
        ...(typeof cells.margin === "string" ? { translate: ["margin"] } : {}),
        style: typeof cells.margin === "number" && cells.margin < 0 ? "warning" : undefined,
      };
    });
    const totals = comboCells(all, clock.currency, cost);
    const columns: ReportColumn[] = [
      { key: "item", kind: "text" },
      { key: "sku", kind: "text" },
      { key: "sales", kind: "number" },
      { key: "sold", label: "reports.columns.combosSold", kind: "number" },
      { key: "returned", label: "reports.columns.combosReturned", kind: "number" },
      { key: "listValue", label: "reports.columns.partsValue", kind: "money" },
      { key: "comboSaving", kind: "money" },
      { key: "otherDiscount", kind: "money" },
      { key: "net", kind: "money" },
      ...(cost
        ? ([
            { key: "cost", kind: "money" },
            { key: "margin", kind: "money" },
            { key: "marginPercent", kind: "percent" },
          ] satisfies ReportColumn[])
        : []),
    ];
    return {
      ...resultFrame("combo-sales", input, viewer, clock),
      columns,
      rows,
      totals: { ...totals, ...(cost ? { margin: typeof totals.margin === "number" ? totals.margin : null } : {}) },
      notes: [{ key: "reports.notes.comboSales" }, ...(cost ? [] : [{ key: "reports.notes.comboSalesNoCost" }]), VOIDS_NOTE],
      totalRows: ordered.length,
    };
  },
});
