"use client";

import { useState } from "react";
import { useLocale, useTranslations } from "next-intl";
import { ArrowRight } from "@/components/icons/i/arrow-right";
import { FileText } from "@/components/icons/i/file-text";
import { RotateCcw } from "@/components/icons/i/rotate-ccw";
import { Undo2 } from "@/components/icons/i/undo-2";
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
import { BillStatusBadge, BillingStatusBadge, LinkedDocuments, Notice, ReceiptReversedBadge } from "@/components/purchasing/purchasing-ui";
import { useFallbackTranslator } from "@/hooks/use-fallback-translator";
import { useRouter } from "@/hooks/use-locale-navigation";
import { apiClient, describeApiError } from "@/lib/api/client";
import { formatCalendarDay } from "@/lib/dates/calendar-day";
import { shownBatchNumber } from "@/lib/inventory/batch-number";
import type { GoodsReceiptView } from "@/lib/purchasing/goods-receipts";
import type { SupplierBillStatus } from "@/lib/purchasing/purchase-statuses";
import { useCurrency } from "@/providers/currency-provider";

/**
 * One goods receipt: what arrived at what cost, what of it is billed and what
 * went back. A receipt entered by mistake is reversed while nothing on it is
 * billed or returned: who, when and why, or the button for someone who may.
 */
export function GoodsReceiptDetail({ receipt }: { receipt: GoodsReceiptView }) {
  const t = useTranslations();
  const locale = useLocale();
  const tSafe = useFallbackTranslator(t);
  const router = useRouter();
  const formatQuantity = useFormatQuantity();
  const { formatPrice } = useCurrency();
  const [reverseOpen, setReverseOpen] = useState(false);

  const reverse = async (reason: string, requestKey: string) => {
    try {
      await apiClient.post(`/api/purchases/receipts/${receipt.id}/reverse`, { reason }, { headers: { "Idempotency-Key": requestKey } });
      toast.success(tSafe("purchasing.receipts.reverseDone", "{number} was reversed: its goods left stock", { number: receipt.number }));
      router.refresh();
      return true;
    } catch (error) {
      toast.error(describeApiError(error, tSafe("purchasing.receipts.reverseFailed", "The receipt was not reversed")));
      return false;
    }
  };

  return (
    <div className="space-y-4" data-testid="goods-receipt-detail">
      <RecordHeader
        title={receipt.number}
        status={receipt.status === "reversed" ? <ReceiptReversedBadge /> : <BillingStatusBadge status={receipt.billingStatus} />}
        meta={[
          <span key="route" className="inline-flex flex-wrap items-center gap-1">
            {receipt.supplier.name}
            <ArrowRight className="size-3.5" aria-hidden />
            {receipt.location.name}
          </span>,
        ]}
        secondary={[
          receipt.can.return ? (
            <Button variant="secondary" asChild>
              <Link href={`/purchases/returns/new?receipt=${receipt.id}`}>
                <Undo2 aria-hidden />
                {tSafe("purchasing.receipts.return", "Return goods")}
              </Link>
            </Button>
          ) : undefined,
        ]}
        more={
          receipt.can.reverse
            ? [{ key: "reverse", label: tSafe("purchasing.receipts.reverse", "Reverse receipt"), icon: <RotateCcw />, destructive: true, onSelect: () => setReverseOpen(true) }]
            : []
        }
        primary={
          receipt.can.bill ? (
            <Button asChild>
              <Link href={`/purchases/bills/new?supplierId=${receipt.supplier.id}&locationId=${receipt.location.id}&receipt=${receipt.id}`}>
                <FileText aria-hidden />
                {tSafe("purchasing.receipts.bill", "Record the bill")}
              </Link>
            </Button>
          ) : undefined
        }
      />

      {receipt.reversed ? (
        <Notice tone="rose" testId="receipt-reversed">
          <p className="font-medium">{tSafe("purchasing.receipts.reversedTitle", "This receipt was reversed")}</p>
          <p>
            <DateCell date={receipt.reversed.at} format="medium" />
            {receipt.reversed.by ? ` · ${tSafe("purchasing.receipts.reversedBy", "by {name}", { name: receipt.reversed.by })}` : ""}
          </p>
          {receipt.reversed.reason ? <p>{tSafe("purchasing.receipts.reversedWhy", "Why: {reason}", { reason: receipt.reversed.reason })}</p> : null}
          <p className="mt-1 text-caption">
            {receipt.reversed.stockValue !== undefined
              ? tSafe("purchasing.receipts.reversedHintValue", "Its goods left stock (worth {amount} there) and are due again on their order.", {
                  amount: formatPrice(receipt.reversed.stockValue),
                })
              : tSafe("purchasing.receipts.reversedHint", "Its goods left stock and are due again on their order.")}
          </p>
        </Notice>
      ) : null}

      <RecordLayout
        railLabel={tSafe("purchasing.detail.details", "Details")}
        lead={
          <Card>
            <CardHeader>
              <CardTitle>{tSafe("purchasing.fields.lines", "Products")}</CardTitle>
            </CardHeader>
            <CardContent className="overflow-x-auto">
              <TableFrame tableClassName="min-w-[640px]" data-testid="grn-lines">
                <TableHeader>
                  <TableRow>
                    <TableHead>{tSafe("purchasing.columns.product", "Product")}</TableHead>
                    <TableHead className="text-end">{tSafe("purchasing.columns.received", "Received")}</TableHead>
                    <TableHead className="text-end">{tSafe("purchasing.receive.netCost", "Unit cost, net of tax")}</TableHead>
                    <TableHead className="text-end">{tSafe("purchasing.columns.value", "Value")}</TableHead>
                    <TableHead className="text-end">{tSafe("purchasing.columns.billed", "Billed")}</TableHead>
                    <TableHead className="text-end">{tSafe("purchasing.columns.returned", "Returned")}</TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {receipt.lines.map((line) => (
                    <TableRow key={line.id}>
                      <TableCell>
                        <div className="font-medium">{line.name}</div>
                        {line.batchNumber || line.expiryDate ? (
                          <div className="mt-0.5 text-caption text-ink-3" data-receipt-line-batch="">
                            {shownBatchNumber(line.batchNumber ?? "", line.expiryDate)
                              ? tSafe("sales.batches.line", "Batch {number} · {qty}", { number: line.batchNumber ?? "", qty: `${formatQuantity(line.quantity)} ${line.unit.symbol}` })
                              : `${formatQuantity(line.quantity)} ${line.unit.symbol}`}
                            {line.manufacturedDate ? ` · ${tSafe("sales.batches.manufactured", "made {day}", { day: formatCalendarDay(line.manufacturedDate, locale) })}` : ""}
                            {line.expiryDate ? ` · ${tSafe("sales.batches.expires", "expires {day}", { day: formatCalendarDay(line.expiryDate, locale) })}` : ""}
                          </div>
                        ) : null}
                        {line.sku ? <div className="font-mono text-caption text-ink-3">{line.sku}</div> : null}
                      </TableCell>
                      <TableCell className="text-end tabular-nums">
                        {formatQuantity(line.quantity)} {line.unit.symbol}
                    {/* Posmic CG-37 (D-490): entered in a pack: how many of it. */}
                    {line.pack ? <span className="block text-xs text-muted-foreground">{`${formatQuantity(line.pack.qty)} ${line.pack.symbol}`}</span> : null}
                      </TableCell>
                      <TableCell className="text-end tabular-nums">{formatPrice(line.unitCost)}</TableCell>
                      <TableCell className="text-end tabular-nums">{formatPrice(line.value)}</TableCell>
                      <TableCell className="text-end tabular-nums">{formatQuantity(line.billedQuantity)}</TableCell>
                      <TableCell className="text-end tabular-nums">{line.returnedQuantity > 0 ? <span className="text-status-danger-ink">{formatQuantity(line.returnedQuantity)}</span> : formatQuantity(0)}</TableCell>
                    </TableRow>
                  ))}
                </TableBody>
              </TableFrame>
            </CardContent>
          </Card>
        }
        rail={
          <FactList
            title={tSafe("purchasing.detail.details", "Details")}
            facts={[
              { key: "supplier", label: tSafe("purchasing.fields.supplier", "Supplier"), value: <Link className="underline-offset-4 hover:underline" href={`/suppliers/${receipt.supplier.id}`}>{receipt.supplier.name}</Link> },
              { key: "branch", label: tSafe("purchasing.fields.branch", "Branch"), value: receipt.location.name },
              { key: "receivedAt", label: tSafe("purchasing.fields.receivedAt", "Received on"), value: <DateCell date={receipt.receivedAt} format="medium" /> },
              {
                key: "order",
                label: tSafe("purchasing.receipts.order", "Order"),
                value: receipt.purchaseOrder ? (
                  <Link className="font-mono underline-offset-4 hover:underline" href={`/purchases/orders/${receipt.purchaseOrder.id}`}>
                    {receipt.purchaseOrder.number}
                  </Link>
                ) : (
                  tSafe("purchasing.receipts.noOrder", "Without an order")
                ),
              },
              { key: "reference", label: tSafe("purchasing.fields.deliveryNote", "Delivery note or invoice number"), value: receipt.supplierReference },
              { key: "stockValue", label: tSafe("purchasing.receipts.stockValueLabel", "Stock value in"), value: formatPrice(receipt.totalValue) },
              { key: "receivedBy", label: tSafe("purchasing.detail.receivedBy", "Received by"), value: receipt.createdBy },
              { key: "note", label: tSafe("purchasing.fields.note", "Note"), value: receipt.note },
            ]}
          />
        }
      >
        <LinkedDocuments
          title={tSafe("purchasing.receipts.bills", "Bills")}
          rows={receipt.bills.map((bill) => ({
            key: bill.id,
            href: `/purchases/bills/${bill.id}`,
            number: bill.number,
            amount: bill.total,
            badge: <BillStatusBadge status={bill.status as SupplierBillStatus} />,
          }))}
        />
        <LinkedDocuments
          title={tSafe("purchasing.receipts.returns", "Returns")}
          rows={receipt.returns.map((entry) => ({
            key: entry.id,
            href: `/purchases/returns/${entry.id}`,
            number: entry.number,
            date: entry.returnedAt,
            amount: entry.totalValue,
          }))}
        />
      </RecordLayout>

      {receipt.can.reverse ? (
        <ReverseReasonDialog
          open={reverseOpen}
          onOpenChange={setReverseOpen}
          title={tSafe("purchasing.receipts.reverseTitle", "Reverse {number}?", { number: receipt.number })}
          description={tSafe(
            "purchasing.receipts.reverseBody",
            "For a receipt entered by mistake (the wrong quantity, supplier or branch). Its goods leave the branch's stock, they are due again on their order, and the books get its reversal, dated now. It cannot be undone; enter the correct receipt after.",
          )}
          reasonLabel={tSafe("purchasing.receipts.reverseReason", "Why is it reversed?")}
          confirmLabel={tSafe("purchasing.receipts.reverse", "Reverse receipt")}
          onConfirm={reverse}
        />
      ) : null}
    </div>
  );
}
