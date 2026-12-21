"use client";

import { useEffect, useState } from "react";
import { useTranslations } from "next-intl";
import { ArrowRight } from "@/components/icons/i/arrow-right";
import { Banknote } from "@/components/icons/i/banknote";
import { ListChecks } from "@/components/icons/i/list-checks";
import { ListOrdered } from "@/components/icons/i/list-ordered";
import { Loader2 } from "@/components/icons/i/loader-2";
import Link from "@/components/language/link";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { DateCell } from "@/components/ui/data-table";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { toast } from "@/components/ui/toast-notification";
import { FactList } from "@/components/common/fact-list";
import { RecordHeader } from "@/components/common/record-header";
import { RecordLayout } from "@/components/common/record-layout";
import { TableFrame } from "@/components/common/table-frame";
import { useFormatQuantity } from "@/components/inventory/inventory-ui";
import { BillAllocationList, openPayablesOf } from "@/components/purchasing/bill-allocation-list";
import { Notice, newIdempotencyKey, useReturnReasonLabel } from "@/components/purchasing/purchasing-ui";
import { SupplierRefundDialog } from "@/components/purchasing/supplier-refund-dialog";
import { useFallbackTranslator } from "@/hooks/use-fallback-translator";
import { useRouter } from "@/hooks/use-locale-navigation";
import { apiClient, describeApiError } from "@/lib/api/client";
import { quantizeToCurrency } from "@/lib/intl/money";
import { allocationTarget, autoAllocate } from "@/lib/purchasing/payment-allocation";
import type { PurchaseReturnView } from "@/lib/purchasing/purchase-returns";
import type { SupplierBillListRow } from "@/lib/purchasing/supplier-bills";
import { useCurrency } from "@/providers/currency-provider";

/**
 * One purchase return (debit note): what went back, what came off what can
 * be billed, what came off what is owed — and the credit no bill took, with
 * the ways to settle it: off another open bill of the supplier, or paid back
 * by the supplier.
 */
export function PurchaseReturnDetail({ purchaseReturn }: { purchaseReturn: PurchaseReturnView }) {
  const t = useTranslations();
  const tSafe = useFallbackTranslator(t);
  const formatQuantity = useFormatQuantity();
  const { formatPrice } = useCurrency();
  const reasonLabel = useReturnReasonLabel();
  const doc = purchaseReturn;
  const [applyOpen, setApplyOpen] = useState(false);
  const [refundOpen, setRefundOpen] = useState(false);

  return (
    <div className="space-y-4" data-testid="purchase-return-detail">
      <RecordHeader
        title={doc.number}
        meta={[
          <span key="route" className="inline-flex flex-wrap items-center gap-1">
            {doc.location.name}
            <ArrowRight className="size-3.5" aria-hidden />
            {doc.supplier.name}
          </span>,
        ]}
        secondary={[
          doc.can.refund ? (
            <Button variant="secondary" onClick={() => setRefundOpen(true)} data-testid="return-refund">
              <Banknote aria-hidden />
              {tSafe("purchasing.returns.recordRefund", "Record money paid back")}
            </Button>
          ) : undefined,
        ]}
        primary={
          doc.can.applyCredit ? (
            <Button onClick={() => setApplyOpen(true)} data-testid="return-apply">
              <ListChecks aria-hidden />
              {tSafe("purchasing.returns.applyCredit", "Take the credit off a bill")}
            </Button>
          ) : undefined
        }
      />

      <RecordLayout
        railLabel={tSafe("purchasing.detail.details", "Details")}
        lead={
          <Card>
            <CardHeader>
              <CardTitle>{tSafe("purchasing.fields.lines", "Products")}</CardTitle>
            </CardHeader>
            <CardContent className="overflow-x-auto">
              <TableFrame tableClassName="min-w-[600px]" data-testid="return-detail-lines">
                <TableHeader>
                  <TableRow>
                    <TableHead>{tSafe("purchasing.columns.product", "Product")}</TableHead>
                    <TableHead className="text-end">{tSafe("purchasing.returns.columns.units", "Units")}</TableHead>
                    <TableHead className="text-end">{tSafe("purchasing.returns.columns.notBilled", "Not billed")}</TableHead>
                    <TableHead className="text-end">{tSafe("purchasing.columns.billed", "Billed")}</TableHead>
                    <TableHead className="text-end">{tSafe("purchasing.receive.netCost", "Unit cost, net of tax")}</TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {doc.lines.map((line) => (
                    <TableRow key={line.id}>
                      <TableCell>
                        <div className="font-medium">{line.name}</div>
                        {line.billed.length > 0 ? (
                          <div className="text-caption text-ink-3">
                            {line.billed.map((part) => `${part.billNumber}: ${formatQuantity(part.quantity)} · ${formatPrice(part.total)}`).join(" · ")}
                          </div>
                        ) : null}
                      </TableCell>
                      <TableCell className="text-end tabular-nums">
                        {formatQuantity(line.quantity)} {line.unit.symbol}
                    {/* Posmic CG-37 (D-490): entered in a pack: how many of it. */}
                    {line.pack ? <span className="block text-xs text-muted-foreground">{`${formatQuantity(line.pack.qty)} ${line.pack.symbol}`}</span> : null}
                      </TableCell>
                      <TableCell className="text-end tabular-nums">{formatQuantity(line.fromUnbilledQuantity)}</TableCell>
                      <TableCell className="text-end tabular-nums">{formatQuantity(line.fromBilledQuantity)}</TableCell>
                      <TableCell className="text-end tabular-nums">{formatPrice(line.unitCost)}</TableCell>
                    </TableRow>
                  ))}
                </TableBody>
              </TableFrame>
              <dl className="ms-auto mt-3 grid max-w-sm grid-cols-2 gap-x-6 gap-y-1 text-small" data-testid="return-summary">
                <dt className="text-ink-2">{tSafe("purchasing.returns.goodsValue", "Goods at their received cost")}</dt>
                <dd className="text-end tabular-nums">{formatPrice(doc.totalValue)}</dd>
                <dt className="text-ink-2">{tSafe("purchasing.returns.offBillable", "Off what can still be billed")}</dt>
                <dd className="text-end tabular-nums">{formatPrice(doc.unbilledValue)}</dd>
                <dt className="font-semibold">{tSafe("purchasing.returns.offOwed", "Off what is owed, with tax")}</dt>
                <dd className="text-end font-semibold tabular-nums">{formatPrice(doc.payableCredit)}</dd>
              </dl>
            </CardContent>
          </Card>
        }
        rail={
          <FactList
            title={tSafe("purchasing.detail.details", "Details")}
            facts={[
              { key: "supplier", label: tSafe("purchasing.fields.supplier", "Supplier"), value: <Link className="underline-offset-4 hover:underline" href={`/suppliers/${doc.supplier.id}`}>{doc.supplier.name}</Link> },
              {
                key: "receipt",
                label: tSafe("purchasing.returns.fromReceipt", "From receipt"),
                value: (
                  <Link className="font-mono underline-offset-4 hover:underline" href={`/purchases/receipts/${doc.goodsReceipt.id}`}>
                    {doc.goodsReceipt.number}
                  </Link>
                ),
              },
              { key: "returnedAt", label: tSafe("purchasing.returns.returnedAt", "Returned on"), value: <DateCell date={doc.returnedAt} format="medium" /> },
              { key: "reason", label: tSafe("purchasing.returns.reason", "Reason"), value: reasonLabel(doc.reason) },
              { key: "recordedBy", label: tSafe("purchasing.detail.recordedBy", "Recorded by"), value: doc.createdBy },
              { key: "note", label: tSafe("purchasing.fields.note", "Note"), value: doc.note },
            ]}
          />
        }
      >
        {doc.appliedToBills.length > 0 || doc.unappliedCredit > 0 || doc.refunds.length > 0 ? (
          <Card>
            <CardHeader>
              <CardTitle>{tSafe("purchasing.returns.creditTitle", "Where the credit went")}</CardTitle>
            </CardHeader>
            <CardContent className="space-y-3">
              {doc.appliedToBills.length > 0 || doc.refunds.length > 0 ? (
                <ul className="divide-y divide-border rounded-control border border-border text-small" data-testid="return-credit-rows">
                  {doc.appliedToBills.map((row, index) => (
                    <li key={`a-${row.billId}-${index}`} className="flex items-center justify-between gap-3 px-3 py-2">
                      <Link href={`/purchases/bills/${row.billId}`} className="font-mono font-medium underline-offset-4 hover:underline">
                        {row.billNumber}
                      </Link>
                      <span className="text-ink-2">
                        {row.later && row.at ? <DateCell date={row.at} format="medium" /> : tSafe("purchasing.returns.withReturn", "With the return")}
                        {row.by ? ` · ${row.by}` : ""}
                      </span>
                      <span className="tabular-nums">{formatPrice(row.amount)}</span>
                    </li>
                  ))}
                  {doc.refunds.map((refund) => (
                    <li key={`r-${refund.id}`} className="flex items-center justify-between gap-3 px-3 py-2">
                      <span className="font-medium">{tSafe("purchasing.refunds.paidBack", "Paid back")}</span>
                      <span className="text-ink-2">
                        <DateCell date={refund.at} format="medium" />
                        {refund.method ? ` · ${refund.method}` : ""}
                        {refund.reference ? ` · ${refund.reference}` : ""}
                      </span>
                      <span className="tabular-nums">{formatPrice(refund.amount)}</span>
                    </li>
                  ))}
                </ul>
              ) : null}
              {doc.unappliedCredit > 0 ? (
                <Notice tone="sky" testId="return-unapplied">
                  {tSafe(
                    "purchasing.returns.unappliedLeft",
                    "{amount} of the credit is still with the supplier: take it off another bill of theirs, or record the money when they pay it back.",
                    { amount: formatPrice(doc.unappliedCredit) },
                  )}
                </Notice>
              ) : null}
            </CardContent>
          </Card>
        ) : null}
      </RecordLayout>

      {doc.can.applyCredit ? <ApplyCreditDialog purchaseReturn={doc} open={applyOpen} onOpenChange={setApplyOpen} /> : null}
      {doc.can.refund ? (
        <SupplierRefundDialog
          open={refundOpen}
          onOpenChange={setRefundOpen}
          endpoint={`/api/purchases/returns/${doc.id}/refund`}
          locationId={doc.location.id}
          available={doc.unappliedCredit}
          currency={doc.currency}
          notBefore={doc.returnedAt.slice(0, 10)}
          title={tSafe("purchasing.returns.refundTitle", "Money paid back for {number}", { number: doc.number })}
          description={tSafe("purchasing.returns.refundBody", "{amount} of this return's credit is still with {supplier}. Record what they paid back; the rest stays a credit.", {
            amount: formatPrice(doc.unappliedCredit),
            supplier: doc.supplier.name,
          })}
        />
      ) : null}
    </div>
  );
}

/** Takes what a return's credit left off the supplier's open bills. No money moves: their dues come down. */
function ApplyCreditDialog({ purchaseReturn, open, onOpenChange }: { purchaseReturn: PurchaseReturnView; open: boolean; onOpenChange: (open: boolean) => void }) {
  const t = useTranslations();
  const tSafe = useFallbackTranslator(t);
  const router = useRouter();
  const { formatPrice } = useCurrency();
  const [bills, setBills] = useState<SupplierBillListRow[]>([]);
  const [allocations, setAllocations] = useState<Record<string, number>>({});
  const [loading, setLoading] = useState(false);
  const [saving, setSaving] = useState(false);
  const [key, setKey] = useState("");
  const doc = purchaseReturn;

  useEffect(() => {
    if (!open) return;
    setAllocations({});
    setKey(newIdempotencyKey("return-credit"));
    setLoading(true);
    apiClient
      .get<{ bills: SupplierBillListRow[] }>("/api/purchases/bills/open", { query: { supplierId: doc.supplier.id } })
      .then((data) => setBills(data.bills))
      .catch(() => setBills([]))
      .finally(() => setLoading(false));
  }, [open, doc.supplier.id]);

  const allocated = quantizeToCurrency(Object.values(allocations).reduce((sum, value) => sum + (value || 0), 0), doc.currency);
  const over = allocated > doc.unappliedCredit || bills.some((bill) => (allocations[bill.id] ?? 0) > bill.dueAmount);

  const spread = () => {
    const plan = autoAllocate({ available: doc.unappliedCredit, bills: openPayablesOf(bills, []), currency: doc.currency });
    setAllocations(Object.fromEntries(plan.allocations.map((row) => [allocationTarget(row), row.amount])));
  };

  const submit = async () => {
    setSaving(true);
    try {
      await apiClient.post(
        `/api/purchases/returns/${doc.id}/apply`,
        { allocations: Object.entries(allocations).filter(([, amount]) => amount > 0).map(([billId, amount]) => ({ billId, amount })) },
        { headers: { "Idempotency-Key": key } },
      );
      toast.success(tSafe("purchasing.returns.applyDone", "The credit is off the bills"));
      onOpenChange(false);
      router.refresh();
    } catch (error) {
      toast.error(describeApiError(error, tSafe("purchasing.returns.applyFailed", "The credit was not taken off the bills")));
    } finally {
      setSaving(false);
    }
  };

  return (
    <Dialog open={open} onOpenChange={(next) => (!saving ? onOpenChange(next) : undefined)}>
      <DialogContent className="max-h-[90vh] overflow-y-auto sm:max-w-2xl" data-testid="apply-credit-dialog">
        <DialogHeader>
          <DialogTitle>{tSafe("purchasing.returns.applyCredit", "Take the credit off a bill")}</DialogTitle>
          <DialogDescription>
            {tSafe("purchasing.returns.applyDescription", "{amount} of the credit of {number} is not on any bill yet.", {
              amount: formatPrice(doc.unappliedCredit),
              number: doc.number,
            })}
          </DialogDescription>
        </DialogHeader>
        {loading ? (
          <p className="flex items-center gap-2 text-sm text-muted-foreground">
            <Loader2 className="h-4 w-4 animate-spin" /> {tSafe("purchasing.picker.searching", "Searching…")}
          </p>
        ) : bills.length === 0 ? (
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
              allocations={allocations}
              onChange={(billId, value) => setAllocations((current) => ({ ...current, [billId]: value }))}
              disabled={saving}
            />
            {over ? <Notice tone="rose">{tSafe("purchasing.returns.applyOver", "That is more than the credit left or than a bill owes.")}</Notice> : null}
          </div>
        )}
        <DialogFooter>
          <Button type="button" variant="secondary" disabled={saving} onClick={() => onOpenChange(false)}>
            {t("common.cancel")}
          </Button>
          <Button type="button" disabled={saving || over || allocated <= 0} onClick={() => void submit()}>
            {saving ? <Loader2 className="me-1.5 h-4 w-4 animate-spin" /> : null}
            {tSafe("purchasing.returns.applySubmit", "Take {amount} off", { amount: formatPrice(allocated) })}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
