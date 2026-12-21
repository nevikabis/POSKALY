import type { ReportDocument } from "@/lib/exports/report-document";
import { listDocument, type ListFile } from "@/lib/exports/list-document";
import type { DocumentContext } from "@/lib/accounting/statements/statement-documents";
import type { AdjustmentView } from "@/lib/inventory/adjustments";
import type { StockCountListRow } from "@/lib/inventory/counts";
import type { InventoryRow } from "@/lib/inventory/inventory-list";
import type { LowStockRow } from "@/lib/inventory/low-stock-list";
import type { TransferListRow } from "@/lib/inventory/transfers";

/**
 * The Inventory lists as files (2026-10-27): each list as filtered on the
 * screen, every row up to the export limit, in the list's order and the
 * screen's words, so they offer the same CSV and PDF as every other list
 * (lib/exports/list-document.ts).
 */

const REASON_FALLBACK: Record<AdjustmentView["reason"], string> = {
  correction: "Correction",
  damaged: "Damaged",
  expired: "Expired",
  lost: "Lost",
  theft: "Theft",
  found: "Found",
  internal_use: "Internal use",
  other: "Other",
  count: "Stock count",
  transfer_rejected: "Rejected on transfer",
};

const ADJUSTMENT_STATUS_FALLBACK: Record<AdjustmentView["status"], string> = {
  pending: "Waiting for approval",
  applied: "Applied",
  rejected: "Rejected",
};

export function adjustmentListDocument(file: ListFile<AdjustmentView>, ctx: DocumentContext): ReportDocument {
  const { t } = ctx;
  // The value column only for a viewer who may see costs: the list leaves it out of the rows otherwise.
  const valued = file.rows.some((row) => row.totalValueChange !== undefined);
  return listDocument(
    ctx,
    { title: t("inventory.adjustments.title", "Stock adjustments"), filename: "stock-adjustments", currency: file.currency, period: file.period },
    [
      { key: "number", label: t("inventory.adjustments.number", "Number") },
      { key: "date", label: t("inventory.adjustments.date", "Date"), kind: "day" },
      { key: "branch", label: t("inventory.list.branch", "Branch") },
      { key: "reason", label: t("inventory.adjustments.reason", "Reason") },
      { key: "items", label: t("inventory.adjustments.itemsTitle", "Items"), kind: "number" },
      { key: "units", label: t("inventory.adjustments.units", "Units"), kind: "number" },
      ...(valued ? [{ key: "value", label: t("inventory.list.value", "Value"), kind: "money" as const }] : []),
      { key: "status", label: t("common.status", "Status") },
      { key: "requestedBy", label: t("inventory.adjustments.requestedBy", "Requested by") },
    ],
    file.rows.map((row) => ({
      cells: {
        number: row.number,
        date: file.dayOf(row.createdAt),
        branch: row.locationName,
        reason: t(`inventory.reasons.${row.reason}`, REASON_FALLBACK[row.reason]),
        items: row.lines.length,
        units: row.totalQtyChange,
        ...(valued ? { value: row.totalValueChange ?? null } : {}),
        status: t(`inventory.adjustmentStatus.${row.status}`, ADJUSTMENT_STATUS_FALLBACK[row.status]),
        requestedBy: row.requestedBy.name ?? "",
      },
    })),
  );
}

const TRANSFER_STATUS_FALLBACK: Record<TransferListRow["status"], string> = {
  requested: "Requested",
  draft: "Draft",
  ready_to_ship: "Ready to ship",
  in_transit: "In transit",
  completed: "Completed",
  cancelled: "Cancelled",
  declined: "Declined",
};

export function transferListDocument(file: ListFile<TransferListRow>, ctx: DocumentContext): ReportDocument {
  const { t } = ctx;
  return listDocument(
    ctx,
    { title: t("inventory.transfers.title", "Transfers"), filename: "stock-transfers", currency: file.currency, period: file.period },
    [
      { key: "number", label: t("inventory.transfers.columns.transfer", "Transfer") },
      { key: "updated", label: t("inventory.transfers.columns.updated", "Updated"), kind: "day" },
      { key: "route", label: t("inventory.transfers.columns.route", "From → To") },
      { key: "items", label: t("inventory.transfers.columns.items", "Items"), kind: "number" },
      { key: "units", label: t("inventory.adjustments.units", "Units"), kind: "number" },
      { key: "received", label: t("inventory.transfers.columns.progress", "Received"), kind: "number" },
      { key: "status", label: t("common.status", "Status") },
    ],
    file.rows.map((row) => ({
      cells: {
        number: row.number,
        updated: file.dayOf(row.updatedAt),
        route: `${row.from.name} → ${row.to.name}`,
        items: row.lines,
        units: row.totalUnits,
        received: row.settledUnits,
        status: t(`inventory.transfers.status.${row.status}`, TRANSFER_STATUS_FALLBACK[row.status]),
      },
    })),
  );
}

const COUNT_STATUS_FALLBACK: Record<StockCountListRow["status"], string> = {
  counting: "Counting",
  submitted: "Waiting for approval",
  approved: "Applied",
  cancelled: "Cancelled",
};

export function stockCountListDocument(file: ListFile<StockCountListRow>, ctx: DocumentContext): ReportDocument {
  const { t } = ctx;
  return listDocument(
    ctx,
    { title: t("inventory.counts.title", "Stock counts"), filename: "stock-counts", currency: file.currency, period: file.period },
    [
      { key: "number", label: t("inventory.adjustments.number", "Number") },
      { key: "date", label: t("inventory.adjustments.date", "Date"), kind: "day" },
      { key: "branch", label: t("inventory.list.branch", "Branch") },
      { key: "scope", label: t("inventory.counts.scope", "Scope") },
      { key: "lines", label: t("inventory.adjustments.itemsTitle", "Items"), kind: "number" },
      { key: "counted", label: t("inventory.counts.progress", "Counted"), kind: "number" },
      { key: "differences", label: t("inventory.counts.differences", "Differences"), kind: "number" },
      { key: "status", label: t("common.status", "Status") },
    ],
    file.rows.map((row) => ({
      cells: {
        number: row.number,
        date: file.dayOf(row.createdAt),
        branch: row.location.name,
        scope: row.scope === "full" ? t("inventory.counts.scopeFull", "Full count") : t("inventory.counts.scopePartial", "Partial count"),
        lines: row.summary.lines,
        counted: row.summary.countedLines,
        differences: row.summary.varianceLines,
        status: t(`inventory.counts.status.${row.status}`, COUNT_STATUS_FALLBACK[row.status]),
      },
    })),
  );
}

const STOCK_STATUS_FALLBACK: Record<LowStockRow["status"], string> = {
  in: "In stock",
  low: "Low stock",
  out: "Out of stock",
  negative: "Below zero",
};

export function lowStockListDocument(file: ListFile<LowStockRow>, ctx: DocumentContext): ReportDocument {
  const { t } = ctx;
  return listDocument(
    ctx,
    { title: t("inventory.lowStock.title", "Low stock"), filename: "low-stock", currency: file.currency, period: null },
    [
      { key: "product", label: t("inventory.list.product", "Product") },
      { key: "sku", label: t("inventory.list.sku", "SKU") },
      { key: "branch", label: t("inventory.list.branch", "Branch") },
      { key: "available", label: t("inventory.list.available", "Available"), kind: "number" },
      { key: "status", label: t("common.status", "Status") },
      { key: "reorderPoint", label: t("inventory.lowStock.reorderPoint", "Reorder point"), kind: "number" },
      { key: "shortfall", label: t("inventory.lowStock.shortfall", "Short by"), kind: "number" },
      { key: "incoming", label: t("inventory.list.incoming", "Incoming"), kind: "number" },
      { key: "toOrder", label: t("inventory.lowStock.toOrder", "To order"), kind: "number" },
    ],
    file.rows.map((row) => ({
      cells: {
        product: row.variantName ? `${row.productName} · ${row.variantName}` : row.productName,
        sku: row.sku ?? "",
        branch: row.locationName,
        available: row.onHand,
        status: t(`inventory.status.${row.status}`, STOCK_STATUS_FALLBACK[row.status]),
        reorderPoint: row.reorderPoint,
        shortfall: row.shortfall,
        incoming: row.incoming,
        toOrder: row.toOrder,
      },
    })),
  );
}

/** Inventory → Stock as a PDF: the list's own filters and sort; its CSV stays the data file (inventory-export.ts). */
export function stockListDocument(file: ListFile<InventoryRow>, ctx: DocumentContext): ReportDocument {
  const { t } = ctx;
  // The value column only for a viewer who may see costs: the list leaves it out of the rows otherwise.
  const valued = file.rows.some((row) => row.value !== undefined);
  return listDocument(
    ctx,
    { title: t("inventory.list.title", "Stock"), filename: "stock", currency: file.currency, period: null },
    [
      { key: "product", label: t("inventory.list.product", "Product") },
      { key: "sku", label: t("inventory.list.sku", "SKU") },
      { key: "bin", label: t("inventory.bin.column", "Bin") },
      { key: "status", label: t("common.status", "Status") },
      { key: "available", label: t("inventory.list.available", "Available"), kind: "number" },
      { key: "incoming", label: t("inventory.list.incoming", "Incoming"), kind: "number" },
      { key: "committed", label: t("inventory.list.committed", "Committed"), kind: "number" },
      ...(valued ? [{ key: "value", label: t("inventory.list.value", "Value"), kind: "money" as const }] : []),
    ],
    file.rows.map((row) => ({
      cells: {
        product: row.variantName ? `${row.productName} · ${row.variantName}` : row.productName,
        sku: row.sku,
        bin: row.bin ?? "",
        status: t(`inventory.status.${row.status}`, STOCK_STATUS_FALLBACK[row.status]),
        available: row.available,
        incoming: row.incoming,
        committed: row.committed,
        ...(valued ? { value: row.value ?? null } : {}),
      },
    })),
  );
}
