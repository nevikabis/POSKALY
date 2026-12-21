import "server-only";

import type { Translate } from "@/lib/accounting/statements/statement-text";
import { buildCsv } from "@/lib/exports/csv";
import type { InventoryViewer } from "@/lib/inventory/inventory-actor";
import { fetchInventoryList, type InventoryRow } from "@/lib/inventory/inventory-list";
import type { InventoryListQuery } from "@/lib/inventory/inventory-schemas";

/**
 * The inventory list's file (G5): every row the list's filters give inside
 * the viewer's branches, not just the page on screen, with the screen's
 * column names in the reader's language. `buildCsv` keeps a figure a number
 * and leads text a spreadsheet would run as a formula (a product someone
 * named `=HYPERLINK(…)`) with a quote. Value only with `products.view_cost`.
 */

export const INVENTORY_EXPORT_MAX_ROWS = 100_000;

/** Rows read per pass of the list's query: its answer stays far inside one 16 MB document. */
const EXPORT_PAGE = 1_000;

export type InventoryExportQuery = Omit<InventoryListQuery, "page" | "limit">;

export function inventoryExportHeaders(t: Translate, canViewCost: boolean): string[] {
  return [
    t("inventory.list.product", "Product"),
    t("inventory.list.variant", "Variant"),
    t("inventory.list.sku", "SKU"),
    t("inventory.list.barcode", "Barcode"),
    t("inventory.list.branch", "Branch"),
    t("inventory.list.available", "Available"),
    ...(canViewCost ? [t("inventory.list.value", "Value")] : []),
  ];
}

export function inventoryExportRow(row: InventoryRow, branch: string, canViewCost: boolean): unknown[] {
  return [row.productName, row.variantName ?? "", row.sku, row.barcode, branch, row.available, ...(canViewCost ? [row.value ?? ""] : [])];
}

export async function buildInventoryExport(
  query: InventoryExportQuery,
  viewer: InventoryViewer,
  t: Translate,
  { pageSize = EXPORT_PAGE }: { pageSize?: number } = {},
): Promise<{ body: string; count: number; truncated: boolean }> {
  const rows: unknown[][] = [];
  let branch = t("inventory.list.allBranches", "All branches");
  let total = 0;
  for (let page = 1; rows.length < INVENTORY_EXPORT_MAX_ROWS; page += 1) {
    const result = await fetchInventoryList({ ...query, page, limit: pageSize }, viewer);
    if (page === 1) {
      total = result.total;
      const chosen = query.location ? result.locations.find((location) => location._id === query.location) : undefined;
      if (chosen) branch = chosen.name;
    }
    for (const row of result.items.slice(0, INVENTORY_EXPORT_MAX_ROWS - rows.length)) rows.push(inventoryExportRow(row, branch, viewer.canViewCost));
    if (result.items.length < pageSize) break;
  }
  return {
    body: buildCsv(inventoryExportHeaders(t, viewer.canViewCost), rows),
    count: rows.length,
    truncated: total > rows.length,
  };
}
