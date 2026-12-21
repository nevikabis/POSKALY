import "server-only";

import * as z from "zod";
import { roundQuantity } from "@/lib/inventory/stock-math";
import { stockValuation as valuationOf } from "@/lib/inventory/valuation";
import { defineReport, resultFrame } from "@/lib/reports/report-module";
import type { ReportRow } from "@/lib/reports/report-types";

/**
 * What the stock is worth, by branch or by category: I1's `stockValuation`
 * (Σ positive on hand × each branch's moving average; units of unknown cost
 * counted apart, never valued), then two lines of the business's own: units
 * in transit between branches, and units sold below zero at their average
 * cost (a negative amount: the books took their cost already). So the total
 * is what the inventory account holds — the books check's own sum. The
 * catalogue already asks for `products.view_cost` with the report key.
 */
export const stockValuation = defineReport({
  key: "stock-valuation",
  params: z.object({ groupBy: z.enum(["location", "category"]).default("location") }),
  run: async (input, viewer, clock) => {
    const groupBy = input.params.groupBy;
    const valuation = await valuationOf({ groupBy, locationId: input.locationId ?? undefined }, viewer);
    const label = groupBy === "location" ? "branch" : "category";
    const branchRows: ReportRow[] = valuation.rows.map((row) => ({
      cells: {
        [label]: row.id ? row.name : "reports.values.noCategory",
        units: row.units,
        value: row.value,
        unknownCostUnits: row.unknownCostUnits,
        negativeUnits: row.negativeUnits,
      },
      translate: row.id ? undefined : [label],
    }));
    const extraRows: ReportRow[] = [];
    // G11: units shipped between branches are in no branch's row, yet still the business's stock.
    const transit = valuation.inTransit;
    if (transit.units > 0) {
      extraRows.push({
        cells: { [label]: "reports.values.inTransit", units: transit.units, value: transit.value, unknownCostUnits: transit.unknownCostUnits, negativeUnits: 0 },
        translate: [label],
      });
    }
    // Units sold below zero: the books already took their cost, so the inventory account is that much lower.
    const { negativeUnits, oversoldValue } = valuation.total;
    if (negativeUnits > 0) {
      extraRows.push({
        cells: { [label]: "reports.values.oversold", units: -negativeUnits, value: oversoldValue, unknownCostUnits: 0, negativeUnits: null },
        translate: [label],
        style: "warning",
      });
    }
    const totals = {
      units: roundQuantity(valuation.total.units + transit.units - negativeUnits),
      value: Math.round((valuation.total.value + transit.value + oversoldValue) * 100) / 100,
      unknownCostUnits: roundQuantity(valuation.total.unknownCostUnits + transit.unknownCostUnits),
      negativeUnits,
    };
    // The business's own lines stay on screen however many branch or category rows there are.
    const rows = [...branchRows.slice(0, Math.max(0, input.limit - extraRows.length)), ...extraRows];
    return {
      ...resultFrame("stock-valuation", input, viewer, clock),
      columns: [
        { key: label, kind: "text" },
        { key: "units", kind: "number" },
        { key: "value", kind: "money" },
        { key: "unknownCostUnits", kind: "number" },
        { key: "negativeUnits", kind: "number" },
      ],
      rows,
      totals,
      notes: [
        { key: "reports.notes.valuation" },
        ...(transit.units > 0 ? [{ key: "reports.notes.valuationTransit" }] : []),
        ...(negativeUnits > 0 ? [{ key: "reports.notes.valuationOversold" }] : []),
      ],
      totalRows: branchRows.length + extraRows.length,
    };
  },
});
