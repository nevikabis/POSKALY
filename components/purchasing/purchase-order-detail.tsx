"use client";

import { useState } from "react";
import { useTranslations } from "next-intl";
import { ArrowRight } from "@/components/icons/i/arrow-right";
import { Ban } from "@/components/icons/i/ban";
import { Lock } from "@/components/icons/i/lock";
import { PackageCheck } from "@/components/icons/i/package-check";
import { Pencil } from "@/components/icons/i/pencil";
import { RotateCcw } from "@/components/icons/i/rotate-ccw";
import { Send } from "@/components/icons/i/send";
import Link from "@/components/language/link";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { DateCell } from "@/components/ui/data-table";
import { useConfirmation } from "@/components/ui/confirmation-dialog";
import { TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { toast } from "@/components/ui/toast-notification";
import { FactList } from "@/components/common/fact-list";
import { RecordHeader } from "@/components/common/record-header";
import { RecordLayout } from "@/components/common/record-layout";
import { TableFrame } from "@/components/common/table-frame";
import { useFormatQuantity } from "@/components/inventory/inventory-ui";
import { PurchaseOrderReceiveDialog } from "@/components/purchasing/purchase-order-receive-dialog";
import { LinkedDocuments, PurchaseOrderStatusBadge, ReceiptReversedBadge, newIdempotencyKey } from "@/components/purchasing/purchasing-ui";
import { useFallbackTranslator } from "@/hooks/use-fallback-translator";
import { useRouter } from "@/hooks/use-locale-navigation";
import { apiClient, describeApiError } from "@/lib/api/client";
import type { PurchaseOrderView } from "@/lib/purchasing/purchase-orders";
import type { PurchaseOrderEventType } from "@/lib/purchasing/purchase-statuses";
import { useCurrency } from "@/providers/currency-provider";

type Action = "send" | "draft" | "close" | "cancel";

/** One purchase order: its lines with what has arrived, what can be done next, its receipts and history. */
export function PurchaseOrderDetail({ order, today }: { order: PurchaseOrderView; today: string }) {
  const t = useTranslations();
  const tSafe = useFallbackTranslator(t);
  const router = useRouter();
  const { confirm } = useConfirmation();
  const formatQuantity = useFormatQuantity();
  const { formatPrice } = useCurrency();
  const [busy, setBusy] = useState<Action | null>(null);
  const [receiveOpen, setReceiveOpen] = useState(false);
  const { can } = order;

  const run = async (action: Action, success: string) => {
    setBusy(action);
    try {
      await apiClient.post(`/api/purchases/orders/${order.id}/${action}`, {}, { headers: { "Idempotency-Key": newIdempotencyKey(`order-${action}`) } });
      toast.success(success);
      router.refresh();
    } catch (error) {
      toast.error(describeApiError(error, tSafe("purchasing.orders.detail.failed", "The order was not changed")));
    } finally {
      setBusy(null);
    }
  };

  const ask = async (action: "close" | "cancel") => {
    const confirmed = await confirm(
      action === "close"
        ? {
            title: tSafe("purchasing.orders.detail.closeTitle", "Close this order?"),
            description:
              order.status === "received"
                ? tSafe("purchasing.orders.detail.closeReceived", "Everything arrived. A closed order is kept for the record.")
                : tSafe("purchasing.orders.detail.closePartial", "What has not arrived will not be received on this order. Goods already in stock stay."),
            confirmText: tSafe("purchasing.orders.detail.close", "Close order"),
            cancelText: t("common.cancel"),
          }
        : {
            title: tSafe("purchasing.orders.detail.cancelTitle", "Cancel this order?"),
            description: tSafe("purchasing.orders.detail.cancelDescription", "Nothing has arrived on it. A cancelled order cannot be reopened."),
            confirmText: tSafe("purchasing.orders.detail.cancel", "Cancel order"),
            cancelText: t("common.cancel"),
            variant: "destructive",
          },
    );
    if (!confirmed) return;
    await run(
      action,
      action === "close" ? tSafe("purchasing.orders.detail.closed", "Order closed") : tSafe("purchasing.orders.detail.cancelled", "Order cancelled"),
    );
  };

  const eventLabel = (type: PurchaseOrderEventType, receipt?: string) =>
    ({
      created: tSafe("purchasing.orders.history.created", "Order created"),
      edited: tSafe("purchasing.orders.history.edited", "Draft edited"),
      sent: tSafe("purchasing.orders.history.sent", "Sent to the supplier"),
      returned_to_draft: tSafe("purchasing.orders.history.returned_to_draft", "Back to draft"),
      received: tSafe("purchasing.orders.history.received", "Goods received on {receipt}", { receipt: receipt ?? "" }),
      receipt_reversed: tSafe("purchasing.orders.history.receipt_reversed", "{receipt} reversed: its goods are due again", { receipt: receipt ?? "" }),
      closed: tSafe("purchasing.orders.history.closed", "Order closed"),
      cancelled: tSafe("purchasing.orders.history.cancelled", "Order cancelled"),
    })[type];

  const primary = can.receive ? (
    <Button disabled={busy !== null} onClick={() => setReceiveOpen(true)} data-testid="po-receive">
      <PackageCheck aria-hidden />
      {tSafe("purchasing.orders.detail.receive", "Receive goods")}
    </Button>
  ) : can.send ? (
    <Button loading={busy === "send"} disabled={busy !== null} onClick={() => void run("send", tSafe("purchasing.orders.detail.sent", "Order sent"))}>
      <Send aria-hidden />
      {tSafe("purchasing.orders.detail.send", "Send order")}
    </Button>
  ) : undefined;

  return (
    <div className="space-y-4" data-testid="purchase-order-detail">
      <RecordHeader
        title={order.number}
        status={<PurchaseOrderStatusBadge status={order.status} />}
        meta={[
          <span key="route" className="inline-flex flex-wrap items-center gap-1">
            {order.supplier.name}
            <ArrowRight className="size-3.5" aria-hidden />
            {order.location.name}
          </span>,
        ]}
        secondary={[
          can.edit ? (
            <Button variant="secondary" asChild>
              <Link href={`/purchases/orders/${order.id}/edit`}>
                <Pencil aria-hidden />
                {tSafe("purchasing.orders.detail.edit", "Edit")}
              </Link>
            </Button>
          ) : undefined,
          can.return_to_draft ? (
            <Button variant="secondary" loading={busy === "draft"} disabled={busy !== null} onClick={() => void run("draft", tSafe("purchasing.orders.detail.drafted", "Order back to draft"))}>
              <RotateCcw aria-hidden />
              {tSafe("purchasing.orders.detail.toDraft", "Back to draft")}
            </Button>
          ) : undefined,
        ]}
        more={[
          ...(can.close ? [{ key: "close", label: tSafe("purchasing.orders.detail.close", "Close order"), icon: <Lock />, disabled: busy !== null, onSelect: () => void ask("close") }] : []),
          ...(can.cancel ? [{ key: "cancel", label: tSafe("purchasing.orders.detail.cancel", "Cancel order"), icon: <Ban />, destructive: true, disabled: busy !== null, onSelect: () => void ask("cancel") }] : []),
        ]}
        primary={primary}
      />

      <RecordLayout
        railLabel={tSafe("purchasing.detail.details", "Details")}
        lead={
          <Card>
            <CardHeader>
              <CardTitle>{tSafe("purchasing.fields.lines", "Products")}</CardTitle>
            </CardHeader>
            <CardContent className="overflow-x-auto">
              <TableFrame tableClassName="min-w-[640px]" data-testid="po-lines">
                <TableHeader>
                  <TableRow>
                    <TableHead>{tSafe("purchasing.columns.product", "Product")}</TableHead>
                    <TableHead className="text-end">{tSafe("purchasing.columns.ordered", "Ordered")}</TableHead>
                    <TableHead className="text-end">{tSafe("purchasing.columns.received", "Received")}</TableHead>
                    <TableHead className="text-end">{tSafe("purchasing.fields.unitCost", "Unit cost")}</TableHead>
                    <TableHead className="text-end">{tSafe("purchasing.fields.tax", "Tax")}</TableHead>
                    <TableHead className="text-end">{tSafe("purchasing.totals.total", "Total")}</TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {order.lines.map((line) => (
                    <TableRow key={line.id}>
                      <TableCell>
                        <div className="font-medium">{line.name}</div>
                        {line.sku ? <div className="font-mono text-caption text-ink-3">{line.sku}</div> : null}
                      </TableCell>
                      <TableCell className="text-end tabular-nums">
                        {formatQuantity(line.quantity)} {line.unit.symbol}
                        {/* Posmic CG-37 (D-490): entered in a pack: how many of it. */}
                        {line.pack ? <span className="block text-xs text-muted-foreground">{`${formatQuantity(line.pack.qty)} ${line.pack.symbol}`}</span> : null}
                      </TableCell>
                      <TableCell className={`text-end tabular-nums ${line.receivableQuantity > 0 && line.receivedQuantity > 0 ? "text-status-warning-ink" : ""}`}>
                        {formatQuantity(line.receivedQuantity)}
                      </TableCell>
                      <TableCell className="text-end tabular-nums">{formatPrice(line.unitCost)}</TableCell>
                      <TableCell className="text-end text-ink-2">{line.tax.groupId ? `${line.tax.groupName ?? ""} ${line.tax.rate}%` : tSafe("purchasing.tax.none", "No tax")}</TableCell>
                      <TableCell className="text-end tabular-nums">{formatPrice(line.total)}</TableCell>
                    </TableRow>
                  ))}
                </TableBody>
              </TableFrame>
              <dl className="ms-auto mt-3 grid max-w-xs grid-cols-2 gap-x-6 gap-y-1 text-small">
                <dt className="text-ink-2">{tSafe("purchasing.totals.subtotal", "Subtotal")}</dt>
                <dd className="text-end tabular-nums">{formatPrice(order.subtotal)}</dd>
                <dt className="text-ink-2">{tSafe("purchasing.totals.tax", "Tax")}</dt>
                <dd className="text-end tabular-nums">{formatPrice(order.taxTotal)}</dd>
                <dt className="font-semibold">{tSafe("purchasing.totals.total", "Total")}</dt>
                <dd className="text-end font-semibold tabular-nums">{formatPrice(order.total)}</dd>
              </dl>
            </CardContent>
          </Card>
        }
        rail={
          <FactList
            title={tSafe("purchasing.detail.details", "Details")}
            facts={[
              { key: "supplier", label: tSafe("purchasing.fields.supplier", "Supplier"), value: <Link className="underline-offset-4 hover:underline" href={`/suppliers/${order.supplier.id}`}>{order.supplier.name}</Link> },
              { key: "branch", label: tSafe("purchasing.fields.branch", "Branch"), value: order.location.name },
              { key: "orderDate", label: tSafe("purchasing.fields.orderDate", "Order date"), value: <DateCell date={order.orderDate} format="medium" /> },
              { key: "expected", label: tSafe("purchasing.fields.expectedDate", "Expected by"), value: order.expectedDate ? <DateCell date={order.expectedDate} format="medium" /> : "—" },
              { key: "reference", label: tSafe("purchasing.fields.supplierQuote", "Supplier's quote or reference"), value: order.supplierReference },
              { key: "tax", label: tSafe("purchasing.fields.pricesIncludeTax", "Prices include tax"), value: order.pricesIncludeTax ? t("common.yes") : t("common.no") },
              { key: "createdBy", label: tSafe("purchasing.detail.createdBy", "Created by"), value: order.createdBy },
              {
                key: "sent",
                label: tSafe("purchasing.detail.sentBy", "Sent"),
                value: order.sentAt ? (
                  <span>
                    <DateCell date={order.sentAt} format="medium" />
                    {order.sentBy ? ` · ${order.sentBy}` : ""}
                  </span>
                ) : null,
              },
              { key: "note", label: tSafe("purchasing.fields.note", "Note"), value: order.note },
            ]}
          />
        }
      >
        <LinkedDocuments
          title={tSafe("purchasing.orders.detail.receipts", "Goods received")}
          rows={order.receipts.map((receipt) => ({
            key: receipt.id,
            href: `/purchases/receipts/${receipt.id}`,
            number: receipt.number,
            date: receipt.receivedAt,
            amount: receipt.totalValue,
            struck: receipt.reversed,
            badge: receipt.reversed ? <ReceiptReversedBadge /> : undefined,
          }))}
        />

        <Card>
          <CardHeader>
            <CardTitle>{tSafe("purchasing.detail.history", "History")}</CardTitle>
          </CardHeader>
          <CardContent>
            <ol className="space-y-3" data-testid="po-history">
              {[...order.events].reverse().map((event) => (
                <li key={event.id} className="text-small">
                  <p className="font-medium">{eventLabel(event.type, event.goodsReceiptNumber)}</p>
                  <p className="text-caption text-ink-3">
                    <DateCell date={event.at} format="long" />
                    {event.by ? ` · ${event.by}` : ""}
                  </p>
                  {event.note ? <p className="mt-1 text-caption italic text-ink-3">{event.note}</p> : null}
                </li>
              ))}
            </ol>
          </CardContent>
        </Card>
      </RecordLayout>

      {can.receive ? <PurchaseOrderReceiveDialog order={order} open={receiveOpen} onOpenChange={setReceiveOpen} today={today} /> : null}
    </div>
  );
}
