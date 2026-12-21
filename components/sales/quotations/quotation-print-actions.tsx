"use client";

/**
 * A quotation's paper and email (docs/QUOTATION_PLAN.md §4.5, P18): **Print**,
 * **Pro-forma** (the same paper as a pro-forma invoice: its title and the
 * line under it say so) and **Email**. W2-A places it on the detail page;
 * the page reads the kit on the server (`quotationPrintKit`, in the viewer's
 * scope) and hands it here with the quotation, so a click only draws.
 *
 * Printing builds the context from the quotation it holds
 * (`quotationPrintPayload` + `buildPrintContext`): an expired, declined or
 * cancelled one prints with its corner mark, its number is the QR code. It
 * prints with the Quotation default, or the standard quotation preset when
 * there is none (a quotation has no other print). When the browser cannot
 * print, a toast says so. Printing writes nothing.
 *
 * Email (`quotations.create`) asks for the address (the quotation's own to
 * start with), sends through POST …/email under one Idempotency-Key per
 * attempt, and lists what became of the emails sent so far.
 */
import { useCallback, useEffect, useState } from "react";
import { useFormatter, useTranslations } from "next-intl";
import { FileText } from "@/components/icons/i/file-text";
import { Loader2 } from "@/components/icons/i/loader-2";
import { Mail } from "@/components/icons/i/mail";
import { Printer } from "@/components/icons/i/printer";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { toast } from "@/components/ui/toast-notification";
import { measureTemplate } from "@/components/invoice-templates/print/measure-template";
import { apiClient, describeApiError, refusalMessage } from "@/lib/api/client";
import { buildPrintContext } from "@/lib/invoice-templates/context";
import { printTemplate } from "@/lib/invoice-templates/print";
import type { QuotationPrintKit } from "@/lib/invoice-templates/print-kit";
import { quotationPrintCustomer, quotationPrintPayload } from "@/lib/invoice-templates/print-payload";
import type { EmailQuotationResult, QuotationEmailDelivery } from "@/lib/sales/quotation-email";
import { isOpenQuotation, isQuotationExpired, quotationLabel } from "@/lib/sales/quotations/quotation-rules";
import type { QuotationRecord } from "@/lib/sales/quotations/quotation-types";
import { cn } from "@/lib/utils";

export interface QuotationPrintActionsProps {
  quotation: QuotationRecord;
  kit: QuotationPrintKit;
  /** `quotations.create`: the email button. */
  canEmail: boolean;
  /** Settings → Email is set up: without it nothing can be sent. */
  emailConfigured: boolean;
  /** After an email: the quotation as it is now (a draft is sent). */
  onEmailed?: (quotation: QuotationRecord) => void;
  className?: string;
}

const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

const STATUS_STYLES: Record<QuotationEmailDelivery["status"], string> = {
  sent: "border-status-success-line bg-status-success-soft text-status-success-ink",
  queued: "border-status-info-line bg-status-info-soft text-status-info-ink",
  sending: "border-status-info-line bg-status-info-soft text-status-info-ink",
  retrying: "border-status-warning-line bg-status-warning-soft text-status-warning-ink",
  failed: "border-status-danger-line bg-status-danger-soft text-status-danger-ink",
  cancelled: "border-border bg-subtle text-ink-2",
  unconfigured: "border-border bg-subtle text-ink-2",
  unknown: "border-border bg-subtle text-ink-2",
};

export function QuotationPrintActions({ quotation, kit, canEmail, emailConfigured, onEmailed, className }: QuotationPrintActionsProps) {
  const t = useTranslations("quotations.print");
  const format = useFormatter();
  const [printing, setPrinting] = useState<"quotation" | "proForma" | null>(null);
  const [open, setOpen] = useState(false);
  const [address, setAddress] = useState("");
  const [proForma, setProForma] = useState(false);
  const [key, setKey] = useState("");
  const [sending, setSending] = useState(false);
  const [deliveries, setDeliveries] = useState<QuotationEmailDelivery[] | null>(null);

  const label = quotationLabel(quotation, t("rev"));
  const emailable = isOpenQuotation(quotation.status) && !isQuotationExpired(quotation, kit.today);

  const print = async (asProForma: boolean) => {
    setPrinting(asProForma ? "proForma" : "quotation");
    try {
      const context = buildPrintContext({
        category: "quotation",
        source: quotationPrintPayload(quotation, {
          proForma: asProForma,
          today: kit.today,
          salespersonName: kit.salespersonName,
          branchName: kit.identity.branchName,
        }),
        identity: kit.identity,
        words: kit.words,
        currency: quotation.currency,
        timeZone: kit.timeZone ?? null,
        customer: quotationPrintCustomer(quotation),
      });
      const measure = await measureTemplate(kit.template, context).catch(() => null);
      const result = await printTemplate({ design: kit.template, context, measure, title: label });
      if (!result.ok) {
        console.warn(`[quotations] ${quotation.number} did not print: ${result.reason}`, result.error ?? "");
        toast.error(t("printFailed"));
      }
    } catch (error) {
      console.warn(`[quotations] ${quotation.number} did not print`, error);
      toast.error(t("printFailed"));
    } finally {
      setPrinting(null);
    }
  };

  const loadDeliveries = useCallback(async () => {
    try {
      const answer = await apiClient.get<{ deliveries: QuotationEmailDelivery[] }>(`/api/sales/quotations/${quotation._id}/email`);
      setDeliveries(answer.deliveries);
    } catch {
      setDeliveries([]);
    }
  }, [quotation._id]);

  useEffect(() => {
    if (open) void loadDeliveries();
  }, [open, loadDeliveries]);

  const openEmail = () => {
    setAddress(quotation.customerEmail ?? "");
    setProForma(false);
    setDeliveries(null);
    // One key per attempt: a double click or a retry sends one email.
    setKey(`quotation-email-${crypto.randomUUID()}`);
    setOpen(true);
  };

  const typed = address.trim();
  const valid = EMAIL.test(typed);

  const send = async () => {
    if (!valid) return;
    setSending(true);
    try {
      const answer = await apiClient.post<EmailQuotationResult>(
        `/api/sales/quotations/${quotation._id}/email`,
        { to: typed, ...(proForma ? { proForma: true } : {}) },
        { headers: { "Idempotency-Key": key } },
      );
      const status = answer.delivery.status;
      if (status === "sent") toast.success(t("email.sent", { email: answer.to }));
      else if (status === "failed") toast.error(t("email.failedSend", { email: answer.to, error: answer.delivery.error || "—" }));
      else toast.success(t("email.queued", { email: answer.to }));
      setOpen(false);
      onEmailed?.(answer.quotation);
    } catch (error) {
      toast.error(refusalMessage(error) ?? describeApiError(error, t("email.failed")));
    } finally {
      setSending(false);
    }
  };

  const statusLabel = (status: QuotationEmailDelivery["status"]) => {
    switch (status) {
      case "sent":
        return t("email.status.sent");
      case "failed":
        return t("email.status.failed");
      case "retrying":
        return t("email.status.retrying");
      case "cancelled":
      case "unconfigured":
        return t("email.status.cancelled");
      case "unknown":
        return t("email.status.unknown");
      default:
        return t("email.status.sending");
    }
  };
  const when = (iso: string) => format.dateTime(new Date(iso), { dateStyle: "medium", timeStyle: "short" });

  return (
    <div className={cn("flex flex-wrap items-center gap-2", className)} data-testid="quotation-print-actions">
      <Button variant="secondary" onClick={() => void print(false)} disabled={printing !== null} data-action="print-quotation">
        {printing === "quotation" ? <Loader2 className="me-1.5 h-4 w-4 animate-spin" aria-hidden /> : <Printer className="me-1.5 h-4 w-4" aria-hidden />}
        {t("print")}
      </Button>
      <Button variant="secondary" onClick={() => void print(true)} disabled={printing !== null} data-action="print-pro-forma" title={t("proFormaHint")}>
        {printing === "proForma" ? <Loader2 className="me-1.5 h-4 w-4 animate-spin" aria-hidden /> : <FileText className="me-1.5 h-4 w-4" aria-hidden />}
        {t("proForma")}
      </Button>
      {canEmail ? (
        <Button
          variant="secondary"
          onClick={openEmail}
          disabled={!emailConfigured || !emailable}
          title={!emailConfigured ? t("email.notConfigured") : !emailable ? t("email.notOpen") : undefined}
          data-action="email-quotation"
        >
          <Mail className="me-1.5 h-4 w-4" aria-hidden />
          {t("email.action")}
        </Button>
      ) : null}

      <Dialog open={open} onOpenChange={(next) => (next ? null : setOpen(false))}>
        <DialogContent className="grid-cols-1">
          <DialogHeader>
            <DialogTitle>{t("email.title", { number: label })}</DialogTitle>
            <DialogDescription>{quotation.status === "draft" ? t("email.hintDraft") : t("email.hint")}</DialogDescription>
          </DialogHeader>
          <div className="grid gap-4 py-2">
            <div className="grid gap-1.5">
              <Label htmlFor="quotation-email-to">{t("email.to")}</Label>
              <Input
                id="quotation-email-to"
                type="email"
                autoComplete="email"
                value={address}
                onChange={(event) => setAddress(event.target.value)}
                aria-invalid={typed !== "" && !valid}
              />
              {typed !== "" && !valid ? <p className="text-caption text-status-danger-ink">{t("email.invalid")}</p> : null}
            </div>
            <label className="flex items-start gap-2 text-small">
              <Checkbox checked={proForma} onCheckedChange={(checked) => setProForma(checked === true)} />
              <span>
                {t("email.asProForma")}
                <span className="block text-caption text-ink-3">{t("proFormaHint")}</span>
              </span>
            </label>
            <div className="grid gap-1.5">
              <p className="text-small font-medium">{t("email.history")}</p>
              {deliveries === null ? (
                <p className="text-caption text-ink-3">{t("email.loading")}</p>
              ) : deliveries.length === 0 ? (
                <p className="text-caption text-ink-3">{t("email.none")}</p>
              ) : (
                <ul className="grid gap-1.5" data-testid="quotation-email-deliveries">
                  {deliveries.map((row) => (
                    <li key={row.emailId} className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-0.5 text-caption">
                      <Badge variant="outline" className={cn("px-1.5 py-0 text-micro", STATUS_STYLES[row.status])}>
                        {statusLabel(row.status)}
                      </Badge>
                      <span className="break-all">{row.to}</span>
                      <span className="text-ink-3">{when(row.sentAt ?? row.at)}</span>
                      {row.error ? <span className="basis-full text-ink-3">{row.error}</span> : null}
                    </li>
                  ))}
                </ul>
              )}
            </div>
          </div>
          <DialogFooter>
            <Button variant="secondary" onClick={() => setOpen(false)} disabled={sending}>
              {t("email.cancel")}
            </Button>
            <Button onClick={() => void send()} disabled={!valid || sending} data-action="send-quotation-email">
              {sending ? <Loader2 className="me-1.5 h-4 w-4 animate-spin" aria-hidden /> : <Mail className="me-1.5 h-4 w-4" aria-hidden />}
              {t("email.send")}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
}
