"use client";

import { useCallback } from "react";
import { useLocale, useTranslations } from "next-intl";
import { StatusBadge } from "@/components/common/status-badge";
import { useFallbackTranslator } from "@/hooks/use-fallback-translator";
import type { AdjustmentReason, AdjustmentStatus } from "@/lib/inventory/adjustment-reasons";
import type { StockCountStatus } from "@/lib/inventory/count-rules";
import type { StockMovementKind } from "@/lib/inventory/stock-kinds";
import type { StockStatus } from "@/lib/inventory/stock-status";
import type { TransferLifecycleStatus } from "@/lib/inventory/transfer-rules";

/**
 * Small pieces the inventory screens share: how a quantity reads, the badge
 * for a stock status, and the labels of reasons, statuses and movement kinds.
 * Every label has its English next to its key (`tSafe`), like the catalogue's.
 */

/** A quantity in the viewer's language, up to six decimals (the unit's finest grid). */
export function useFormatQuantity() {
  const locale = useLocale();
  return useCallback(
    (value: number | null | undefined) =>
      value === null || value === undefined ? "—" : new Intl.NumberFormat(locale, { maximumFractionDigits: 6 }).format(value),
    [locale],
  );
}

/** `+3` / `−2` for a signed change. */
export function useFormatSigned() {
  const format = useFormatQuantity();
  return useCallback((value: number) => `${value > 0 ? "+" : value < 0 ? "−" : ""}${format(Math.abs(value))}`, [format]);
}

export function useStockStatusLabel() {
  const tSafe = useFallbackTranslator(useTranslations());
  return useCallback(
    (status: StockStatus) =>
      ({
        in: tSafe("inventory.status.in", "In stock"),
        low: tSafe("inventory.status.low", "Low stock"),
        out: tSafe("inventory.status.out", "Out of stock"),
        negative: tSafe("inventory.status.negative", "Below zero"),
      })[status],
    [tSafe],
  );
}

export function StockStatusBadge({ status, className, look }: { status: StockStatus; className?: string; look?: "pill" | "cell" }) {
  const label = useStockStatusLabel();
  return <StatusBadge domain="stockLevel" state={status} label={label(status)} className={className} look={look} />;
}

export function useAdjustmentReasonLabel() {
  const tSafe = useFallbackTranslator(useTranslations());
  return useCallback(
    (reason: AdjustmentReason) =>
      ({
        correction: tSafe("inventory.reasons.correction", "Correction"),
        damaged: tSafe("inventory.reasons.damaged", "Damaged"),
        expired: tSafe("inventory.reasons.expired", "Expired"),
        lost: tSafe("inventory.reasons.lost", "Lost"),
        theft: tSafe("inventory.reasons.theft", "Theft"),
        found: tSafe("inventory.reasons.found", "Found"),
        internal_use: tSafe("inventory.reasons.internal_use", "Internal use"),
        other: tSafe("inventory.reasons.other", "Other"),
        count: tSafe("inventory.reasons.count", "Stock count"),
        transfer_rejected: tSafe("inventory.reasons.transfer_rejected", "Rejected on transfer"),
      })[reason],
    [tSafe],
  );
}

export function useAdjustmentStatusLabel() {
  const tSafe = useFallbackTranslator(useTranslations());
  return useCallback(
    (status: AdjustmentStatus) =>
      ({
        pending: tSafe("inventory.adjustmentStatus.pending", "Waiting for approval"),
        applied: tSafe("inventory.adjustmentStatus.applied", "Applied"),
        rejected: tSafe("inventory.adjustmentStatus.rejected", "Rejected"),
      })[status],
    [tSafe],
  );
}

export function AdjustmentStatusBadge({ status, look }: { status: AdjustmentStatus; look?: "pill" | "cell" }) {
  const label = useAdjustmentStatusLabel();
  return <StatusBadge domain="adjustment" state={status} label={label(status)} look={look} />;
}

export function useMovementKindLabel() {
  const tSafe = useFallbackTranslator(useTranslations());
  return useCallback(
    (kind: StockMovementKind) =>
      ({
        opening: tSafe("inventory.kinds.opening", "Opening stock"),
        sale: tSafe("inventory.kinds.sale", "Sale"),
        sale_return: tSafe("inventory.kinds.sale_return", "Sale return"),
        purchase_receipt: tSafe("inventory.kinds.purchase_receipt", "Goods received"),
        purchase_return: tSafe("inventory.kinds.purchase_return", "Purchase return"),
        adjustment: tSafe("inventory.kinds.adjustment", "Adjustment"),
        count: tSafe("inventory.kinds.count", "Stock count"),
        transfer_out: tSafe("inventory.kinds.transfer_out", "Transfer out"),
        transfer_in: tSafe("inventory.kinds.transfer_in", "Transfer in"),
        trade_in: tSafe("inventory.kinds.trade_in", "Trade-in"),
        warranty: tSafe("inventory.kinds.warranty", "Warranty claim"),
      })[kind],
    [tSafe],
  );
}

export function useTransferStatusLabel() {
  const tSafe = useFallbackTranslator(useTranslations());
  return useCallback(
    (status: TransferLifecycleStatus) =>
      ({
        requested: tSafe("inventory.transfers.status.requested", "Requested"),
        draft: tSafe("inventory.transfers.status.draft", "Draft"),
        ready_to_ship: tSafe("inventory.transfers.status.ready_to_ship", "Ready to ship"),
        in_transit: tSafe("inventory.transfers.status.in_transit", "In transit"),
        completed: tSafe("inventory.transfers.status.completed", "Completed"),
        cancelled: tSafe("inventory.transfers.status.cancelled", "Cancelled"),
        declined: tSafe("inventory.transfers.status.declined", "Declined"),
      })[status],
    [tSafe],
  );
}

export function TransferStatusBadge({ status, look }: { status: TransferLifecycleStatus; look?: "pill" | "cell" }) {
  const label = useTransferStatusLabel();
  return <StatusBadge domain="transfer" state={status} label={label(status)} look={look} />;
}

export function useCountStatusLabel() {
  const tSafe = useFallbackTranslator(useTranslations());
  return useCallback(
    (status: StockCountStatus) =>
      ({
        counting: tSafe("inventory.counts.status.counting", "Counting"),
        submitted: tSafe("inventory.counts.status.submitted", "Waiting for approval"),
        approved: tSafe("inventory.counts.status.approved", "Applied"),
        cancelled: tSafe("inventory.counts.status.cancelled", "Cancelled"),
      })[status],
    [tSafe],
  );
}

export function CountStatusBadge({ status, look }: { status: StockCountStatus; look?: "pill" | "cell" }) {
  const label = useCountStatusLabel();
  return <StatusBadge domain="stockCount" state={status} label={label(status)} look={look} />;
}
