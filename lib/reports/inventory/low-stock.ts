import "server-only";

import * as z from "zod";
import { listLowStock, type LowStockRow } from "@/lib/inventory/low-stock-list";
import { LOW_STOCK_FILTERS } from "@/lib/inventory/stock-status";
import { defineReport, resultFrame } from "@/lib/reports/report-module";
import type { ReportRow } from "@/lib/reports/report-types";

/**
 * Items at or below their reorder point, per branch: I1's low-stock list
 * (the same decision the low-stock alert makes), read in one page of the
 * report's row limit (one pass, R11), with the units short of the reorder
 * point and where each stands (low, out, below zero: the inventory list's
 * badge and filters).
 */
export const lowStock = defineReport({
  key: "low-stock",
  params: z.object({ status: z.enum(LOW_STOCK_FILTERS).default("all") }),
  run: async (input, viewer, clock) => {
    const result = await listLowStock(
      { page: 1, limit: input.limit, status: input.params.status, ...(input.locationId ? { location: input.locationId } : {}) },
      viewer,
    );
    const items: LowStockRow[] = result.items;
    const total = result.total;
    const rows: ReportRow[] = items.slice(0, input.limit).map((item) => ({
      cells: {
        item: [item.productName, item.variantName].filter(Boolean).join(" — "),
        sku: item.sku ?? "",
        branch: item.locationName,
        status: `inventory.status.${item.status}`,
        onHand: item.onHand,
        reorderPoint: item.reorderPoint,
        shortfall: item.shortfall,
      },
      translate: ["status"],
      href: `/products/${item.productId}`,
      style: item.onHand <= 0 ? "warning" : undefined,
    }));
    return {
      ...resultFrame("low-stock", input, viewer, clock),
      columns: [
        { key: "item", kind: "text" },
        { key: "sku", kind: "text" },
        { key: "branch", kind: "text" },
        { key: "status", kind: "text" },
        { key: "onHand", kind: "number" },
        { key: "reorderPoint", kind: "number" },
        { key: "shortfall", kind: "number" },
      ],
      rows,
      totals: null,
      notes: [{ key: "reports.notes.lowStock" }],
      totalRows: total,
    };
  },
});
