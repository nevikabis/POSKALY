"use client";

import { useCallback, type ReactNode } from "react";
import { useTranslations } from "next-intl";
import { ChevronRight } from "@/components/icons/i/chevron-right";
import Link from "@/components/language/link";
import { StatusBadge } from "@/components/common/status-badge";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { DateCell } from "@/components/ui/data-table";
import { useCurrency } from "@/providers/currency-provider";
import { useFallbackTranslator } from "@/hooks/use-fallback-translator";
import type {
  GoodsReceiptBillingStatus,
  PurchaseOrderStatus,
  PurchaseReturnReason,
  SupplierBillStatus,
} from "@/lib/purchasing/purchase-statuses";
import { cn } from "@/lib/utils";

/**
 * Small pieces the purchasing screens share: the badges and labels of the
 * documents' statuses and a detail page's facts. Every label has its English
 * next to its key (`tSafe`), like the inventory screens'.
 */

export function usePurchaseOrderStatusLabel() {
  const tSafe = useFallbackTranslator(useTranslations());
  return useCallback(
    (status: PurchaseOrderStatus) =>
      ({
        draft: tSafe("purchasing.orderStatus.draft", "Draft"),
        sent: tSafe("purchasing.orderStatus.sent", "Sent"),
        partially_received: tSafe("purchasing.orderStatus.partially_received", "Partly received"),
        received: tSafe("purchasing.orderStatus.received", "Received"),
        closed: tSafe("purchasing.orderStatus.closed", "Closed"),
        cancelled: tSafe("purchasing.orderStatus.cancelled", "Cancelled"),
      })[status],
    [tSafe],
  );
}

export function PurchaseOrderStatusBadge({ status, look }: { status: PurchaseOrderStatus; look?: "pill" | "cell" }) {
  const label = usePurchaseOrderStatusLabel();
  return <StatusBadge domain="purchaseOrder" state={status} label={label(status)} look={look} />;
}

export function useBillingStatusLabel() {
  const tSafe = useFallbackTranslator(useTranslations());
  return useCallback(
    (status: GoodsReceiptBillingStatus) =>
      ({
        unbilled: tSafe("purchasing.billingStatus.unbilled", "Not billed"),
        partially_billed: tSafe("purchasing.billingStatus.partially_billed", "Partly billed"),
        billed: tSafe("purchasing.billingStatus.billed", "Billed"),
      })[status],
    [tSafe],
  );
}

export function BillingStatusBadge({ status, look }: { status: GoodsReceiptBillingStatus; look?: "pill" | "cell" }) {
  const label = useBillingStatusLabel();
  return <StatusBadge domain="goodsReceipt" state={status} label={label(status)} look={look} />;
}

export function useBillStatusLabel() {
  const tSafe = useFallbackTranslator(useTranslations());
  return useCallback(
    (status: SupplierBillStatus | "overdue") =>
      ({
        unpaid: tSafe("purchasing.billStatus.unpaid", "Unpaid"),
        partially_paid: tSafe("purchasing.billStatus.partially_paid", "Partly paid"),
        paid: tSafe("purchasing.billStatus.paid", "Paid"),
        void: tSafe("purchasing.billStatus.void", "Void"),
        overdue: tSafe("purchasing.billStatus.overdue", "Overdue"),
      })[status],
    [tSafe],
  );
}

export function BillStatusBadge({ status, overdue = false, look }: { status: SupplierBillStatus; overdue?: boolean; look?: "pill" | "cell" }) {
  const label = useBillStatusLabel();
  const shown = overdue && status !== "paid" && status !== "void" ? "overdue" : status;
  return <StatusBadge domain="supplierBill" state={shown} label={label(shown)} look={look} />;
}

/** A goods receipt undone: the red badge its lists and pages show in place of its billing status. */
export function ReceiptReversedBadge({ className, look }: { className?: string; look?: "pill" | "cell" }) {
  const tSafe = useFallbackTranslator(useTranslations());
  return <StatusBadge domain="goodsReceipt" state="reversed" label={tSafe("purchasing.receipts.status.reversed", "Reversed")} look={look} className={className} />;
}

export function useReturnReasonLabel() {
  const tSafe = useFallbackTranslator(useTranslations());
  return useCallback(
    (reason: PurchaseReturnReason) =>
      ({
        damaged: tSafe("purchasing.returnReason.damaged", "Damaged"),
        wrong_item: tSafe("purchasing.returnReason.wrong_item", "Wrong item"),
        expired: tSafe("purchasing.returnReason.expired", "Expired"),
        excess: tSafe("purchasing.returnReason.excess", "More than ordered"),
        quality: tSafe("purchasing.returnReason.quality", "Poor quality"),
        other: tSafe("purchasing.returnReason.other", "Other"),
      })[reason],
    [tSafe],
  );
}

/** A labelled value on a detail page. */
export function Fact({ label, value, wide = false }: { label: string; value: ReactNode; wide?: boolean }) {
  return (
    <div className={wide ? "sm:col-span-2 lg:col-span-4" : undefined}>
      <p className="text-caption text-ink-3">{label}</p>
      <div className="mt-0.5 text-body text-foreground">{value}</div>
    </div>
  );
}

/** One row of a record's "Linked documents" list: the document, when, how much, and its status. */
export interface LinkedDocumentRow {
  key: string;
  href: string;
  number: string;
  /** ISO date or date-time of the document; left out, no date is drawn (a bill row, where the list has none). */
  date?: string;
  /** Left out: no amount is drawn (a goods receipt with no value). */
  amount?: number;
  /** A status pill or badge after the date. */
  badge?: ReactNode;
  /** A reversed document's amount is struck through. */
  struck?: boolean;
}

/**
 * The record's one "Linked documents" card (B2): number, date, amount and status per row, each row a link to the
 * document. The card draws nothing when there are no rows. Replaces the loose one-line cards a purchasing record
 * used to stack (Bills, Returns, Goods received, Payments and credits). `title` is left out where a tab or a section
 * already carries the same heading.
 */
export function LinkedDocuments({ title, rows, testId }: { title?: string; rows: readonly LinkedDocumentRow[]; testId?: string }) {
  const { formatPrice } = useCurrency();
  if (rows.length === 0) return null;
  return (
    <Card data-testid={testId}>
      {title ? (
        <CardHeader>
          <CardTitle>{title}</CardTitle>
        </CardHeader>
      ) : null}
      <CardContent>
        <ul className="divide-y divide-border text-small">
          {rows.map((row) => (
            <li key={row.key}>
              <Link href={row.href} className="-mx-3 flex min-h-11 items-center gap-3 rounded-control px-3 py-2 transition-colors hover:bg-muted/50">
                <span className="min-w-0 flex-1 truncate font-mono font-medium">{row.number}</span>
                {row.date ? (
                  <span className="shrink-0 text-ink-2">
                    <DateCell date={row.date} format="medium" />
                  </span>
                ) : null}
                {row.badge ? <span className="shrink-0">{row.badge}</span> : null}
                {row.amount !== undefined ? (
                  <span className={cn("w-24 shrink-0 text-end tabular-nums", row.struck && "text-ink-3 line-through")}>{formatPrice(row.amount)}</span>
                ) : null}
                <ChevronRight aria-hidden className="size-4 shrink-0 text-ink-3 rtl:rotate-180" />
              </Link>
            </li>
          ))}
        </ul>
      </CardContent>
    </Card>
  );
}

/** The amber note a form or a detail page shows above its content. */
export function Notice({ tone = "amber", children, testId }: { tone?: "amber" | "rose" | "sky"; children: ReactNode; testId?: string }) {
  const style =
    tone === "rose"
      ? "border-status-danger-line bg-status-danger-soft text-status-danger-ink"
      : tone === "sky"
        ? "border-status-info-line bg-status-info-soft text-status-info-ink"
        : "border-status-warning-line bg-status-warning-soft text-status-warning-ink";
  return (
    <div className={cn("rounded-control border px-3 py-2 text-small", style)} data-testid={testId}>
      {children}
    </div>
  );
}

/** Today in the browser's zone, "YYYY-MM-DD": a date field's last day where the form has no business day (the server checks again). */
export function localDay(date: Date = new Date()): string {
  const pad = (value: number) => String(value).padStart(2, "0");
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;
}

/** A new key per form opening: a double click or a retried request records one document. */
export function newIdempotencyKey(prefix: string): string {
  return `${prefix}-${crypto.randomUUID()}`;
}
