"use client";

import { useState } from "react";
import { useFormatter, useTranslations } from "next-intl";
import { Ban } from "@/components/icons/i/ban";
import { CalendarPlus } from "@/components/icons/i/calendar-plus";
import { CheckCircle2 } from "@/components/icons/i/check-circle-2";
import { Loader2 } from "@/components/icons/i/loader-2";
import { MonitorSmartphone } from "@/components/icons/i/monitor-smartphone";
import { MoreHorizontal } from "@/components/icons/i/more-horizontal";
import { Pencil } from "@/components/icons/i/pencil";
import { Receipt } from "@/components/icons/i/receipt";
import { Send } from "@/components/icons/i/send";
import { XCircle } from "@/components/icons/i/x-circle";
import Link from "@/components/language/link";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { DateCell } from "@/components/ui/data-table";
import { DateField } from "@/components/ui/date-field";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { Label } from "@/components/ui/label";
import { TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { Textarea } from "@/components/ui/textarea";
import { toast } from "@/components/ui/toast-notification";
import { RecordHeader } from "@/components/common/record-header";
import { TableFrame } from "@/components/common/table-frame";
import { dayToDate } from "@/components/accounting/owner-loans-shared";
import { useFormatQuantity } from "@/components/inventory/inventory-ui";
import { Fact, Notice, newIdempotencyKey } from "@/components/purchasing/purchasing-ui";
import { QuotationPrintActions } from "@/components/sales/quotations/quotation-print-actions";
import { QuotationStatusBadge } from "@/components/sales/quotations/quotation-ui";
import { useRouter } from "@/hooks/use-locale-navigation";
import { apiClient, describeApiError } from "@/lib/api/client";
import type { QuotationPrintKit } from "@/lib/invoice-templates/print-kit";
import { addDays } from "@/lib/dates/business-time";
import { quotationLabel } from "@/lib/sales/quotations/quotation-rules";
import type { QuotedVsSoldRow } from "@/lib/sales/quotations/quotation-screens";
import type { QuotationEventEntry, QuotationRecord } from "@/lib/sales/quotations/quotation-types";
import type { QuotationView } from "@/lib/sales/quotations/quotations";
import { useCurrencyFormatter } from "@/providers/currency-provider";
import { ConvertToOrderButton } from "@/components/sales-orders/convert-to-order-button";

type Busy = "send" | "accept" | "decline" | "extend" | "cancel" | null;

/**
 * One quotation (docs/QUOTATION_PLAN.md §4.7): its status, last day and
 * revision at the top with every action this viewer may take now (the
 * service's `can`, from quotation-rules.ts), W1-B's Print / Pro-forma / Email,
 * then its lines, its totals, its notes, "quoted vs sold" once it became a
 * sale, and its history. Convert opens the back-office sale form filled from it
 * and Open in POS the till (W2-B builds both ends); here they are links.
 */
export function QuotationDetail({
  quotation,
  record,
  kit,
  emailConfigured,
  sold,
  can,
  cateringEvent = null,
}: {
  quotation: QuotationView;
  /** The same quotation as W1-B's print buttons take it. */
  record: QuotationRecord;
  kit: QuotationPrintKit;
  emailConfigured: boolean;
  sold: QuotedVsSoldRow[] | null;
  /** `salesOrder` (BT port wave 2): Sales orders on and `sales_orders.manage` held. */
  can: { email: boolean; openInPos: boolean; salesOrder?: boolean };
  /**
   * Posmic D-856: the catering event it was made for: changed from the event (Requote) and billed by its close, so no edit,
   * sale or order here (the API refuses the last two, 409), and a way back to the event.
   */
  cateringEvent?: { id: string; number: string; status: string } | null;
}) {
  const t = useTranslations("quotations.screens.detail");
  const ts = useTranslations("quotations.screens");
  const tc = useTranslations("common");
  const router = useRouter();
  const fp = useCurrencyFormatter(quotation.currency);
  const formatQuantity = useFormatQuantity();
  const format = useFormatter();
  const [busy, setBusy] = useState<Busy>(null);
  const [dialog, setDialog] = useState<"decline" | "extend" | "cancel" | null>(null);
  const [reason, setReason] = useState("");
  const [extendTo, setExtendTo] = useState("");
  const own = quotation.can;
  const allowed = cateringEvent ? { ...own, edit: false, convert: false } : own;
  const tc1 = useTranslations("catering.c1.quotationPage");
  const label = quotationLabel(quotation, ts("revWord"));

  const run = async (action: Exclude<Busy, null>, body: Record<string, unknown>, success: string) => {
    setBusy(action);
    try {
      await apiClient.post(`/api/sales/quotations/${quotation._id}/${action}`, body, { headers: { "Idempotency-Key": newIdempotencyKey(`quotation-${action}`) } });
      toast.success(success);
      setDialog(null);
      router.refresh();
    } catch (error) {
      toast.error(describeApiError(error, t("failed")));
    } finally {
      setBusy(null);
    }
  };

  const openDialog = (which: "decline" | "extend" | "cancel") => {
    setReason("");
    // An extension starts from the later of today and the current last day.
    setExtendTo(addDays(quotation.validUntil < quotation.today ? quotation.today : quotation.validUntil, 7));
    setDialog(which);
  };

  const spinner = (action: Busy) => (busy === action ? <Loader2 className="me-1.5 h-4 w-4 animate-spin" /> : null);
  const day = (value: string) => <DateCell date={value} format="medium" timeZone="UTC" />;
  const more = allowed.decline || allowed.cancel || (allowed.extend && !quotation.expired);

  return (
    <div className="space-y-4" data-testid="quotation-detail">
      <RecordHeader
        title={label}
        status={<QuotationStatusBadge status={quotation.listStatus} />}
        meta={`${quotation.customerName} · ${quotation.location.name}`}
        actions={
          <>
            <Button variant="secondary" asChild>
              <Link href="/sales/quotations">{t("back")}</Link>
            </Button>
            <QuotationPrintActions quotation={record} kit={kit} canEmail={can.email} emailConfigured={emailConfigured} onEmailed={() => router.refresh()} />
            {allowed.edit ? (
              <Button variant="secondary" asChild>
                <Link href={`/sales/quotations/${quotation._id}/edit`} data-action="edit">
                  <Pencil className="me-1.5 h-4 w-4" />
                  {t("edit")}
                </Link>
              </Button>
            ) : null}
            {/* BT port wave 2: an open quotation with a customer becomes a draft sales order (one per quotation). */}
            {can.salesOrder && !cateringEvent && quotation.customerId && allowed.convert ? <ConvertToOrderButton quotationId={quotation._id} variant="secondary" /> : null}
            {allowed.extend && quotation.expired ? (
              <Button variant="secondary" disabled={busy !== null} onClick={() => openDialog("extend")} data-action="extend">
                <CalendarPlus className="me-1.5 h-4 w-4" />
                {t("extend")}
              </Button>
            ) : null}
            {allowed.send ? (
              <Button variant={allowed.convert ? "outline" : "default"} disabled={busy !== null} onClick={() => void run("send", {}, t("sent"))} data-action="send">
                {spinner("send") ?? <Send className="me-1.5 h-4 w-4" />}
                {t("send")}
              </Button>
            ) : null}
            {allowed.accept ? (
              <Button variant="secondary" disabled={busy !== null} onClick={() => void run("accept", {}, t("accepted"))} data-action="accept">
                {spinner("accept") ?? <CheckCircle2 className="me-1.5 h-4 w-4" />}
                {t("accept")}
              </Button>
            ) : null}
            {can.openInPos ? (
              <Button variant="secondary" asChild>
                <Link href={`/pos?open=quotation&id=${quotation._id}`} data-action="open-in-pos">
                  <MonitorSmartphone className="me-1.5 h-4 w-4" />
                  {t("openInPos")}
                </Link>
              </Button>
            ) : null}
            {allowed.convert ? (
              <Button asChild>
                <Link href={`/sales/new?quotation=${quotation._id}`} data-action="convert">
                  <Receipt className="me-1.5 h-4 w-4" />
                  {t("convert")}
                </Link>
              </Button>
            ) : null}
            {more ? (
              <DropdownMenu>
                <DropdownMenuTrigger asChild>
                  <Button variant="secondary" size="icon" aria-label={t("more")} data-action="more">
                    <MoreHorizontal className="h-4 w-4" />
                  </Button>
                </DropdownMenuTrigger>
                <DropdownMenuContent align="end">
                  {allowed.extend && !quotation.expired ? (
                    <DropdownMenuItem onSelect={() => openDialog("extend")} data-action="extend">
                      <CalendarPlus className="me-1.5 h-4 w-4" />
                      {t("extend")}
                    </DropdownMenuItem>
                  ) : null}
                  {allowed.decline ? (
                    <DropdownMenuItem onSelect={() => openDialog("decline")} data-action="decline">
                      <XCircle className="me-1.5 h-4 w-4" />
                      {t("decline")}
                    </DropdownMenuItem>
                  ) : null}
                  {allowed.cancel ? (
                    <DropdownMenuItem onSelect={() => openDialog("cancel")} className="text-status-danger-ink" data-action="cancel">
                      <Ban className="me-1.5 h-4 w-4" />
                      {t("cancel")}
                    </DropdownMenuItem>
                  ) : null}
                </DropdownMenuContent>
              </DropdownMenu>
            ) : null}
          </>
        }
      />

      {cateringEvent ? (
        <p className="flex flex-wrap items-center gap-x-3 gap-y-1 rounded-md border px-3 py-2 text-small" data-quotation-catering-event={cateringEvent.id}>
          <span>{tc1("belongsTo", { number: cateringEvent.number })} {tc1("howToChange")}</span>
          <Link className="font-medium text-action-ink hover:underline" href={`/catering/events/${cateringEvent.id}`}>{tc1("openEvent", { number: cateringEvent.number })}</Link>
        </p>
      ) : null}
      {quotation.expired ? <Notice testId="quotation-expired-notice">{allowed.convert ? t("expiredConvert") : t("expired")}</Notice> : null}

      <Card>
        <CardHeader>
          <CardTitle>{t("details")}</CardTitle>
        </CardHeader>
        <CardContent className="grid gap-3 text-small sm:grid-cols-2 lg:grid-cols-4">
          <Fact
            label={t("customer")}
            value={
              quotation.customerId ? (
                <Link className="underline-offset-4 hover:underline" href={`/customers/${quotation.customerId}`}>
                  {quotation.customerName}
                </Link>
              ) : (
                <span>
                  {quotation.customerName} <span className="text-caption text-ink-3">({t("walkIn")})</span>
                </span>
              )
            }
          />
          <Fact label={t("contact")} value={[quotation.customerPhone, quotation.customerEmail].filter(Boolean).join(" · ") || "—"} />
          <Fact label={t("branch")} value={quotation.location.name} />
          <Fact label={t("salesperson")} value={quotation.salesperson?.name || "—"} />
          <Fact label={t("issuedOn")} value={day(quotation.issuedOn)} />
          <Fact label={t("validUntil")} value={<span className={quotation.expired ? "text-status-warning-ink " : undefined}>{day(quotation.validUntil)}</span>} />
          <Fact label={t("revision")} value={String(quotation.revision)} />
          <Fact label={t("createdBy")} value={quotation.createdByName || "—"} />
          {quotation.convertedSale ? (
            <Fact
              label={t("sale")}
              value={
                <Link className="font-mono underline-offset-4 hover:underline" href={`/sales/${quotation.convertedSale.id}`} data-testid="quotation-sale-link">
                  {quotation.convertedSale.number}
                </Link>
              }
            />
          ) : null}
          {quotation.customerAddress ? <Fact label={t("address")} value={quotation.customerAddress} wide /> : null}
        </CardContent>
      </Card>

      <Card>
        <CardHeader>
          <CardTitle>{t("lines")}</CardTitle>
        </CardHeader>
        <CardContent className="overflow-x-auto">
          <TableFrame tableClassName="min-w-[680px]" data-testid="quotation-lines">
            <TableHeader>
              <TableRow>
                <TableHead>{t("product")}</TableHead>
                <TableHead className="text-end">{t("qty")}</TableHead>
                <TableHead className="text-end">{t("unitPrice")}</TableHead>
                <TableHead className="text-end">{t("lineDiscount")}</TableHead>
                <TableHead className="text-end">{t("tax")}</TableHead>
                <TableHead className="text-end">{t("amount")}</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {quotation.lines.map((line) => (
                <TableRow key={line._id}>
                  <TableCell>
                    <div className="font-medium">{line.name}</div>
                    {line.sku ? <div className="font-mono text-caption text-ink-3">{line.sku}</div> : null}
                    {line.combo ? <div className="text-caption text-ink-3">{t("comboParts", { count: line.combo.parts.length })}</div> : null}
                    {line.onHand !== null ? (
                      <div className={line.onHand < line.qty ? "text-caption text-status-warning-ink " : "text-caption text-ink-3"}>
                        {t("onHand", { qty: formatQuantity(line.onHand), unit: line.unitSymbol })}
                      </div>
                    ) : null}
                    {line.note ? <div className="text-caption italic text-ink-3">{line.note}</div> : null}
                  </TableCell>
                  <TableCell className="text-end tabular-nums">
                    {formatQuantity(line.qty)} {line.unitSymbol}
                  </TableCell>
                  <TableCell className="text-end tabular-nums">{fp(line.unitPrice)}</TableCell>
                  <TableCell className="text-end tabular-nums">{line.lineDiscount ? `−${fp(line.lineDiscount.amount)}` : "—"}</TableCell>
                  <TableCell className="text-end text-ink-3">{line.taxGroup ? `${line.taxGroup.name} ${line.taxGroup.rate}%` : t("noTax")}</TableCell>
                  <TableCell className="text-end tabular-nums">{fp(line.amount)}</TableCell>
                </TableRow>
              ))}
            </TableBody>
          </TableFrame>
          <dl className="ms-auto mt-3 grid max-w-xs grid-cols-2 gap-x-6 gap-y-1 text-small" data-testid="quotation-totals">
            <dt className="text-ink-3">{t("subtotal")}</dt>
            <dd className="text-end tabular-nums">{fp(quotation.subtotal)}</dd>
            {quotation.discountTotal > 0 ? (
              <>
                <dt className="text-ink-3">{quotation.discount?.reason ? t("discountWithReason", { reason: quotation.discount.reason }) : t("discount")}</dt>
                <dd className="text-end tabular-nums">−{fp(quotation.discountTotal)}</dd>
              </>
            ) : null}
            <dt className="text-ink-3">{quotation.pricesIncludeTax ? t("taxIncluded") : t("tax")}</dt>
            <dd className="text-end tabular-nums">{fp(quotation.taxTotal)}</dd>
            <dt className="font-medium">{t("total")}</dt>
            <dd className="text-end font-medium tabular-nums">{fp(quotation.total)}</dd>
          </dl>
        </CardContent>
      </Card>

      {quotation.note || quotation.internalNote || quotation.terms ? (
        <Card>
          <CardHeader>
            <CardTitle>{t("notes")}</CardTitle>
          </CardHeader>
          <CardContent className="grid gap-3 text-small sm:grid-cols-2 lg:grid-cols-4">
            {quotation.note ? <Fact label={t("note")} value={<p className="whitespace-pre-line">{quotation.note}</p>} wide /> : null}
            {quotation.internalNote ? <Fact label={t("internalNote")} value={<p className="whitespace-pre-line">{quotation.internalNote}</p>} wide /> : null}
            {quotation.terms ? <Fact label={t("terms")} value={<p className="whitespace-pre-line">{quotation.terms}</p>} wide /> : null}
          </CardContent>
        </Card>
      ) : null}

      {sold && quotation.convertedSale ? (
        <Card>
          <CardHeader>
            <CardTitle>{t("quotedVsSold", { sale: quotation.convertedSale.number })}</CardTitle>
          </CardHeader>
          <CardContent className="overflow-x-auto">
            <TableFrame tableClassName="min-w-[480px]" data-testid="quotation-quoted-vs-sold">
              <TableHeader>
                <TableRow>
                  <TableHead>{t("product")}</TableHead>
                  <TableHead className="text-end">{t("quoted")}</TableHead>
                  <TableHead className="text-end">{t("sold")}</TableHead>
                  <TableHead>{tc("status")}</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {sold.map((row) => {
                  const state = row.quoted === null ? "added" : row.sold === 0 ? "left" : row.sold < row.quoted ? "less" : row.sold > row.quoted ? "more" : "all";
                  return (
                    <TableRow key={row.key} data-state={state}>
                      <TableCell className="font-medium">{row.name}</TableCell>
                      <TableCell className="text-end tabular-nums">{row.quoted === null ? "—" : `${formatQuantity(row.quoted)} ${row.unitSymbol}`.trim()}</TableCell>
                      <TableCell className="text-end tabular-nums">{`${formatQuantity(row.sold)} ${row.unitSymbol}`.trim()}</TableCell>
                      <TableCell className={state === "all" ? "text-small text-ink-2" : "text-small text-status-warning-ink "}>
                        {/* i18n-prefix: quotations.screens.detail.soldState. */}
                        {t(`soldState.${state}`)}
                      </TableCell>
                    </TableRow>
                  );
                })}
              </TableBody>
            </TableFrame>
          </CardContent>
        </Card>
      ) : null}

      <Card>
        <CardHeader>
          <CardTitle>{t("history")}</CardTitle>
        </CardHeader>
        <CardContent>
          <ol className="space-y-3 border-l ps-4" data-testid="quotation-history">
            {[...quotation.events].reverse().map((event) => (
              <li key={event._id} className="relative text-small" data-event={event.type}>
                <span className="absolute -left-[21px] top-1.5 h-2 w-2 rounded-full bg-primary" aria-hidden />
                <p className="font-medium">
                  <EventLabel event={event} />
                </p>
                <p className="text-caption text-ink-3">
                  <DateCell date={event.at} format="datetime" timeZone={kit.timeZone} />
                  {event.actor?.name ? ` · ${event.actor.name}` : ""}
                </p>
                {event.reason ? <p className="mt-1 text-caption italic text-ink-3">{event.reason}</p> : event.note ? <p className="mt-1 text-caption italic text-ink-3">{event.note}</p> : null}
              </li>
            ))}
          </ol>
        </CardContent>
      </Card>

      <Dialog open={dialog !== null} onOpenChange={(open) => (open ? null : setDialog(null))}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>{dialog === "decline" ? t("declineTitle") : dialog === "extend" ? t("extendTitle") : t("cancelTitle")}</DialogTitle>
            <DialogDescription>
              {dialog === "decline" ? t("declineDescription") : dialog === "extend" ? t("extendDescription", { day: format.dateTime(new Date(`${quotation.validUntil}T00:00:00Z`), { dateStyle: "medium", timeZone: "UTC" }) }) : t("cancelDescription")}
            </DialogDescription>
          </DialogHeader>
          {dialog === "extend" ? (
            <div className="space-y-1">
              <Label htmlFor="quotation-extend-to">{t("validUntil")}</Label>
              <DateField
                id="quotation-extend-to"
                value={extendTo}
                onChange={setExtendTo}
                disableBefore={dayToDate(addDays(quotation.validUntil < quotation.today ? quotation.today : quotation.validUntil, quotation.validUntil < quotation.today ? 0 : 1))}
              />
            </div>
          ) : (
            <div className="space-y-1">
              <Label htmlFor="quotation-reason">{dialog === "decline" ? t("declineReason") : t("cancelNote")}</Label>
              <Textarea id="quotation-reason" value={reason} onChange={(event) => setReason(event.target.value)} rows={3} maxLength={500} />
            </div>
          )}
          <DialogFooter>
            <Button variant="secondary" onClick={() => setDialog(null)} disabled={busy !== null}>
              {tc("cancel")}
            </Button>
            {dialog === "decline" ? (
              <Button disabled={busy !== null} onClick={() => void run("decline", { reason: reason.trim() || null }, t("declined"))} data-action="confirm-decline">
                {spinner("decline")}
                {t("decline")}
              </Button>
            ) : dialog === "extend" ? (
              <Button disabled={busy !== null || !extendTo} onClick={() => void run("extend", { validUntil: extendTo }, t("extended"))} data-action="confirm-extend">
                {spinner("extend")}
                {t("extend")}
              </Button>
            ) : (
              <Button variant="destructive" disabled={busy !== null} onClick={() => void run("cancel", { note: reason.trim() || null }, t("cancelled"))} data-action="confirm-cancel">
                {spinner("cancel")}
                {t("cancel")}
              </Button>
            )}
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
}

/** One history entry in words: what happened, and the revision, the days, the address or the sale it names. */
function EventLabel({ event }: { event: QuotationEventEntry }) {
  const t = useTranslations("quotations.screens.history");
  switch (event.type) {
    case "created":
      return <>{t("created")}</>;
    case "edited":
      return <>{t("edited", { revision: event.revision ?? 1 })}</>;
    case "sent":
      return <>{t("sent")}</>;
    case "emailed":
      return <>{t("emailed", { to: event.to ?? "" })}</>;
    case "extended":
      return (
        <>
          {t("extended")} <DateCell date={event.fromValidUntil ?? null} format="medium" timeZone="UTC" /> → <DateCell date={event.toValidUntil ?? null} format="medium" timeZone="UTC" />
        </>
      );
    case "accepted":
      return <>{t("accepted")}</>;
    case "declined":
      return <>{t("declined")}</>;
    case "converted":
      return (
        <>
          {t("converted")}{" "}
          {event.saleId ? (
            <Link href={`/sales/${event.saleId}`} className="font-mono underline-offset-4 hover:underline">
              {event.saleNumber || event.saleId}
            </Link>
          ) : null}
        </>
      );
    case "reopened":
      return <>{t("reopened", { sale: event.saleNumber ?? "" })}</>;
    case "cancelled":
      return <>{t("cancelled")}</>;
  }
}
