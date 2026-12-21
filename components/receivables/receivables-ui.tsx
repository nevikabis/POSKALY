"use client";

import { useCallback } from "react";
import { useTranslations } from "next-intl";
import Link from "@/components/language/link";
import { Badge } from "@/components/ui/badge";
import { StatusBadge } from "@/components/common/status-badge";
import { DateCell } from "@/components/ui/data-table";
import { Label } from "@/components/ui/label";
import { NumberInput } from "@/components/ui/number-input";
import { useMoney } from "@/components/accounting/accounting-ui";
import { useFallbackTranslator } from "@/hooks/use-fallback-translator";
import type { AgingBucket } from "@/lib/accounting/aging";
import type { MoneyMethod } from "@/lib/accounting/money-methods";
import type { DepositDueRow, OpenDueRow } from "@/lib/receivables/customer-receipts";
import type { DueAllocationInput } from "@/lib/receivables/receipt-rules";
import type { CustomerStatementKind } from "@/lib/receivables/statements";
import { cn } from "@/lib/utils";

/**
 * The receivables screens' shared words and pieces: how a receipt was paid,
 * its status, the aging buckets a receivable is read in, a statement row's
 * kind, and the list of a customer's open dues (credit sales and opening
 * dues) with what a receipt puts on each (the receipt form, the till and the
 * "Apply advance" dialog), and their deposit balances, shown only.
 */

/**
 * Receivables age from the due day (Money review, C2 item 2: the sale's day
 * plus the customer's payment terms), as Payables: not yet due, then 1–30,
 * 31–60, 61–90 and over 90 days overdue.
 */
export const RECEIVABLE_BUCKETS = ["current", "d1_30", "d31_60", "d61_90", "over_90"] as const satisfies readonly AgingBucket[];

export function useReceivablesLabels() {
  const t = useTranslations();
  const tSafe = useFallbackTranslator(t);
  const methodLabel = useCallback(
    (method: MoneyMethod) =>
      ({
        cash: tSafe("receivables.methods.cash", "Cash"),
        card: tSafe("receivables.methods.card", "Card"),
        bank: tSafe("receivables.methods.bank", "Bank transfer"),
        manual: tSafe("receivables.methods.manual", "Other"),
      })[method] ?? method,
    [tSafe],
  );
  const statusLabel = useCallback(
    (status: "posted" | "reversed") =>
      ({
        posted: tSafe("receivables.status.posted", "Received"),
        reversed: tSafe("receivables.status.reversed", "Reversed"),
      })[status] ?? status,
    [tSafe],
  );
  const bucketLabel = useCallback(
    (bucket: AgingBucket) =>
      ({
        current: tSafe("receivables.buckets.current", "Not yet due"),
        d1_30: tSafe("receivables.buckets.d1_30", "1–30 days overdue"),
        d31_60: tSafe("receivables.buckets.d31_60", "31–60 days overdue"),
        d61_90: tSafe("receivables.buckets.d61_90", "61–90 days overdue"),
        over_90: tSafe("receivables.buckets.over_90", "Over 90 days overdue"),
      })[bucket] ?? bucket,
    [tSafe],
  );
  const kindLabel = useCallback(
    (kind: CustomerStatementKind) =>
      ({
        opening: tSafe("receivables.statement.kinds.opening", "Opening due"),
        sale: tSafe("receivables.statement.kinds.sale", "Sale left owing"),
        balance: tSafe("receivables.statement.kinds.balance", "Paid at the POS"),
        return: tSafe("receivables.statement.kinds.return", "Return"),
        void: tSafe("receivables.statement.kinds.void", "Sale voided"),
        receipt: tSafe("receivables.statement.kinds.receipt", "Receipt"),
        receipt_reversal: tSafe("receivables.statement.kinds.receipt_reversal", "Receipt reversed"),
        opening_reversal: tSafe("receivables.statement.kinds.opening_reversal", "Opening due reversed"),
        write_off: tSafe("receivables.statement.kinds.write_off", "Written off"),
        write_off_reversal: tSafe("receivables.statement.kinds.write_off_reversal", "Write-off undone"),
        advance_refund: tSafe("receivables.statement.kinds.advance_refund", "Advance paid back"),
        advance_refund_reversal: tSafe("receivables.statement.kinds.advance_refund_reversal", "Advance refund undone"),
      })[kind] ?? kind,
    [tSafe],
  );
  return { t, tSafe, methodLabel, statusLabel, bucketLabel, kindLabel };
}

export function ReceiptStatusBadge({ status, look = "pill" }: { status: "posted" | "reversed"; look?: "pill" | "cell" }) {
  const { statusLabel } = useReceivablesLabels();
  return <StatusBadge domain="receipt" state={status} look={look} label={statusLabel(status)} className="whitespace-nowrap" />;
}

/** What the form put on each due (by its id), as the API takes it: a sale's or an opening due's allocation. */
export function allocationsFor(dues: readonly OpenDueRow[], amounts: Record<string, number>): DueAllocationInput[] {
  return dues
    .filter((due) => (amounts[due.id] ?? 0) > 0)
    .map((due) => (due.kind === "opening_due" ? { openingDueId: due.id, amount: amounts[due.id]! } : { saleId: due.id, amount: amounts[due.id]! }));
}

/**
 * A customer's open dues — credit sales and opening dues — oldest first, each
 * with what this receipt (or advance) puts on it. A due in `blocked` (dated
 * after the receipt) takes nothing: it cannot be paid before it was made.
 */
export function DueAllocationList({
  dues,
  allocations,
  onChange,
  disabled = false,
  blocked,
  idPrefix = "due",
}: {
  dues: OpenDueRow[];
  allocations: Record<string, number>;
  /** By the due's id (a sale's or an opening due's). */
  onChange: (dueId: string, amount: number) => void;
  disabled?: boolean;
  blocked?: ReadonlySet<string>;
  idPrefix?: string;
}) {
  const { tSafe } = useReceivablesLabels();
  const money = useMoney();
  return (
    <ul className="divide-y rounded-md border" data-testid="due-allocations">
      {dues.map((due) => {
        const amount = allocations[due.id] ?? 0;
        const isBlocked = blocked?.has(due.id) ?? false;
        const inputId = `${idPrefix}-${due.id}`;
        const opening = due.kind === "opening_due";
        return (
          <li key={due.id} className="grid gap-2 px-3 py-2 sm:grid-cols-[minmax(0,1fr)_auto] sm:items-center" data-sale={due.number} data-kind={due.kind}>
            <div className="min-w-0">
              <p className="flex flex-wrap items-center gap-x-2 text-sm">
                {opening ? (
                  <span className="font-mono font-medium">{due.number}</span>
                ) : (
                  <Link href={`/sales/${due.id}`} target="_blank" rel="noreferrer" className="font-mono font-medium underline-offset-4 hover:underline">
                    {due.number}
                  </Link>
                )}
                {opening ? (
                  <Badge variant="neutral">
                    {tSafe("receivables.dues.openingDue", "Opening due")}
                  </Badge>
                ) : null}
                <span className="text-ink-3">
                  {tSafe("receivables.dues.owes", "owes {amount}", { amount: money(due.due) })}
                </span>
              </p>
              <p className="text-xs text-muted-foreground">
                <DateCell date={due.soldAt} format="medium" />
                {due.location.name ? ` · ${due.location.name}` : ""}
                {due.total !== due.due ? ` · ${tSafe("receivables.dues.ofTotal", "of {amount}", { amount: money(due.total) })}` : ""}
              </p>
              {isBlocked ? (
                <p className="text-xs text-status-warning-ink">
                  {opening
                    ? tSafe("receivables.dues.datedAfter", "Dated after this payment: it cannot be paid by it")
                    : tSafe("receivables.dues.soldAfter", "Sold after this payment's date: it cannot be paid by it")}
                </p>
              ) : null}
            </div>
            <div className="flex items-center gap-2">
              <Label className="sr-only" htmlFor={inputId}>
                {tSafe("receivables.dues.payOn", "Pay on {number}", { number: due.number })}
              </Label>
              <NumberInput
                id={inputId}
                value={amount}
                min={0}
                max={due.due}
                step={0.01}
                whenEmpty={0}
                inputMode="decimal"
                onValueChange={(next) => onChange(due.id, next ?? 0)}
                className={cn("h-9 w-full text-end tabular-nums sm:w-32", amount > due.due ? "border-status-danger" : "")}
                disabled={disabled || isBlocked}
              />
            </div>
          </li>
        );
      })}
    </ul>
  );
}

/**
 * A customer's deposit balances, shown beside their dues: a receipt does not
 * pay them — the till collects a deposit's balance when the goods are handed
 * over (owner, 2026-10-13).
 */
export function DepositBalances({ deposits }: { deposits: readonly DepositDueRow[] }) {
  const { tSafe } = useReceivablesLabels();
  const money = useMoney();
  if (deposits.length === 0) return null;
  return (
    <div className="rounded-control border border-dashed border-border px-3 py-2 text-small" data-testid="deposit-balances">
      <p className="font-medium">{tSafe("receivables.deposits.title", "Deposit balances")}</p>
      <p className="text-xs text-muted-foreground">
        {tSafe("receivables.deposits.hint", "Collected at the POS when the goods are handed over, not by a receipt.")}
      </p>
      <ul className="mt-1.5 space-y-1">
        {deposits.map((deposit) => (
          <li key={deposit.saleId} className="flex flex-wrap items-baseline justify-between gap-x-3 text-xs">
            <Link href={`/sales/${deposit.saleId}`} target="_blank" rel="noreferrer" className="font-mono underline-offset-4 hover:underline">
              {deposit.number}
            </Link>
            <span className="text-muted-foreground">
              <DateCell date={deposit.soldAt} format="medium" />
              {deposit.location.name ? ` · ${deposit.location.name}` : ""}
            </span>
            <span className="tabular-nums">{tSafe("receivables.dues.owes", "owes {amount}", { amount: money(deposit.due) })}</span>
          </li>
        ))}
      </ul>
    </div>
  );
}
