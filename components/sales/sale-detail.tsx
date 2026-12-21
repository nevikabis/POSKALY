"use client";

import { useState } from "react";
import { useTranslations } from "next-intl";
import { Ban } from "@/components/icons/i/ban";
import { Undo2 } from "@/components/icons/i/undo-2";
import { ArrowLeft } from "@/components/icons/i/arrow-left";
import { returnSalePath } from "@/lib/pos/pos-deep-link";
import { Loader2 } from "@/components/icons/i/loader-2";
import { MoreHorizontal } from "@/components/icons/i/more-horizontal";
import { Printer } from "@/components/icons/i/printer";
import { ReceiptText } from "@/components/icons/i/receipt-text";
import Link from "@/components/language/link";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Label } from "@/components/ui/label";
import { NativeSelect } from "@/components/ui/native-select";
import { Textarea } from "@/components/ui/textarea";
import { TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { toast } from "@/components/ui/toast-notification";
import { useDateTimeText } from "@/components/ui/data-table";
import { FactList, type Fact } from "@/components/common/fact-list";
import { IconTile } from "@/components/common/icon-tile";
import { RecordHeader } from "@/components/common/record-header";
import { RecordLayout } from "@/components/common/record-layout";
import { StatStrip, StatStripCell } from "@/components/common/stat-strip";
import { TableFrame } from "@/components/common/table-frame";
import { CustomerBadges, type CustomerBadge } from "@/components/customers/customer-badges";
import { PrintInvoiceButton } from "@/components/invoice-templates/print/print-invoice-button";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { PaymentStatusBadge, SaleStatusBadge, useChannelLabel, useTenderLabel } from "@/components/sales/sales-ui";
import { SaleAutoParts } from "@/components/auto-parts/sale-auto-parts";
import { SaleWarrantyCardsCard } from "@/components/electronics/sale-warranty-cards-card";
import { SaleFeedbackCard } from "@/components/sales/sale-feedback-card";
import type { FeedbackRow } from "@/lib/customers/feedback-values";
import { useFallbackTranslator } from "@/hooks/use-fallback-translator";
import { useRouter } from "@/hooks/use-locale-navigation";
import { apiClient, describeApiError } from "@/lib/api/client";
import { shownBatchNumber } from "@/lib/inventory/batch-number";
import { roundMoney } from "@/lib/intl/money";
import { receiptLineSources } from "@/lib/pos/receipt-figures";
import type { PrintKit } from "@/lib/invoice-templates/print-kit";
import { groupReturnedLines } from "@/lib/sales/combo-return";
import type { SaleDetail as SaleDetailView } from "@/lib/sales/sale-read";
import type { BackofficeVoidCash } from "@/lib/sales/void-sale";
import { useCurrencyFormatter } from "@/providers/currency-provider";

/**
 * One sale: its lines, the money taken, what came back, and — for whoever
 * may edit sales — the void. A till sale is voided from the till in its own
 * session; from here it is the back office's `sales.edit` (lib/sales/void-sale.ts),
 * and cash a till took goes back out of an open drawer at the sale's branch
 * (`voidCash`), never while a drawer holding it is still open.
 *
 * With a Sale invoice default (`invoicePrint`, D-P06) the print button is
 * **Print invoice** and the page's own print moves into the menu beside it;
 * without one the page prints as it always has.
 */
export function SaleDetail({
  sale,
  can,
  voidCash = null,
  invoicePrint = null,
  timeZone,
  customerBadges = null,
  feedback = null,
}: {
  sale: SaleDetailView;
  /** `returnAtTill`: the viewer may take a return at the till (`pos.access` and `pos.return`). */
  can: { void: boolean; chargeCores?: boolean; readCoreRules?: boolean; returnAtTill?: boolean };
  voidCash?: BackofficeVoidCash | null;
  invoicePrint?: PrintKit | null;
  /** The business's timezone, for the times shown. */
  timeZone?: string;
  /** CRM P6: the sale's customer's badges as of now (their tier and group); null: none. */
  customerBadges?: { tier: CustomerBadge | null; group: CustomerBadge | null } | null;
  /** CRM 2 P47: the customer's answer about this sale; null: none. */
  feedback?: FeedbackRow | null;
}) {
  const t = useTranslations();
  const tSafe = useFallbackTranslator(t);
  const ts = useTranslations("sales");
  const tDiscount = useTranslations("pos.discount");
  const discountReasonWords = (reason: string | null | undefined) => (reason && (DISCOUNT_REASON_CODES as readonly string[]).includes(reason) ? tDiscount(`reasons.${reason}`) : reason);
  const tPrint = useTranslations("invoiceTemplates.printing");
  const tx = useTranslations("sales.exchangeCredits");
  const router = useRouter();
  const tenderLabel = useTenderLabel();
  const channelLabel = useChannelLabel();
  const fp = useCurrencyFormatter(sale.currency);
  const [reason, setReason] = useState("");
  const [voiding, setVoiding] = useState(false);
  const [showVoid, setShowVoid] = useState(false);
  const [drawerId, setDrawerId] = useState(voidCash?.drawers[0]?.sessionId ?? "");

  // The business's clock, as the sales list shows the same sale.
  const when = useDateTimeText(timeZone);
  const qty = (value: number, decimals: number) => (decimals > 0 ? String(Number(value.toFixed(decimals))) : String(Math.round(value)));

  // The cash to hand back out of a drawer, once every drawer holding it is closed.
  const cashOut = voidCash && voidCash.amount > 0 && !voidCash.openDrawer ? voidCash : null;
  const voidBlocked = Boolean(voidCash?.openDrawer) || Boolean(cashOut && (cashOut.drawers.length === 0 || !drawerId));

  const voidSale = async () => {
    if (!reason.trim()) return toast.error(ts("void.reasonRequired"));
    setVoiding(true);
    try {
      await apiClient.post(`/api/sales/${sale.id}/void`, { reason: reason.trim(), ...(cashOut ? { registerSessionId: drawerId } : {}) });
      toast.success(ts("void.done", { number: sale.number }));
      setShowVoid(false);
      router.refresh();
    } catch (error) {
      toast.error(describeApiError(error, ts("void.failed")));
    } finally {
      setVoiding(false);
    }
  };

  const canVoid = can.void && sale.status === "completed";
  // A return beside Print, at the till's Sales box opened at this sale (money leaves a drawer from there), when nothing is owed.
  const canReturn = can.returnAtTill === true && sale.due <= 0 && (sale.status === "completed" || sale.status === "partially_returned");

  // B2: the rail holds what the header and the strip do not say (the branch, register and date are in the header's line).
  const detailFacts: Fact[] = [
    {
      key: "customer",
      label: ts("columns.customer"),
      value: customerBadges ? (
        <span className="flex flex-wrap items-center justify-end gap-1.5">
          {sale.customerName || ts("walkIn")}
          <CustomerBadges size="xs" tier={customerBadges.tier} group={customerBadges.group} />
        </span>
      ) : (
        sale.customerName || ts("walkIn")
      ),
    },
    { key: "phone", label: ts("columns.phone"), value: sale.customerPhone },
    // Who sold it is always said: a dash when the cashier's account is gone.
    { key: "cashier", label: ts("columns.cashier"), value: sale.cashierName || "—" },
    { key: "salesperson", label: ts("columns.salesperson"), value: sale.salespersonId ? sale.salespersonName || "—" : null },
    { key: "kiosk", label: ts("kioskOrder"), value: sale.kioskOrder ? ts("kioskOrderReference", { ticket: sale.kioskOrder.ticket, number: sale.kioskOrder.number }) : null },
    { key: "offline", label: ts("offlineNumber"), value: sale.localReceiptNumber },
    { key: "synced", label: ts("syncedAt"), value: sale.syncedAt ? when(sale.syncedAt) : null },
    { key: "discount", label: ts("discountReason"), value: discountReasonWords(sale.discountMeta?.reason) },
    // Roles review 10: who approved what the cashier could not do alone.
    {
      key: "approvals",
      label: tSafe("pos.managerApproval.approvedBy", "Approved by"),
      value:
        (sale.approvals ?? []).length > 0
          ? (sale.approvals ?? [])
              .map((approval) => `${approval.byName || "—"} (${approval.actions.map((action) => tSafe(`pos.managerApproval.actions.${action}`, action)).join(", ")})`)
              .join("; ")
          : null,
    },
    { key: "note", label: ts("note"), value: sale.note },
  ];

  const rail = (
    <>
      <FactList title={ts("detailsTitle")} facts={detailFacts} />
      <Card>
        <CardHeader>
          <CardTitle>{ts("tendersTitle")}</CardTitle>
        </CardHeader>
        <CardContent className="space-y-2 text-small">
          {sale.tenders.length === 0 ? <p className="text-ink-3">{ts("noTenders")}</p> : null}
          {sale.tenders.map((tender, index) => (
            <div key={index} className="flex items-start justify-between gap-2">
              <div>
                <div className="font-medium">
                  {tenderLabel(tender.method)}
                  {tender.kind === "balance" ? <span className="ms-1 text-caption text-ink-3">{ts("balancePayment")}</span> : null}
                </div>
                <div className="text-caption text-ink-3">
                  {when(tender.collectedAt)}
                  {tender.reference ? ` · ${tender.reference}` : ""}
                  {tender.change ? ` · ${ts("change", { amount: fp(tender.change) })}` : ""}
                </div>
              </div>
              <span className="font-semibold tabular-nums">{fp(tender.amount)}</span>
            </div>
          ))}
        </CardContent>
      </Card>

      {receiptsOf(sale).length > 0 ? (
        <Card>
          <CardHeader>
            <CardTitle>{tSafe("receivables.saleReceipts.title", "Paid by receipts")}</CardTitle>
          </CardHeader>
          <CardContent className="space-y-2 text-small">
            {receiptsOf(sale).map((receipt) => (
              <div key={receipt.id} className="flex items-center justify-between gap-2">
                <Link href={`/accounting/receipts/${receipt.id}`} className="font-mono text-xs underline-offset-4 hover:underline">
                  {receipt.number}
                </Link>
                <span className={`tabular-nums ${receipt.status === "reversed" ? "text-ink-3 line-through" : "font-semibold"}`}>
                  {fp(receipt.amount)}
                </span>
              </div>
            ))}
            {receiptsOf(sale).some((receipt) => receipt.status === "reversed") ? (
              <p className="text-caption text-ink-3">{tSafe("receivables.saleReceipts.reversedHint", "A struck-out receipt was reversed: the sale owes that amount again.")}</p>
            ) : null}
          </CardContent>
        </Card>
      ) : null}

      {sale.returns.length > 0 ? (
        <Card>
          <CardHeader>
            <CardTitle>{ts("returns.title")}</CardTitle>
          </CardHeader>
          <CardContent className="space-y-3 text-small">
            {sale.returns.map((row) => (
              <div key={row.id} className="rounded-control border border-border p-3">
                <div className="flex items-center justify-between">
                  <span className="font-mono text-xs">{row.number}</span>
                  <span className="font-semibold tabular-nums">{fp(row.refund.amount)}</span>
                </div>
                <div className="mt-1 text-caption text-ink-3">
                  {when(row.returnedAt)} · {row.refund.method === "exchange" ? ts("returns.exchange") : row.refund.method === "store_credit" ? ts("returns.storeCredit") : tenderLabel(row.refund.method)} · {row.reason}
                  {row.approvedBy ? ` · ${tSafe("pos.managerApproval.approvedBy", "Approved by")}: ${row.approvedBy}` : ""}
                </div>
                <ul className="mt-2 space-y-0.5 text-caption">
                  {/* A combo once, its parts under it (docs/COMBO_PLAN.md §4.6). */}
                  {groupReturnedLines(row.lines, sale.lines, sale.combos).map((group, index) =>
                    group.kind === "line" ? (
                      <li key={index}>
                        {group.line.qty} × {group.line.name}
                        {group.line.condition === "damaged" ? ` (${ts("returns.damaged")})` : ""}
                      </li>
                    ) : (
                      <li key={index} data-testid="return-combo-row">
                        <span className="font-medium">
                          {group.qty} × {group.name}
                        </span>{" "}
                        <span className="rounded-full bg-action-soft px-1.5 py-0.5 text-micro font-medium text-action-ink">{ts("combo.badge")}</span>
                        <ul className="mt-0.5 space-y-0.5 ps-4 text-ink-3">
                          {group.parts.map((line, part) => (
                            <li key={part}>
                              {line.qty} × {line.name}
                              {line.condition === "damaged" ? ` (${ts("returns.damaged")})` : ""}
                            </li>
                          ))}
                        </ul>
                      </li>
                    ),
                  )}
                </ul>
              </div>
            ))}
          </CardContent>
        </Card>
      ) : null}

      <SaleAutoParts key={sale.id} sale={sale} fp={fp} canCharge={can.chargeCores === true} canReadRules={can.readCoreRules === true} />
      <SaleFeedbackCard feedback={feedback} />
      <SaleWarrantyCardsCard
        saleId={sale.id}
        eligibleUnits={sale.lines.flatMap((line) => (line.serials ?? []).flatMap((unit) =>
          unit.canIssueWarranty ? [{ ...unit, name: line.name }] : [],
        ))}
      />
    </>
  );

  return (
    <div className="space-y-4" data-testid="sale-detail">
      <RecordHeader
        title={sale.number}
        thumb={<IconTile icon={<ReceiptText />} className="size-full rounded-card [&_svg:not([class*='size-'])]:size-7" />}
        status={
          <span className="flex flex-wrap gap-1.5">
            <SaleStatusBadge status={sale.status} />
            <PaymentStatusBadge status={sale.paymentStatus} dueKind={sale.dueKind} />
          </span>
        }
        meta={[sale.locationName, sale.channel === "pos" ? sale.registerName : channelLabel(sale.channel), when(sale.soldAt)]}
        secondary={[
          invoicePrint?.template ? (
            <span key="print" className="flex items-center gap-2">
              <PrintInvoiceButton sale={sale} kit={invoicePrint} onLegacyPrint={() => window.print()} />
              <DropdownMenu>
                <DropdownMenuTrigger asChild>
                  <Button variant="secondary" size="icon" aria-label={tPrint("more")} data-action="print-menu">
                    <MoreHorizontal className="h-4 w-4" />
                  </Button>
                </DropdownMenuTrigger>
                <DropdownMenuContent align="end">
                  {/* After the menu has closed, so the page prints without it. */}
                  <DropdownMenuItem data-action="print-page" onSelect={() => window.setTimeout(() => window.print(), 50)}>
                    <Printer className="me-1.5 h-4 w-4" />
                    {tPrint("printPage")}
                  </DropdownMenuItem>
                </DropdownMenuContent>
              </DropdownMenu>
            </span>
          ) : (
            <Button key="print" variant="secondary" onClick={() => window.print()}>
              <Printer className="me-1.5 h-4 w-4" />
              {t("common.print")}
            </Button>
          ),
          // The header holds two buttons: Return takes Back to list's place (it moves into the menu) while it is offered.
          canReturn ? (
            <Button key="return" asChild variant="secondary" data-sale-return="">
              <Link href={returnSalePath(sale.number)}>
                <Undo2 className="me-1.5 h-4 w-4" />
                {tSafe("sales.detail.return", "Return")}
              </Link>
            </Button>
          ) : (
            <Button key="back" variant="secondary" asChild>
              <Link href="/sales">{ts("backToList")}</Link>
            </Button>
          ),
        ]}
        more={
          canVoid || canReturn
            ? [
                ...(canReturn ? [{ key: "back-to-list", label: ts("backToList"), icon: <ArrowLeft />, href: "/sales" }] : []),
                ...(canVoid ? [{ key: "void-sale", label: ts("void.action"), icon: <Ban />, destructive: true, onSelect: () => setShowVoid((open) => !open) }] : []),
              ]
            : undefined
        }
      >
        <StatStrip>
          <StatStripCell label={ts("totals.total")} value={fp(sale.total)} strong />
          {sale.due > 0 ? <StatStripCell label={sale.dueKind === "credit" ? ts("totals.onAccount") : ts("totals.balanceDue")} value={fp(sale.due)} tone="rose" /> : null}
          {sale.returnedTotal > 0 ? <StatStripCell label={ts("totals.returned")} value={fp(sale.returnedTotal)} /> : null}
          <StatStripCell label={ts("columns.items")} value={String(sale.lines.length)} />
        </StatStrip>
      </RecordHeader>

      {showVoid ? (
        <Card className="border-status-danger-line">
          <CardHeader>
            <CardTitle>{ts("void.title")}</CardTitle>
          </CardHeader>
          <CardContent className="space-y-3">
            <p className="text-small text-ink-2">{ts("void.hint")}</p>
            {voidCash?.openDrawer ? (
              <p className="rounded-control border border-status-warning-line bg-status-warning-soft px-3 py-2 text-small text-status-warning-ink">
                {voidCash.openDrawer.till
                  ? ts("void.openDrawerTill", { drawer: voidCash.openDrawer.number })
                  : ts("void.openDrawerWait", { drawer: voidCash.openDrawer.number })}
              </p>
            ) : null}
            {cashOut ? (
              <div className="space-y-2">
                <p className="text-small font-medium">{tx("cashTitle", { amount: fp(cashOut.amount) })}</p>
                <p className="text-small text-ink-2">{tx("cashBody", { branch: sale.locationName })}</p>
                {cashOut.drawers.length === 0 ? (
                  <p className="text-small text-ink-2">{tx("noDrawer", { branch: sale.locationName })}</p>
                ) : (
                  <>
                    <Label htmlFor="void-drawer">{tx("drawer")}</Label>
                    <NativeSelect id="void-drawer" value={drawerId} onChange={(event) => setDrawerId(event.target.value)}>
                      {cashOut.drawers.map((drawer) => (
                        <option key={drawer.sessionId} value={drawer.sessionId}>
                          {drawer.registerName} · {drawer.number}
                        </option>
                      ))}
                    </NativeSelect>
                  </>
                )}
              </div>
            ) : null}
            <Textarea value={reason} onChange={(event) => setReason(event.target.value)} placeholder={ts("void.reasonPlaceholder")} rows={2} />
            <div className="flex justify-end gap-2">
              <Button variant="secondary" onClick={() => setShowVoid(false)} disabled={voiding}>
                {t("common.cancel")}
              </Button>
              <Button variant="destructive" onClick={() => void voidSale()} disabled={voiding || !reason.trim() || voidBlocked}>
                {voiding ? <Loader2 className="me-1.5 h-4 w-4 animate-spin" /> : <Ban className="me-1.5 h-4 w-4" />}
                {ts("void.confirm")}
              </Button>
            </div>
          </CardContent>
        </Card>
      ) : null}

      {sale.status === "voided" ? (
        <div className="rounded-card border border-status-danger-line bg-status-danger-soft px-4 py-3 text-small text-status-danger-ink">
          {ts("void.banner", { when: when(sale.voidedAt), reason: sale.voidReason ?? "" })}
        </div>
      ) : null}
      {sale.oversoldLines.length > 0 ? (
        <div className="rounded-card border border-status-warning-line bg-status-warning-soft px-4 py-3 text-small text-status-warning-ink">
          <p className="font-medium">{ts("oversoldTitle")}</p>
          <ul className="mt-1 list-disc ps-5">
            {sale.oversoldLines.map((line) => (
              <li key={line.name}>{ts("oversoldLine", { name: line.name, requested: line.requested, available: line.available })}</li>
            ))}
          </ul>
        </div>
      ) : null}

      <RecordLayout railLabel={ts("detailsTitle")} rail={rail}>
        <Card>
          <CardHeader>
            <CardTitle>{ts("linesTitle")}</CardTitle>
          </CardHeader>
          <CardContent>
            <TableFrame bare data-phone-lines="">
              <TableHeader>
                <TableRow>
                  <TableHead>{ts("columns.item")}</TableHead>
                  <TableHead className="text-end">{ts("columns.qty")}</TableHead>
                  <TableHead className="text-end">{ts("columns.price")}</TableHead>
                  <TableHead className="text-end">{ts("columns.tax")}</TableHead>
                  <TableHead className="text-end">{ts("columns.amount")}</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {/* A combo's parts together under it, at the place of its first part (docs/COMBO_PLAN.md §4.5). */}
                {receiptLineSources(sale.lines).flatMap((indices) => {
                  const first = sale.lines[indices[0]!]!;
                  const combo = first.comboId ? sale.combos.find((entry) => entry.id === first.comboId) : undefined;
                  const lines = indices.map((index) => sale.lines[index]!);
                  return [
                    ...(combo
                      ? [
                          <TableRow key={`combo-${combo.id}`} className="bg-subtle" data-testid="sale-combo-row">
                            <TableCell data-line="title">
                              <div className="flex items-center gap-2 font-medium">
                                {combo.name}
                                <span className="rounded-full bg-action-soft px-1.5 py-0.5 text-micro font-medium text-action-ink">{ts("combo.badge")}</span>
                              </div>
                              <div className="text-caption text-ink-3">
                                {combo.sku ? `${combo.sku} · ` : ""}
                                {combo.listTotal > roundMoney(combo.unitPrice * combo.qty) ? `${ts("combo.saved", { amount: fp(roundMoney(combo.listTotal - combo.unitPrice * combo.qty)) })} · ` : ""}
                                {combo.extraDiscount > 0 ? `${ts("lineDiscount", { amount: fp(combo.extraDiscount) })} · ` : ""}
                                {combo.returnedQty > 0 ? ts("returnedQty", { qty: String(combo.returnedQty) }) : ""}
                              </div>
                            </TableCell>
                            <TableCell className="text-end tabular-nums" data-line="fact">{combo.qty}</TableCell>
                            <TableCell className="text-end tabular-nums" data-line="fact" data-label="×">{fp(combo.unitPrice)}</TableCell>
                            <TableCell className="text-end tabular-nums" data-line="endfact" data-label={ts("columns.tax")}>{fp(roundMoney(lines.reduce((sum, line) => sum + (line.tax?.tax ?? 0), 0)))}</TableCell>
                            <TableCell className="text-end font-semibold tabular-nums" data-line="end">{fp(roundMoney(lines.reduce((sum, line) => sum + line.amount - line.saleDiscount, 0)))}</TableCell>
                          </TableRow>,
                        ]
                      : []),
                    ...lines.map((line) => (
                      <TableRow key={line.id} className={combo ? "text-ink-2" : undefined} data-combo-part={combo ? "" : undefined}>
                        <TableCell className={combo ? "ps-8" : undefined} data-line="title">
                          <div className={combo ? "text-sm" : "font-medium"}>{line.name}</div>
                          <div className="text-caption text-ink-3">
                            {line.sku ? `${line.sku} · ` : ""}
                            {line.lineDiscount
                              ? `${line.lineDiscount.source === "combo" ? ts("combo.share", { amount: fp(line.lineDiscount.amount) }) : ts("lineDiscount", { amount: fp(line.lineDiscount.amount) })} · `
                              : ""}
                            {line.returnedQty > 0 ? `${ts("returnedQty", { qty: qty(line.returnedQty, line.decimals) })} · ` : ""}
                            {line.oversold ? `${ts("oversold")} · ` : ""}
                            {line.note ?? ""}
                          </div>
                          {/* G11: the batches the units came from. */}
                          {(line.batches ?? []).length > 0 ? (
                            <div className="mt-0.5 space-y-0.5 text-caption text-ink-3" data-testid="sale-line-batches">
                              {(line.batches ?? []).map((batch) => (
                                <div key={batch.number}>
                                  {/* A batch known only by its expiry shows its units and that day. */}
                                  {shownBatchNumber(batch.number, batch.expiry)
                                    ? tSafe("sales.batches.line", "Batch {number} · {qty}", { number: batch.number, qty: qty(batch.qty, line.decimals) })
                                    : qty(batch.qty, line.decimals)}
                                  {batch.manufactured ? ` · ${tSafe("sales.batches.manufactured", "made {day}", { day: batch.manufactured })}` : ""}
                                  {batch.expiry ? ` · ${tSafe("sales.batches.expires", "expires {day}", { day: batch.expiry })}` : ""}
                                </div>
                              ))}
                            </div>
                          ) : null}
                          {line.serials?.length ? (
                            <div className="mt-0.5 space-y-0.5 text-caption text-ink-3" data-testid="sale-line-serials">
                              {line.serials.map((unit) => (
                                <div key={unit.id}>
                                  {tSafe("electronics.serials.identifier", "Serial / IMEI")}{" "}
                                  <bdi className="font-mono">{[unit.serial, unit.serial2].filter(Boolean).join(" / ")}</bdi>
                                </div>
                              ))}
                            </div>
                          ) : null}
                        </TableCell>
                        <TableCell className="text-end tabular-nums" data-line="fact">
                          {qty(line.qty, line.decimals)}
                          {line.decimals > 0 ? ` ${line.unit}` : ""}
                        </TableCell>
                        <TableCell className="text-end tabular-nums" data-line="fact" data-label="×">{fp(line.unitPrice)}</TableCell>
                        <TableCell className="text-end tabular-nums" data-line={line.tax ? "endfact" : undefined} data-label={ts("columns.tax")}>{line.tax ? fp(line.tax.tax) : "—"}</TableCell>
                        <TableCell className={combo ? "text-end tabular-nums" : "text-end font-semibold tabular-nums"} data-line="end">{fp(line.amount - line.saleDiscount)}</TableCell>
                      </TableRow>
                    )),
                  ];
                })}
              </TableBody>
            </TableFrame>
            <div className="ms-auto mt-4 max-w-xs space-y-1 text-small">
              <Row label={ts("totals.subtotal")} value={fp(sale.subtotal)} />
              {sale.discount > 0 ? <Row label={ts("totals.discount")} value={`-${fp(sale.discount)}`} /> : null}
              <Row label={sale.taxExemption ? ts("totals.taxExempt", { reason: sale.taxExemption.reason }) : sale.pricesIncludeTax ? ts("totals.taxIncluded") : ts("totals.tax")} value={fp(sale.tax)} />
              {sale.rounding?.adjustment ? <Row label={ts("totals.rounding")} value={fp(sale.rounding.adjustment)} /> : null}
              <Row label={ts("totals.total")} value={fp(sale.total)} strong />
              {sale.returnedTotal > 0 ? <Row label={ts("totals.returned")} value={`-${fp(sale.returnedTotal)}`} /> : null}
              {sale.due > 0 ? <Row label={sale.dueKind === "credit" ? ts("totals.onAccount") : ts("totals.balanceDue")} value={fp(sale.due)} strong /> : null}
            </div>
          </CardContent>
        </Card>

      </RecordLayout>
    </div>
  );
}

/** HC lane B (D-811, L-06): the till's discount reasons (pos/discount-dialog.tsx `REASONS`), kept by their codes on the sale. */
const DISCOUNT_REASON_CODES = ["loyalty", "damage", "staff", "price_match", "promo", "other"] as const;

function Row({ label, value, strong }: { label: string; value: string; strong?: boolean }) {
  return (
    <div className={strong ? "flex justify-between border-t border-border pt-1 font-semibold" : "flex justify-between text-ink-3"}>
      <span>{label}</span>
      <span className="tabular-nums">{value}</span>
    </div>
  );
}

/** G2: the receipts that paid this credit sale (`extras.receipts`, lib/receivables/sale-hooks.ts). */
function receiptsOf(sale: SaleDetailView): Array<{ id: string; number: string; amount: number; status: "posted" | "reversed" }> {
  const value = (sale.extras as Record<string, unknown> | undefined)?.receipts;
  return Array.isArray(value) ? (value as Array<{ id: string; number: string; amount: number; status: "posted" | "reversed" }>) : [];
}
