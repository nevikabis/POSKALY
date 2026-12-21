"use client";

import { useEffect, useState } from "react";
import { AlertTriangle } from "@/components/icons/i/alert-triangle";
import { Banknote } from "@/components/icons/i/banknote";
import { ListChecks } from "@/components/icons/i/list-checks";
import { ListOrdered } from "@/components/icons/i/list-ordered";
import { Loader2 } from "@/components/icons/i/loader-2";
import { Undo2 } from "@/components/icons/i/undo-2";
import Link from "@/components/language/link";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { DateCell } from "@/components/ui/data-table";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { toast } from "@/components/ui/toast-notification";
import { PageHeader } from "@/components/common/page-header";
import { PageShell } from "@/components/common/page-shell";
import { Fact, useMoney } from "@/components/accounting/accounting-ui";
import { generateId } from "@/components/catalog/option-helpers";
import { Notice } from "@/components/purchasing/purchasing-ui";
import { allocationsFor, DueAllocationList, ReceiptStatusBadge, useReceivablesLabels } from "@/components/receivables/receivables-ui";
import { useRouter } from "@/hooks/use-locale-navigation";
import { apiClient, describeApiError } from "@/lib/api/client";
import { quantizeToCurrency } from "@/lib/intl/money";
import type { MoneyAccountOption } from "@/lib/accounting/money-accounts";
import type { CustomerAdvanceRefundView, CustomerReceiptView, OpenDueRow } from "@/lib/receivables/customer-receipts";
import { ReverseReasonDialog } from "@/components/banking/fund-transfers-list";
import { RefundAdvanceDialog } from "@/components/receivables/refund-advance-dialog";
import { allocationTarget, autoAllocateDues } from "@/lib/receivables/receipt-rules";

/**
 * One customer receipt: who paid, how much, into which account, the sales it
 * paid and when, and what is still an advance. Its advance can be applied to
 * the customer's open sales here, or paid back to them (Money review gap 2,
 * `RefundAdvanceDialog`; a refund is undone on its own); the receipt itself
 * is never edited, only reversed (every sale it paid owes that amount again,
 * and what was written off with it too) once no refund of it stands.
 */
export function ReceiptDetail({
  receipt,
  canSeeBooks,
  accounts = [],
  today = null,
}: {
  receipt: CustomerReceiptView;
  canSeeBooks: boolean;
  /** Money review gap 2: the accounts its advance can be paid back from (only for someone who may). */
  accounts?: MoneyAccountOption[];
  /** The business's today, "YYYY-MM-DD" (with `accounts`). */
  today?: string | null;
}) {
  const { tSafe, methodLabel } = useReceivablesLabels();
  const money = useMoney();
  const router = useRouter();
  const [applyOpen, setApplyOpen] = useState(false);
  const [reverseOpen, setReverseOpen] = useState(false);
  const [refundOpen, setRefundOpen] = useState(false);
  const [undoing, setUndoing] = useState<CustomerAdvanceRefundView | null>(null);
  // Each opening mounts its dialog afresh: a clean form and a new Idempotency-Key.
  const [openings, setOpenings] = useState(0);
  const reversed = receipt.status === "reversed";
  const openApply = () => {
    setOpenings((count) => count + 1);
    setApplyOpen(true);
  };
  const openReverse = () => {
    setOpenings((count) => count + 1);
    setReverseOpen(true);
  };
  const openRefund = () => {
    setOpenings((count) => count + 1);
    setRefundOpen(true);
  };

  return (
    <PageShell data-testid="receipt-detail">
      <PageHeader
        title={receipt.number}
        status={<ReceiptStatusBadge status={receipt.status} />}
        description={`${receipt.customer.name} · ${receipt.location.name}`}
        secondary={[
          receipt.can.refund && today ? (
            <Button key="refund" variant="secondary" onClick={openRefund} data-testid="receipt-refund">
              <Banknote className="me-1.5 h-4 w-4" />
              {tSafe("receivables.refund.open", "Pay back advance")}
            </Button>
          ) : undefined,
          receipt.can.reverse ? (
            <Button key="reverse" variant="secondary" onClick={openReverse} data-testid="receipt-reverse">
              <Undo2 className="me-1.5 h-4 w-4" />
              {tSafe("receivables.reverse.open", "Reverse receipt")}
            </Button>
          ) : undefined,
        ]}
        primary={
          receipt.can.apply ? (
            <Button onClick={openApply} data-testid="receipt-apply">
              <ListChecks className="me-1.5 h-4 w-4" />
              {tSafe("receivables.apply.open", "Apply advance")}
            </Button>
          ) : undefined
        }
      />

      {reversed ? (
        <Notice tone="rose" testId="receipt-reversed">
          <p className="font-medium">
            {receipt.reversedAt ? (
              <>
                {tSafe("receivables.detail.reversedOn", "Reversed on")} <DateCell date={receipt.reversedAt} format="long" />
                {receipt.reversedBy ? ` · ${receipt.reversedBy}` : ""}
              </>
            ) : (
              tSafe("receivables.status.reversed", "Reversed")
            )}
          </p>
          {receipt.reversalReason ? <p className="mt-0.5">{receipt.reversalReason}</p> : null}
          <p className="mt-1 text-xs">{tSafe("receivables.detail.reversedHintDues", "Everything it paid is owed again, and its advance is gone.")}</p>
        </Notice>
      ) : null}

      <Card>
        <CardHeader>
          <CardTitle>{tSafe("receivables.detail.details", "Details")}</CardTitle>
        </CardHeader>
        <CardContent className="grid gap-3 text-sm sm:grid-cols-2 lg:grid-cols-3">
          <Fact
            label={tSafe("receivables.receipts.customer", "Customer")}
            value={
              <Link href={`/customers/${receipt.customer.id}`} className="text-action-ink underline-offset-4 hover:underline">
                {receipt.customer.name}
              </Link>
            }
          />
          <Fact label={tSafe("receivables.receipts.amount", "Amount")} value={<span className="tabular-nums">{money(receipt.amount)}</span>} />
          <Fact label={tSafe("receivables.form.day", "Received on")} value={<DateCell date={receipt.receivedAt} format="medium" />} />
          <Fact label={tSafe("receivables.receipts.method", "Method")} value={methodLabel(receipt.method)} />
          <Fact
            label={tSafe("receivables.form.account", "Into account")}
            value={
              canSeeBooks ? (
                <Link href={`/accounting/ledger?account=${receipt.account.id}`} className="underline-offset-4 hover:underline">
                  <span className="font-mono text-xs text-muted-foreground">{receipt.account.code}</span> {receipt.account.name}
                </Link>
              ) : (
                <>
                  <span className="font-mono text-xs text-muted-foreground">{receipt.account.code}</span> {receipt.account.name}
                </>
              )
            }
          />
          <Fact
            label={tSafe("receivables.form.branch", "Received at branch")}
            value={
              <>
                {receipt.location.name}
                <span className="ms-1 text-xs font-normal text-muted-foreground">
                  {receipt.channel === "pos" ? tSafe("receivables.detail.atTill", "at the POS") : tSafe("receivables.detail.backOffice", "in the back office")}
                </span>
              </>
            }
          />
          {receipt.reference ? <Fact label={tSafe("receivables.form.reference", "Reference")} value={receipt.reference} /> : null}
          <Fact
            label={tSafe("receivables.detail.recorded", "Recorded")}
            value={
              <>
                <DateCell date={receipt.createdAt} format="long" />
                {receipt.createdBy ? ` · ${receipt.createdBy}` : ""}
              </>
            }
          />
          {receipt.note ? <Fact label={tSafe("receivables.form.note", "Note")} value={<span className="whitespace-pre-wrap font-normal">{receipt.note}</span>} wide /> : null}
        </CardContent>
      </Card>

      <Card>
        <CardHeader>
          <CardTitle>{tSafe("receivables.detail.paidDues", "What it paid")}</CardTitle>
        </CardHeader>
        <CardContent className="space-y-3">
          {receipt.allocations.length === 0 ? (
            <p className="text-sm text-muted-foreground">{tSafe("receivables.detail.noneApplied", "Not applied to anything owed yet.")}</p>
          ) : (
            <ul className="divide-y rounded-md border text-sm" data-testid="receipt-allocations">
              {receipt.allocations.map((row) => (
                <li key={row.id} className="grid grid-cols-[minmax(0,1fr)_auto] items-center gap-x-3 gap-y-0.5 px-3 py-2">
                  {row.saleId ? (
                    <Link href={`/sales/${row.saleId}`} className={`font-mono font-medium underline-offset-4 hover:underline ${reversed ? "line-through" : ""}`}>
                      {row.saleNumber}
                    </Link>
                  ) : (
                    <Link
                      href={`/customers/${receipt.customer.id}`}
                      className={`font-mono font-medium underline-offset-4 hover:underline ${reversed ? "line-through" : ""}`}
                      title={tSafe("receivables.dues.openingDue", "Opening due")}
                    >
                      {row.saleNumber}
                    </Link>
                  )}
                  <span className={`text-end tabular-nums ${reversed ? "text-muted-foreground line-through" : ""}`}>{money(row.amount)}</span>
                  <span className="col-span-2 text-xs text-muted-foreground">
                    {row.batch === "receipt" ? tSafe("receivables.detail.withReceipt", "With the receipt") : tSafe("receivables.detail.fromAdvance", "From the advance")}
                    {" · "}
                    <DateCell date={row.at} format="long" />
                    {row.by ? ` · ${row.by}` : ""}
                  </span>
                </li>
              ))}
            </ul>
          )}
          <dl className="ms-auto grid max-w-xs grid-cols-2 gap-x-6 gap-y-1 text-sm">
            <dt className="text-muted-foreground">{tSafe("receivables.receipts.applied", "Applied")}</dt>
            <dd className="text-end tabular-nums">{money(receipt.allocatedAmount)}</dd>
            {receipt.refundedAmount > 0 ? (
              <>
                <dt className="text-muted-foreground">{tSafe("receivables.refund.paidBack", "Paid back")}</dt>
                <dd className="text-end tabular-nums" data-testid="receipt-refunded">
                  {money(receipt.refundedAmount)}
                </dd>
              </>
            ) : null}
            <dt className="text-muted-foreground">{tSafe("receivables.receipts.advance", "Advance")}</dt>
            <dd className="text-end tabular-nums" data-testid="receipt-unallocated">
              {money(receipt.unallocatedAmount)}
            </dd>
          </dl>
          {receipt.writeOffs.length > 0 ? (
            <ul className="space-y-1 text-xs text-muted-foreground" data-testid="receipt-write-offs">
              {receipt.writeOffs.map((row) => (
                <li key={row.id} className={row.status === "reversed" ? "line-through" : ""}>
                  {tSafe("receivables.writeOff.withReceipt", "{amount} written off with it ({dues}): {reason}", {
                    amount: money(row.amount),
                    dues: row.dues.join(", "),
                    reason: row.reason,
                  })}
                </li>
              ))}
            </ul>
          ) : null}
          {!reversed && receipt.unallocatedAmount > 0 && !receipt.can.apply ? (
            <p className="text-xs text-muted-foreground">
              {tSafe("receivables.detail.advanceHint", "The advance waits for a later sale of this customer's.")}
            </p>
          ) : null}
        </CardContent>
      </Card>

      {receipt.refunds.length > 0 ? (
        <Card>
          <CardHeader>
            <CardTitle>{tSafe("receivables.refund.title", "Advance paid back")}</CardTitle>
          </CardHeader>
          <CardContent>
            <ul className="divide-y rounded-md border text-sm" data-testid="receipt-refunds">
              {receipt.refunds.map((row) => {
                const undone = Boolean(row.reversedAt);
                return (
                  <li key={row.id} className="grid grid-cols-[minmax(0,1fr)_auto_auto] items-center gap-x-3 gap-y-0.5 px-3 py-2">
                    <div className="min-w-0">
                      <p className={undone ? "line-through" : ""}>
                        {methodLabel(row.method)} · <span className="font-mono text-xs text-muted-foreground">{row.account.code}</span> {row.account.name}
                        {row.reference ? ` · ${row.reference}` : ""}
                      </p>
                      <p className="text-xs text-muted-foreground">
                        <DateCell date={row.at} format="long" />
                        {row.by ? ` · ${row.by}` : ""} · {row.reason}
                      </p>
                      {undone ? (
                        <p className="text-xs text-status-danger-ink">
                          {tSafe("receivables.refund.undoneOn", "Undone")} <DateCell date={row.reversedAt!} format="long" />
                          {row.reversedBy ? ` · ${row.reversedBy}` : ""}
                          {row.reversalReason ? ` · ${row.reversalReason}` : ""}
                        </p>
                      ) : null}
                    </div>
                    <span className={`text-end tabular-nums ${undone ? "text-muted-foreground line-through" : ""}`}>{money(row.amount)}</span>
                    {receipt.can.reverseRefund && !undone ? (
                      <Button type="button" size="sm" variant="ghost" onClick={() => setUndoing(row)} data-testid="receipt-refund-reverse">
                        <Undo2 className="me-1.5 h-4 w-4" />
                        {tSafe("receivables.refund.undo", "Undo")}
                      </Button>
                    ) : (
                      <span />
                    )}
                  </li>
                );
              })}
            </ul>
            {!reversed && receipt.can.reverseRefund ? (
              <p className="mt-2 text-xs text-muted-foreground">
                {tSafe("receivables.refund.blocksReverse", "A receipt with money paid back is reversed only after that refund is undone.")}
              </p>
            ) : null}
          </CardContent>
        </Card>
      ) : null}

      {receipt.can.apply ? <ApplyAdvanceDialog key={`apply-${openings}`} receipt={receipt} open={applyOpen} onOpenChange={setApplyOpen} /> : null}
      {receipt.can.refund && today ? (
        <RefundAdvanceDialog key={`refund-${openings}`} receipt={receipt} accounts={accounts} today={today} open={refundOpen} onOpenChange={setRefundOpen} />
      ) : null}
      <ReverseReasonDialog
        open={Boolean(undoing)}
        onOpenChange={(open) => (open ? undefined : setUndoing(null))}
        title={tSafe("receivables.refund.undoTitle", "Undo this refund?")}
        description={tSafe("receivables.refund.undoHint", "Its amount goes back on the advance, and the books get the mirror of its journal, dated now. Only if the money never left.")}
        confirmLabel={tSafe("receivables.refund.undo", "Undo")}
        reasonLabel={tSafe("receivables.refund.undoReason", "Why is it undone?")}
        onConfirm={async (reason, requestKey) => {
          if (!undoing) return false;
          try {
            await apiClient.post(`/api/accounting/receipts/${receipt.id}/refunds/${undoing.id}/reverse`, { reason }, { headers: { "Idempotency-Key": requestKey } });
            toast.success(tSafe("receivables.refund.undone", "The refund was undone"));
            setUndoing(null);
            router.refresh();
            return true;
          } catch (caught) {
            toast.error(describeApiError(caught, tSafe("receivables.refund.undoFailed", "The refund was not undone")));
            return false;
          }
        }}
      />
      {receipt.can.reverse ? <ReverseReceiptDialog key={`reverse-${openings}`} receipt={receipt} open={reverseOpen} onOpenChange={setReverseOpen} /> : null}
    </PageShell>
  );
}

/** Puts what a receipt left as an advance on the customer's open sales. No money moves: the sales' dues come down. */
function ApplyAdvanceDialog({ receipt, open, onOpenChange }: { receipt: CustomerReceiptView; open: boolean; onOpenChange: (open: boolean) => void }) {
  const { t, tSafe } = useReceivablesLabels();
  const money = useMoney();
  const router = useRouter();
  const [dues, setDues] = useState<OpenDueRow[]>([]);
  const [allocations, setAllocations] = useState<Record<string, number>>({});
  // Mounted afresh for each opening (its key), so it starts loading when it starts open.
  const [loading, setLoading] = useState(open);
  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  // One key per opening: a double click, or a retry after a lost answer, applies once.
  const [key] = useState(() => `receipt-apply-${generateId()}`);
  const q = (value: number) => quantizeToCurrency(value, receipt.currency);

  useEffect(() => {
    if (!open) return;
    let live = true;
    apiClient
      .get<{ currency: string; dues: OpenDueRow[]; advance: number }>("/api/accounting/receipts/open", { query: { customerId: receipt.customer.id } })
      .then((data) => live && setDues(data.dues))
      .catch((caught: unknown) => {
        if (!live) return;
        setDues([]);
        setError(describeApiError(caught, tSafe("receivables.form.duesFailed", "The customer's dues could not be loaded")));
      })
      .finally(() => live && setLoading(false));
    return () => {
      live = false;
    };
  }, [open, receipt.customer.id, tSafe]);

  const allocated = q(dues.reduce((sum, due) => sum + (allocations[due.id] || 0), 0));
  const over = allocated > receipt.unallocatedAmount || dues.some((due) => (allocations[due.id] ?? 0) > due.due);
  const left = q(receipt.unallocatedAmount - allocated);

  const fillOldestFirst = () => {
    const plan = autoAllocateDues({
      available: receipt.unallocatedAmount,
      dues: dues.map((due) => ({ id: due.id, kind: due.kind, customerId: receipt.customer.id, due: due.due, soldAt: due.soldAt, number: due.number })),
      currency: receipt.currency,
    });
    setAllocations(Object.fromEntries(plan.allocations.map((row) => [allocationTarget(row), row.amount])));
  };

  const submit = async () => {
    setSaving(true);
    try {
      await apiClient.post(
        `/api/accounting/receipts/${receipt.id}/apply`,
        {
          allocations: allocationsFor(dues, allocations).map((row) => ({ ...row, amount: q(row.amount) })),
          autoAllocate: false,
        },
        { headers: { "Idempotency-Key": key } },
      );
      toast.success(tSafe("receivables.apply.doneDues", "{amount} of the advance is on what they owed", { amount: money(allocated) }));
      onOpenChange(false);
      router.refresh();
    } catch (caught) {
      toast.error(describeApiError(caught, tSafe("receivables.apply.failed", "The advance was not applied")));
    } finally {
      setSaving(false);
    }
  };

  return (
    <Dialog open={open} onOpenChange={(next) => (!saving ? onOpenChange(next) : undefined)}>
      <DialogContent className="max-h-[90dvh] overflow-y-auto sm:max-w-2xl" data-testid="apply-advance-dialog">
        <DialogHeader>
          <DialogTitle>{tSafe("receivables.apply.title", "Apply the advance")}</DialogTitle>
          <DialogDescription>
            {tSafe("receivables.apply.descriptionDues", "{amount} of {number} is not on anything owed yet. Put it on what the customer still owes.", {
              amount: money(receipt.unallocatedAmount),
              number: receipt.number,
            })}
          </DialogDescription>
        </DialogHeader>
        {loading ? (
          <p className="flex items-center gap-2 text-sm text-muted-foreground">
            <Loader2 className="h-4 w-4 animate-spin" /> {tSafe("receivables.form.loadingDues", "Loading their dues…")}
          </p>
        ) : error ? (
          <Notice tone="rose">{error}</Notice>
        ) : dues.length === 0 ? (
          <Notice tone="sky">{tSafe("receivables.apply.noDues", "The customer owes nothing at your branches yet: the advance waits for a later sale.")}</Notice>
        ) : (
          <div className="space-y-3">
            <div className="flex justify-end">
              <Button type="button" variant="secondary" size="sm" onClick={fillOldestFirst} disabled={saving}>
                <ListOrdered className="me-1.5 h-4 w-4" />
                {tSafe("receivables.form.oldestFirst", "Oldest first")}
              </Button>
            </div>
            <DueAllocationList
              dues={dues}
              allocations={allocations}
              onChange={(dueId, value) => setAllocations((current) => ({ ...current, [dueId]: value }))}
              disabled={saving}
              idPrefix="apply-due"
            />
            <dl className="ms-auto grid max-w-xs grid-cols-2 gap-x-6 gap-y-1 text-sm">
              <dt className="text-muted-foreground">{tSafe("receivables.receipts.applied", "Applied")}</dt>
              <dd className="text-end tabular-nums">{money(allocated)}</dd>
              <dt className="text-muted-foreground">{tSafe("receivables.form.advanceLeft", "Advance left")}</dt>
              <dd className="text-end tabular-nums">{money(Math.max(0, left))}</dd>
            </dl>
            {over ? <Notice tone="rose">{tSafe("receivables.apply.overDues", "That is more than the advance, or than a due owes.")}</Notice> : null}
          </div>
        )}
        <DialogFooter className="gap-2 sm:gap-2">
          <Button type="button" variant="secondary" disabled={saving} onClick={() => onOpenChange(false)}>
            {t("common.cancel")}
          </Button>
          <Button type="button" disabled={saving || over || !(allocated > 0) || !key} onClick={() => void submit()}>
            {saving ? <Loader2 className="me-1.5 h-4 w-4 animate-spin" /> : null}
            {tSafe("receivables.apply.submit", "Apply {amount}", { amount: money(allocated) })}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

/** Undoes a receipt (a bounced cheque, money taken from the wrong customer). Once; it cannot be undone. */
function ReverseReceiptDialog({ receipt, open, onOpenChange }: { receipt: CustomerReceiptView; open: boolean; onOpenChange: (open: boolean) => void }) {
  const { t, tSafe } = useReceivablesLabels();
  const money = useMoney();
  const router = useRouter();
  const [reason, setReason] = useState("");
  const [saving, setSaving] = useState(false);
  // Mounted afresh for each opening (its key): one Idempotency-Key per opening, so a double click reverses once.
  const [key] = useState(() => `receipt-reverse-${generateId()}`);

  const submit = async () => {
    if (!reason.trim()) return;
    setSaving(true);
    try {
      await apiClient.post(`/api/accounting/receipts/${receipt.id}/reverse`, { reason: reason.trim() }, { headers: { "Idempotency-Key": key } });
      toast.success(tSafe("receivables.reverse.done", "{number} was reversed", { number: receipt.number }));
      onOpenChange(false);
      router.refresh();
    } catch (caught) {
      toast.error(describeApiError(caught, tSafe("receivables.reverse.failed", "The receipt was not reversed")));
    } finally {
      setSaving(false);
    }
  };

  return (
    <Dialog open={open} onOpenChange={(next) => (!saving ? onOpenChange(next) : undefined)}>
      <DialogContent className="max-h-[90dvh] overflow-y-auto sm:max-w-lg" data-testid="reverse-receipt-dialog">
        <DialogHeader>
          <DialogTitle>{tSafe("receivables.reverse.title", "Reverse {number}?", { number: receipt.number })}</DialogTitle>
          <DialogDescription>
            {tSafe("receivables.reverse.description", "For a bounced cheque, or money recorded against the wrong customer. A receipt is never edited.")}
          </DialogDescription>
        </DialogHeader>
        <div className="space-y-3">
          <div className="flex items-start gap-2 rounded-md border border-status-warning-line bg-status-warning-soft px-3 py-2 text-sm text-status-warning-ink">
            <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" aria-hidden />
            <div className="space-y-1">
              <p>
                {receipt.allocations.length > 0
                  ? tSafe("receivables.reverse.warningDues", "Everything it paid will be owed again: {amount} goes back on {name}'s account.", {
                      amount: money(receipt.allocatedAmount),
                      name: receipt.customer.name,
                    })
                  : tSafe("receivables.reverse.warningNoDues", "It paid nothing owed; its advance of {amount} is gone.", { amount: money(receipt.unallocatedAmount) })}
              </p>
              {receipt.allocations.length > 0 && receipt.unallocatedAmount > 0 ? (
                <p>{tSafe("receivables.reverse.warningAdvance", "Its advance of {amount} is gone too.", { amount: money(receipt.unallocatedAmount) })}</p>
              ) : null}
              {receipt.writeOffs.some((row) => row.status === "posted") ? (
                <p>{tSafe("receivables.reverse.warningWriteOff", "What was written off with it is owed again too.")}</p>
              ) : null}
              <p className="text-xs">{tSafe("receivables.reverse.warningBooks", "The books get the mirror of its journals, dated now. This cannot be undone.")}</p>
            </div>
          </div>
          {receipt.allocations.length > 0 ? (
            <ul className="flex flex-wrap gap-1.5 text-xs">
              {receipt.allocations.map((row) => (
                <li key={row.id} className="rounded-full border px-2 py-0.5 font-mono">
                  {row.saleNumber} · {money(row.amount)}
                </li>
              ))}
            </ul>
          ) : null}
          <div className="space-y-2">
            <Label htmlFor="reverse-reason">{tSafe("receivables.reverse.reason", "Why is it reversed?")}</Label>
            <Textarea
              id="reverse-reason"
              rows={3}
              maxLength={500}
              value={reason}
              onChange={(event) => setReason(event.target.value)}
              placeholder={tSafe("receivables.reverse.reasonPlaceholder", "The cheque bounced, the wrong customer was chosen…")}
              disabled={saving}
            />
          </div>
        </div>
        <DialogFooter className="gap-2 sm:gap-2">
          <Button type="button" variant="secondary" disabled={saving} onClick={() => onOpenChange(false)}>
            {t("common.cancel")}
          </Button>
          <Button type="button" variant="destructive" disabled={saving || !reason.trim() || !key} onClick={() => void submit()}>
            {saving ? <Loader2 className="me-1.5 h-4 w-4 animate-spin" /> : <Undo2 className="me-1.5 h-4 w-4" />}
            {tSafe("receivables.reverse.submit", "Reverse receipt")}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
