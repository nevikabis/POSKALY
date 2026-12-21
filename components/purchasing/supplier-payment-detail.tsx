"use client";

import { useEffect, useState } from "react";
import { useTranslations } from "next-intl";
import { ArrowRight } from "@/components/icons/i/arrow-right";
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
import { toast } from "@/components/ui/toast-notification";
import { FactList } from "@/components/common/fact-list";
import { RecordHeader } from "@/components/common/record-header";
import { RecordLayout } from "@/components/common/record-layout";
import { StatusBadge } from "@/components/common/status-badge";
import { useAccountingLabels } from "@/components/accounting/accounting-ui";
import { ReverseReasonDialog } from "@/components/banking/fund-transfers-list";
import { BillAllocationList, openPayablesOf, payableAllocations } from "@/components/purchasing/bill-allocation-list";
import { Notice, newIdempotencyKey } from "@/components/purchasing/purchasing-ui";
import { SupplierRefundDialog } from "@/components/purchasing/supplier-refund-dialog";
import { useFallbackTranslator } from "@/hooks/use-fallback-translator";
import { useRouter } from "@/hooks/use-locale-navigation";
import { apiClient, describeApiError } from "@/lib/api/client";
import { quantizeToCurrency } from "@/lib/intl/money";
import { allocationTarget, autoAllocate } from "@/lib/purchasing/payment-allocation";
import type { OpeningDueView } from "@/lib/accounting/opening-dues";
import type { SupplierBillListRow } from "@/lib/purchasing/supplier-bills";
import type { SupplierPaymentView } from "@/lib/purchasing/supplier-payments";
import { useCurrency } from "@/providers/currency-provider";

/**
 * One supplier payment: what it paid, and what is still an advance (with the
 * way to put it on a bill). G2: the account it left, and its reversal (a
 * bounced cheque): who, when and why, or the button for someone who may.
 */
export function SupplierPaymentDetail({ payment }: { payment: SupplierPaymentView }) {
  const t = useTranslations();
  const tSafe = useFallbackTranslator(t);
  const { accountName } = useAccountingLabels();
  const router = useRouter();
  const { formatPrice } = useCurrency();
  const [allocateOpen, setAllocateOpen] = useState(false);
  const [reverseOpen, setReverseOpen] = useState(false);
  const [refundOpen, setRefundOpen] = useState(false);
  const reversed = payment.status === "reversed";

  const reverse = async (reason: string, requestKey: string) => {
    try {
      await apiClient.post(`/api/accounting/payments/${payment.id}/reverse`, { reason }, { headers: { "Idempotency-Key": requestKey } });
      toast.success(tSafe("purchasing.payments.reverseDone", "{number} was reversed: its bills owe again", { number: payment.number }));
      router.refresh();
      return true;
    } catch (error) {
      toast.error(describeApiError(error, tSafe("purchasing.payments.reverseFailed", "The payment was not reversed")));
      return false;
    }
  };

  return (
    <div className="space-y-4" data-testid="supplier-payment-detail">
      <RecordHeader
        title={payment.number}
        status={reversed ? <StatusBadge domain="supplierPayment" state="reversed" label={tSafe("purchasing.payments.status.reversed", "Reversed")} /> : null}
        meta={[
          <span key="route" className="inline-flex flex-wrap items-center gap-1">
            {payment.location.name}
            <ArrowRight className="size-3.5" aria-hidden />
            {payment.supplier.name}
          </span>,
        ]}
        secondary={[
          payment.can.refund ? (
            <Button variant="secondary" onClick={() => setRefundOpen(true)} data-testid="payment-refund">
              <Banknote aria-hidden />
              {tSafe("purchasing.payments.recordRefund", "Record advance paid back")}
            </Button>
          ) : undefined,
        ]}
        more={
          payment.can.reverse
            ? [{ key: "reverse", label: tSafe("purchasing.payments.reverse", "Reverse payment"), icon: <Undo2 />, destructive: true, onSelect: () => setReverseOpen(true) }]
            : []
        }
        primary={
          payment.can.allocate ? (
            <Button onClick={() => setAllocateOpen(true)} data-testid="payment-allocate">
              <ListChecks aria-hidden />
              {tSafe("purchasing.payments.allocateAdvance", "Put the advance on bills")}
            </Button>
          ) : undefined
        }
      />

      {reversed ? (
        <Notice tone="rose" testId="payment-reversed">
          <p className="font-medium">{tSafe("purchasing.payments.reversedTitle", "This payment was reversed")}</p>
          <p>
            {payment.reversedAt ? <DateCell date={payment.reversedAt} format="medium" /> : null}
            {payment.reversedBy ? ` · ${tSafe("purchasing.payments.reversedBy", "by {name}", { name: payment.reversedBy })}` : ""}
          </p>
          {payment.reversalReason ? <p>{tSafe("purchasing.payments.reversedWhy", "Why: {reason}", { reason: payment.reversalReason })}</p> : null}
          <p className="mt-1 text-caption">{tSafe("purchasing.payments.reversedHint", "The bills it paid owe again, and the supplier's balance went back up.")}</p>
        </Notice>
      ) : null}

      <RecordLayout
        railLabel={tSafe("purchasing.detail.details", "Details")}
        lead={
          <Card>
                <CardHeader>
                  <CardTitle>{tSafe("purchasing.payments.allocations", "Bills it paid")}</CardTitle>
                </CardHeader>
                <CardContent className="space-y-3">
                  {payment.allocations.length === 0 ? (
                    <p className="text-small text-ink-2">{tSafe("purchasing.payments.noAllocations", "Not on any bill yet.")}</p>
                  ) : (
                    <ul className="divide-y divide-border rounded-control border border-border text-small" data-testid="payment-allocations">
                      {payment.allocations.map((row) => (
                        <li key={row.id} className="flex items-center justify-between gap-3 px-3 py-2">
                          {/* G2: an opening due has no page of its own; the supplier's Statement tab lists it. */}
                          <Link
                            href={row.billId ? `/purchases/bills/${row.billId}` : `/suppliers/${payment.supplier.id}`}
                            className="font-mono font-medium underline-offset-4 hover:underline"
                            title={row.billId ? undefined : tSafe("payables.statement.kind.opening", "Opening due")}
                          >
                            {row.billNumber}
                          </Link>
                          <span className="text-ink-2">
                            <DateCell date={row.at} format="medium" />
                            {row.by ? ` · ${row.by}` : ""}
                          </span>
                          <span className="tabular-nums">{formatPrice(row.amount)}</span>
                        </li>
                      ))}
                    </ul>
                  )}
                  {payment.refunds.length > 0 ? (
                    <ul className="divide-y divide-border rounded-control border border-border text-small" data-testid="payment-refunds">
                      {payment.refunds.map((refund) => (
                        <li key={refund.id} className="flex items-center justify-between gap-3 px-3 py-2">
                          <span className="font-medium">{tSafe("purchasing.refunds.paidBack", "Paid back")}</span>
                          <span className="text-ink-2">
                            <DateCell date={refund.at} format="medium" />
                            {refund.method ? ` · ${refund.method}` : ""}
                            {refund.reference ? ` · ${refund.reference}` : ""}
                            {refund.by ? ` · ${refund.by}` : ""}
                          </span>
                          <span className="tabular-nums">{formatPrice(refund.amount)}</span>
                        </li>
                      ))}
                    </ul>
                  ) : null}
                  <dl className="ms-auto grid max-w-xs grid-cols-2 gap-x-6 gap-y-1 text-small">
                    <dt className="text-ink-2">{tSafe("purchasing.payments.allocated", "Allocated")}</dt>
                    <dd className="text-end tabular-nums">{formatPrice(payment.allocatedAmount)}</dd>
                    {payment.refundedAmount > 0 ? (
                      <>
                        <dt className="text-ink-2">{tSafe("purchasing.refunds.paidBack", "Paid back")}</dt>
                        <dd className="text-end tabular-nums">{formatPrice(payment.refundedAmount)}</dd>
                      </>
                    ) : null}
                    <dt className="text-ink-2">{tSafe("purchasing.payments.unallocated", "Advance")}</dt>
                    <dd className="text-end tabular-nums" data-testid="payment-unallocated">
                      {formatPrice(payment.unallocatedAmount)}
                    </dd>
                  </dl>
                </CardContent>
              </Card>
        }
        rail={
          <FactList
            title={tSafe("purchasing.detail.details", "Details")}
            facts={[
              { key: "supplier", label: tSafe("purchasing.fields.supplier", "Supplier"), value: <Link className="underline-offset-4 hover:underline" href={`/suppliers/${payment.supplier.id}`}>{payment.supplier.name}</Link> },
              { key: "branch", label: tSafe("purchasing.payments.fromBranch", "Paid from branch"), value: payment.location.name },
              { key: "paidAt", label: tSafe("purchasing.payments.paidAt", "Paid on"), value: <DateCell date={payment.paidAt} format="medium" /> },
              { key: "amount", label: tSafe("purchasing.payments.amount", "Amount"), value: <span className="font-medium tabular-nums">{formatPrice(payment.amount)}</span> },
              { key: "method", label: tSafe("purchasing.payments.method", "How it was paid"), value: payment.method },
              { key: "account", label: tSafe("purchasing.payments.paidFrom", "Paid from"), value: payment.account ? `${payment.account.code} · ${accountName(payment.account)}` : null },
              { key: "reference", label: tSafe("purchasing.payments.reference", "Cheque or transfer number"), value: payment.reference },
              { key: "recordedBy", label: tSafe("purchasing.detail.recordedBy", "Recorded by"), value: payment.createdBy },
              { key: "note", label: tSafe("purchasing.fields.note", "Note"), value: payment.note },
            ]}
          />
        }
      >
        {null}
      </RecordLayout>

      {payment.can.allocate ? <AllocateAdvanceDialog payment={payment} open={allocateOpen} onOpenChange={setAllocateOpen} /> : null}
      {payment.can.refund ? (
        <SupplierRefundDialog
          open={refundOpen}
          onOpenChange={setRefundOpen}
          endpoint={`/api/purchases/payments/${payment.id}/refund`}
          locationId={payment.location.id}
          available={payment.unallocatedAmount}
          currency={payment.currency}
          notBefore={payment.paidAt.slice(0, 10)}
          title={tSafe("purchasing.payments.refundTitle", "Advance paid back on {number}", { number: payment.number })}
          description={tSafe(
            "purchasing.payments.refundBody",
            "{amount} of this payment is an advance with {supplier}. Record what they paid back; the rest stays an advance for a later bill. A payment with money paid back can no longer be reversed.",
            { amount: formatPrice(payment.unallocatedAmount), supplier: payment.supplier.name },
          )}
        />
      ) : null}
      {payment.can.reverse ? (
        <ReverseReasonDialog
          open={reverseOpen}
          onOpenChange={setReverseOpen}
          title={tSafe("purchasing.payments.reverseTitle", "Reverse {number}?", { number: payment.number })}
          description={tSafe(
            "purchasing.payments.reverseBody",
            "For a bounced cheque or a payment recorded by mistake. The bills it paid owe again, the supplier's balance goes back up by {amount}, and the books get its mirror, dated now.",
            { amount: formatPrice(payment.amount) },
          )}
          reasonLabel={tSafe("purchasing.payments.reverseReason", "Why is it reversed?")}
          confirmLabel={tSafe("purchasing.payments.reverse", "Reverse payment")}
          onConfirm={reverse}
        />
      ) : null}
    </div>
  );
}

/** Puts what a payment left unallocated on the supplier's open bills and opening dues. No money moves: their dues come down. */
function AllocateAdvanceDialog({ payment, open, onOpenChange }: { payment: SupplierPaymentView; open: boolean; onOpenChange: (open: boolean) => void }) {
  const t = useTranslations();
  const tSafe = useFallbackTranslator(t);
  const router = useRouter();
  const { formatPrice } = useCurrency();
  const [bills, setBills] = useState<SupplierBillListRow[]>([]);
  const [openingDues, setOpeningDues] = useState<OpeningDueView[]>([]);
  const [allocations, setAllocations] = useState<Record<string, number>>({});
  const [loading, setLoading] = useState(false);
  const [saving, setSaving] = useState(false);
  const [key, setKey] = useState("");

  useEffect(() => {
    if (!open) return;
    setAllocations({});
    setKey(newIdempotencyKey("payment-allocation"));
    setLoading(true);
    Promise.all([
      apiClient.get<{ bills: SupplierBillListRow[] }>("/api/purchases/bills/open", { query: { supplierId: payment.supplier.id } }).then((data) => data.bills),
      // G2: what was owed them from before the books started here.
      apiClient
        .get<{ items: OpeningDueView[] }>("/api/accounting/opening-dues", { query: { partyType: "supplier", partyId: payment.supplier.id, open: 1 } })
        .then((data) => data.items)
        .catch(() => [] as OpeningDueView[]),
    ])
      .then(([open, openings]) => {
        setBills(open);
        setOpeningDues(openings);
      })
      .catch(() => {
        setBills([]);
        setOpeningDues([]);
      })
      .finally(() => setLoading(false));
  }, [open, payment.supplier.id]);

  const currency = payment.currency;
  const allocated = quantizeToCurrency(Object.values(allocations).reduce((sum, value) => sum + (value || 0), 0), currency);
  const over =
    allocated > payment.unallocatedAmount ||
    bills.some((bill) => (allocations[bill.id] ?? 0) > bill.dueAmount) ||
    openingDues.some((due) => (allocations[due.id] ?? 0) > due.due);

  const spread = () => {
    const plan = autoAllocate({ available: payment.unallocatedAmount, bills: openPayablesOf(bills, openingDues), currency });
    setAllocations(Object.fromEntries(plan.allocations.map((row) => [allocationTarget(row), row.amount])));
  };

  const submit = async () => {
    setSaving(true);
    try {
      await apiClient.post(
        `/api/purchases/payments/${payment.id}/allocate`,
        {
          allocations: payableAllocations(allocations, openingDues),
        },
        { headers: { "Idempotency-Key": key } },
      );
      toast.success(tSafe("purchasing.payments.allocatedDone", "The advance is on the bills"));
      onOpenChange(false);
      router.refresh();
    } catch (error) {
      toast.error(describeApiError(error, tSafe("purchasing.payments.allocateFailed", "The advance was not allocated")));
    } finally {
      setSaving(false);
    }
  };

  return (
    <Dialog open={open} onOpenChange={(next) => (!saving ? onOpenChange(next) : undefined)}>
      <DialogContent className="max-h-[90vh] overflow-y-auto sm:max-w-2xl" data-testid="allocate-dialog">
        <DialogHeader>
          <DialogTitle>{tSafe("purchasing.payments.allocateTitle", "Put the advance on bills")}</DialogTitle>
          <DialogDescription>
            {tSafe("purchasing.payments.allocateDescription", "{amount} of {number} is not on any bill yet.", { amount: formatPrice(payment.unallocatedAmount), number: payment.number })}
          </DialogDescription>
        </DialogHeader>
        {loading ? (
          <p className="flex items-center gap-2 text-sm text-muted-foreground">
            <Loader2 className="h-4 w-4 animate-spin" /> {tSafe("purchasing.picker.searching", "Searching…")}
          </p>
        ) : bills.length === 0 && openingDues.length === 0 ? (
          <Notice tone="sky">{tSafe("purchasing.payments.noOpenBills", "This supplier has no open bill for it yet.")}</Notice>
        ) : (
          <div className="space-y-3">
            <div className="flex justify-end">
              <Button type="button" variant="secondary" size="sm" onClick={spread} disabled={saving}>
                <ListOrdered className="me-1.5 h-4 w-4" />
                {tSafe("purchasing.payments.form.spread", "Spread oldest due first")}
              </Button>
            </div>
            <BillAllocationList
              bills={bills}
              openingDues={openingDues}
              allocations={allocations}
              onChange={(billId, value) => setAllocations((current) => ({ ...current, [billId]: value }))}
              disabled={saving}
            />
            {over ? <Notice tone="rose">{tSafe("purchasing.payments.allocateOver", "That is more than the advance or than a bill owes.")}</Notice> : null}
          </div>
        )}
        <DialogFooter>
          <Button type="button" variant="secondary" disabled={saving} onClick={() => onOpenChange(false)}>
            {t("common.cancel")}
          </Button>
          <Button type="button" disabled={saving || over || allocated <= 0} onClick={() => void submit()}>
            {saving ? <Loader2 className="me-1.5 h-4 w-4 animate-spin" /> : null}
            {tSafe("purchasing.payments.allocateSubmit", "Allocate {amount}", { amount: formatPrice(allocated) })}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
