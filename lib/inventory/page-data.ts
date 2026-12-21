import "server-only";

import { countPendingAdjustments, getStockAdjustment, listStockAdjustments } from "@/lib/inventory/adjustments";
import { getStockCount, listStockCounts } from "@/lib/inventory/counts";
import { canApproveStock, type InventoryViewer } from "@/lib/inventory/inventory-actor";
import { activeStockLocations, allStockLocations, fetchInventoryList } from "@/lib/inventory/inventory-list";
import { inventoryToday } from "@/lib/inventory/inventory-period";
import type {
  AdjustmentListQuery,
  InventoryListQuery,
  LowStockQuery,
  MovementListQuery,
  TransferListQuery,
} from "@/lib/inventory/inventory-schemas";
import { listLowStock } from "@/lib/inventory/low-stock-list";
import { listStockMovements, movementItemLabel } from "@/lib/inventory/stock-movements";
import { countRequestsWaiting } from "@/lib/inventory/transfer-requests";
import { getTransfer, listTransfers } from "@/lib/inventory/transfers";
import { normalizeInventorySettings } from "@/lib/settings/sections/inventory";
import { getSettingsLean } from "@/lib/settings/settings-store";

/**
 * What the Inventory pages (app/[locale]/(app)/inventory) read, one function
 * per page, so a page holds only its guard and its markup and never reaches
 * the database itself. Each reads what the page read before, in the same
 * order; a page's own checks (its permission, a redirect) stay on the
 * page. A missing or out-of-scope document still throws NotFoundError, which
 * the page turns into its 404.
 */

/** Inventory → Stock. */
export async function stockPageData(query: InventoryListQuery, viewer: InventoryViewer) {
  return fetchInventoryList(query, viewer);
}

/** Inventory → Adjustments. */
export async function adjustmentsPageData(query: AdjustmentListQuery, viewer: InventoryViewer) {
  const [list, locations, pendingCount] = await Promise.all([
    listStockAdjustments(query, viewer),
    activeStockLocations(viewer),
    countPendingAdjustments(viewer),
  ]);
  return { list, locations, pendingCount };
}

/** Inventory → Adjustments → New: the branches, and whether the viewer's adjustment will wait for approval. */
export async function newAdjustmentPageData(viewer: InventoryViewer) {
  const [locations, settings] = await Promise.all([activeStockLocations(viewer), getSettingsLean()]);
  const inventory = normalizeInventorySettings(settings.inventory);
  return {
    locations,
    // With "Another person approves" on, an approver's own adjustment waits too (lib/inventory/adjustments.ts).
    approvalRequired: inventory.adjustmentApproval && (!canApproveStock(viewer) || inventory.separateApprover),
  };
}

/** One adjustment. */
export async function adjustmentPageData(id: string, viewer: InventoryViewer) {
  return getStockAdjustment(id, viewer);
}

/** Inventory → Stock counts. */
export async function countsPageData(query: Parameters<typeof listStockCounts>[0], viewer: InventoryViewer) {
  const [list, locations] = await Promise.all([listStockCounts(query, viewer), activeStockLocations(viewer)]);
  return { list, locations };
}

/** Inventory → Stock counts → Start: the branches the viewer may count at. */
export async function newCountPageData(viewer: InventoryViewer) {
  return activeStockLocations(viewer);
}

/** One count sheet. */
export async function countPageData(id: string, viewer: InventoryViewer) {
  return getStockCount(id, viewer);
}

/** Inventory → Low stock. */
export async function lowStockPageData(query: LowStockQuery, viewer: InventoryViewer) {
  const [list, locations] = await Promise.all([listLowStock(query, viewer), activeStockLocations(viewer)]);
  return { list, locations };
}

/** Inventory → Movements: the first page, the branches, the filtered item's name, and today. */
export async function movementsPageData(query: MovementListQuery, viewer: InventoryViewer) {
  const [initial, locations, itemLabel, today] = await Promise.all([
    listStockMovements(query, viewer),
    activeStockLocations(viewer),
    query.productId ? movementItemLabel(query.productId, query.variantId) : Promise.resolve(undefined),
    inventoryToday(),
  ]);
  return { initial, locations, itemLabel, today };
}

/** Inventory → Transfers: the list, every stocking branch, and the requests waiting on the viewer. */
export async function transfersPageData(query: TransferListQuery, viewer: InventoryViewer) {
  const [list, locations, waiting] = await Promise.all([
    listTransfers(query, viewer),
    allStockLocations(),
    countRequestsWaiting(viewer),
  ]);
  return { list, locations, waiting };
}

/**
 * The transfer form's branches (create, request and edit): the ones the viewer
 * works at as the sources, every branch that holds stock as the destinations.
 */
export async function transferFormPageData(viewer: InventoryViewer) {
  const [sources, destinations] = await Promise.all([activeStockLocations(viewer), allStockLocations()]);
  return { sources, destinations };
}

/** One transfer. */
export async function transferPageData(id: string, viewer: InventoryViewer) {
  return getTransfer(id, viewer);
}
