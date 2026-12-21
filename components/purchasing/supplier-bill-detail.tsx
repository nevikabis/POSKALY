"use client";

import { useState } from "react";
import { useTranslations } from "next-intl";
import { ArrowRight } from "@/components/icons/i/arrow-right";
import { Ban } from "@/components/icons/i/ban";
import { HandCoins } from "@/components/icons/i/hand-coins";
import Link from "@/components/language/link";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { DateCell } from "@/components/ui/data-table";
import { TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { toast } from "@/components/ui/toast-notification";
import { FactList } from "@/components/common/fact-list";
import { RecordHeader } from "@/components/common/record-header";
import { RecordLayout } from "@/components/common/record-layout";
import { TableFrame } from "@/components/common/table-frame";
import { ReverseReasonDialog } from "@/components/banking/fund-transfers-list";
import { useFormatQuantity } from "@/components/inventory/inventory-ui";
import { BillStatusBadge, LinkedDocuments, Notice } from "@/components/purchasing/purchasing-ui";
import { useFallbackTranslator } from "@/hooks/use-fallback-translator";
import { useRouter } from "@/hooks/use-locale-navigation";
import { apiClient, describeApiError } from "@/lib/api/client";
import type { SupplierBillView } from "@/lib/purchasing/supplier-bills";
import { useCurrency } from "@/providers/currency-provider";

/**
 * One supplier bill: its lines (goods with their price variance, charges), its
 * tax, and what paid or credited it. A bill recorded by mistake is voided
 * while nothing paid or credited it: who, when and why, or the button for
 * someone who may.
 */
export function SupplierBillDetail({ bill }: { bill: SupplierBillView }) {
  const t = useTranslations();
  const tSafe = useFallbackTranslator(t);
  const router = useRouter();
  const formatQuantity = useFormatQuantity();
  const { formatPrice } = useCurrency();
  const [voidOpen, setVoidOpen] = useState(false);

  const voidBill = async (reason: string, requestKey: string) => {
    try {
      await apiClient.post(`/api/purchases/bills/${bill.id}/void`, { reason }, { headers: { "Idempotency-Key": requestKey } });
      toast.success(tSafe("purchasing.bills.voidDone", "{number} is void: its goods can be billed again", { number: bill.number }));
      router.refresh();
      return true;
    } catch (error) {
      toast.error(describeApiError(error, tSafe("purchasing.bills.voidFailed", "The bill was not voided")));
      return false;
    }
  };

  return (
    <div className="space-y-4" data-testid="supplier-bill-detail">
      <RecordHeader
        title={bill.number}
        status={<BillStatusBadge status={bill.status} overdue={bill.overdue} />}
        meta={[
          <span key="route" className="inline-flex flex-wrap items-center gap-1">
            {bill.supplier.name}
            <ArrowRight className="size-3.5" aria-hidden />
            {bill.location.name}
          </span>,
        ]}
        more={
          bill.can.void
            ? [{ key: "void", label: tSafe("purchasing.bills.void", "Void bill"), icon: <Ban />, destructive: true, onSelect: () => setVoidOpen(true) }]
            : []
        }
        primary={
          bill.can.pay ? (
            <Button asChild>
              <Link href={`/purchases/payments/new?supplierId=${bill.supplier.id}&billId=${bill.id}`}>
                <HandCoins aria-hidden />
                {tSafe("purchasing.bills.pay", "Pay this bill")}
              </Link>
            </Button>
          ) : undefined
        }
      />

      {bill.voided ? (
        <Notice tone="rose" testId="bill-voided">
          <p className="font-medium">{tSafe("purchasing.bills.voidedTitle", "This bill is void")}</p>
          <p>
            <DateCell date={bill.voided.at} format="medium" />
            {bill.voided.by ? ` · ${tSafe("purchasing.bills.voidedBy", "by {name}", { name: bill.voided.by })}` : ""}
          </p>
          {bill.voided.reason ? <p>{tSafe("purchasing.bills.voidedWhy", "Why: {reason}", { reason: bill.voided.reason })}</p> : null}
          <p className="mt-1 text-caption">
            {tSafe("purchasing.bills.voidedHint", "It owes nothing, its goods can be billed again, and the supplier's invoice number can be recorded on the correct bill.")}
          </p>
        </Notice>
      ) : null}

      <RecordLayout
        railLabel={tSafe("purchasing.detail.details", "Details")}
        lead={
          <Card>
                <CardHeader>
                  <CardTitle>{tSafe("purchasing.bills.lines", "Lines")}</CardTitle>
                </CardHeader>
                <CardContent className="overflow-x-auto">
                  <TableFrame tableClassName="min-w-[680px]" data-testid="bill-lines">
                    <TableHeader>
                      <TableRow>
                        <TableHead>{tSafe("purchasing.columns.item", "Item")}</TableHead>
                        <TableHead className="text-end">{tSafe("purchasing.fields.quantity", "Quantity")}</TableHead>
                        <TableHead className="text-end">{tSafe("purchasing.fields.unitPrice", "Invoice price")}</TableHead>
                        <TableHead className="text-end">{tSafe("purchasing.fields.tax", "Tax")}</TableHead>
                        <TableHead className="text-end">{tSafe("purchasing.totals.total", "Total")}</TableHead>
                        <TableHead className="text-end">{tSafe("purchasing.totals.variance", "Price variance")}</TableHead>
                      </TableRow>
                    </TableHeader>
                    <TableBody>
                      {bill.lines.map((line) => (
                        <TableRow key={line.id}>
                          <TableCell>
                            <div className="font-medium">{line.description}</div>
                            <div className="text-caption text-ink-3">
                              {line.kind === "charge" ? tSafe("purchasing.bills.charge", "Charge") : <span className="font-mono">{line.goodsReceipt?.number}</span>}
                              {line.creditedQuantity > 0 ? ` · ${tSafe("purchasing.bills.credited", "{count} returned", { count: formatQuantity(line.creditedQuantity) })}` : ""}
                            </div>
                          </TableCell>
                  <TableCell className="text-end tabular-nums">
                    {formatQuantity(line.quantity)}
                    {/* Posmic CG-37 (D-490): billed in a pack: how many of it. */}
                    {line.pack ? <span className="block text-xs text-muted-foreground">{`${formatQuantity(line.pack.qty)} ${line.pack.symbol}`}</span> : null}
                  </TableCell>
                          <TableCell className="text-end tabular-nums">{formatPrice(line.unitPrice)}</TableCell>
                          <TableCell className="text-end tabular-nums">{formatPrice(line.taxAmount)}</TableCell>
                          <TableCell className="text-end tabular-nums">{formatPrice(line.total)}</TableCell>
                          <TableCell className={`text-end tabular-nums ${line.variance ? "text-status-warning-ink" : "text-ink-2"}`}>
                            {line.kind === "goods" ? formatPrice(line.variance ?? 0) : "—"}
                          </TableCell>
                        </TableRow>
                      ))}
                    </TableBody>
                  </TableFrame>
                  <dl className="ms-auto mt-3 grid max-w-xs grid-cols-2 gap-x-6 gap-y-1 text-small" data-testid="bill-summary">
                    <dt className="text-ink-2">{tSafe("purchasing.totals.subtotal", "Subtotal")}</dt>
                    <dd className="text-end tabular-nums">{formatPrice(bill.subtotal)}</dd>
                    {bill.byRate.map((rate) => (
                      <div key={rate.rateId} className="contents">
                        <dt className="text-ink-2">
                          {rate.name} {rate.rate}%
                        </dt>
                        <dd className="text-end tabular-nums">{formatPrice(rate.tax)}</dd>
                      </div>
                    ))}
                    <dt className="font-semibold">{tSafe("purchasing.totals.total", "Total")}</dt>
                    <dd className="text-end font-semibold tabular-nums">{formatPrice(bill.total)}</dd>
                    <dt className="text-ink-2">{tSafe("purchasing.totals.paid", "Paid")}</dt>
                    <dd className="text-end tabular-nums">{formatPrice(bill.paidAmount)}</dd>
                    {bill.creditedAmount > 0 ? (
                      <>
                        <dt className="text-ink-2">{tSafe("purchasing.totals.credited", "Credited by returns")}</dt>
                        <dd className="text-end tabular-nums">{formatPrice(bill.creditedAmount)}</dd>
                      </>
                    ) : null}
                    <dt className="font-semibold">{tSafe("purchasing.bills.columns.due", "Left to pay")}</dt>
                    <dd className="text-end font-semibold tabular-nums" data-testid="bill-due">
                      {formatPrice(bill.dueAmount)}
                    </dd>
                  </dl>
                </CardContent>
              </Card>
        }
        rail={
          <FactList
            title={tSafe("purchasing.detail.details", "Details")}
            facts={[
              { key: "supplier", label: tSafe("purchasing.fields.supplier", "Supplier"), value: <Link className="underline-offset-4 hover:underline" href={`/suppliers/${bill.supplier.id}`}>{bill.supplier.name}</Link> },
              { key: "invoice", label: tSafe("purchasing.fields.invoiceNumber", "Supplier's invoice number"), value: bill.supplierReference ?? "—" },
              { key: "billDate", label: tSafe("purchasing.fields.billDate", "Bill date"), value: <DateCell date={bill.billDate} format="medium" /> },
              {
                key: "dueDate",
                label: tSafe("purchasing.fields.dueDate", "Due date"),
                value: (
                  <span className={bill.overdue ? "text-status-danger-ink" : undefined}>
                    <DateCell date={bill.dueDate} format="medium" />
                  </span>
                ),
              },
              { key: "kind", label: tSafe("purchasing.bills.kind", "Kind"), value: bill.kind === "direct" ? tSafe("purchasing.bills.direct", "Direct bill") : tSafe("purchasing.bills.receipts", "Against goods received") },
              {
                key: "receipts",
                label: tSafe("purchasing.bills.forReceipts", "Goods received"),
                value:
                  bill.goodsReceipts.length > 0 ? (
                    <span className="flex flex-wrap justify-end gap-2">
                      {bill.goodsReceipts.map((receipt) => (
                        <Link key={receipt.id} className="font-mono underline-offset-4 hover:underline" href={`/purchases/receipts/${receipt.id}`}>
                          {receipt.number}
                        </Link>
                      ))}
                    </span>
                  ) : null,
              },
              { key: "recordedBy", label: tSafe("purchasing.detail.recordedBy", "Recorded by"), value: bill.createdBy },
              { key: "note", label: tSafe("purchasing.fields.note", "Note"), value: bill.note },
            ]}
          />
        }
      >
        <LinkedDocuments
          title={tSafe("purchasing.bills.settled", "Payments and credits")}
          rows={[
            ...bill.payments.map((row) => ({ key: `p-${row.id}-${row.at}`, href: `/purchases/payments/${row.id}`, number: row.number, date: row.at, amount: row.amount })),
            ...bill.credits.map((row) => ({ key: `c-${row.id}-${row.at}`, href: `/purchases/returns/${row.id}`, number: row.number, date: row.at, amount: row.amount })),
          ]}
        />
      </RecordLayout>

      {bill.can.void ? (
        <ReverseReasonDialog
          open={voidOpen}
          onOpenChange={setVoidOpen}
          title={tSafe("purchasing.bills.voidTitle", "Void {number}?", { number: bill.number })}
          description={tSafe(
            "purchasing.bills.voidBody",
            "For a bill recorded by mistake (a wrong price, the wrong supplier). It will owe nothing, the supplier's balance comes down by {amount}, its goods can be billed again and the books get its mirror, dated now. It cannot be undone.",
            { amount: formatPrice(bill.total) },
          )}
          reasonLabel={tSafe("purchasing.bills.voidReason", "Why is it voided?")}
          confirmLabel={tSafe("purchasing.bills.void", "Void bill")}
          onConfirm={voidBill}
        />
      ) : null}
    </div>
  );
}
