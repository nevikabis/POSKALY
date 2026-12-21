import "server-only";

import { ConflictError, NotFoundError, ValidationError } from "@/lib/api/errors";
import { canAccessLocation, type LocationScope } from "@/lib/access/scope";
import { isEmailDeliveryConfigured, queueEmailWithEvidence, readEmailDelivery, type EmailDeliveryOutcome } from "@/lib/email/email";
import { absoluteUrl } from "@/lib/email/email-layout";
import { escapeHtml } from "@/lib/email/escape-html";
import { formatCurrency } from "@/lib/intl/money";
import type { PrintIdentity } from "@/lib/invoice-templates/context-types";
import { quotationPrintKit } from "@/lib/invoice-templates/print-kit";
import { quotationPrintPayload } from "@/lib/invoice-templates/print-payload";
import { notificationTranslator, type NotificationTranslator } from "@/lib/notifications/notification-text";
import { normalizeEmail } from "@/lib/parties/contact";
import { withTransaction } from "@/lib/pg/transaction";
import { getSettingsLean } from "@/lib/settings/settings-store";
import type { ISettingsData } from "@/lib/settings/settings-types";
import { isOpenQuotation, isQuotationExpired, quotationLabel, QuotationRuleError } from "./quotations/quotation-rules";
import { appendQuotationEvent, loadQuotation, lockQuotation, quotationEvent, setQuotationStatus } from "./quotations/quotation-store";
import type { QuotationRecord } from "./quotations/quotation-types";

/**
 * A quotation by email (docs/QUOTATION_PLAN.md P18, §4.5), in the shape of
 * the sale's receipt email (lib/sales/receipt-email.ts):
 *
 * - `quotationEmail`: the subject and body — the business's logo and name,
 *   the branch's lines, the quotation's number, days and who prepared it, the
 *   lines, the totals, the note and the terms, and "reply to accept". Pure;
 *   its figures are the printed quotation's (`quotationPrintPayload`), so the
 *   email and the paper agree. Worded in the business's language: the
 *   customer is not an account with one of their own.
 * - `emailQuotation`: sends it through the email outbox (`queueEmailWithEvidence`)
 *   and records it on the quotation: an `emailed` entry naming the address
 *   and the outbox email, and a draft moves to `sent` (the customer has it).
 * - `quotationEmailDeliveries`: what became of each email sent, read from
 *   the outbox, for the detail page's delivery status.
 *
 * Only an open quotation within its days is emailed: a draft, sent or
 * accepted one. An expired one is extended first, as it is before it is
 * sent again (quotation-rules.ts).
 */

export interface QuotationEmailParts {
  quotation: QuotationRecord;
  /** The quotation's branch's identity (Settings → Receipt), its logo as an absolute URL. */
  identity: PrintIdentity;
  t: NotificationTranslator;
  /** Today's business day, YYYY-MM-DD. */
  today: string;
  salespersonName?: string | null;
  /** Sent as a pro-forma invoice: its title and a line say so. */
  proForma?: boolean;
}

/** A business day as the reader's language writes it ("15 November 2026"), never moved by a time zone. */
function dayText(day: string, t: NotificationTranslator): string {
  const [y, m, d] = day.split("-").map(Number);
  return new Intl.DateTimeFormat(t.locale, { dateStyle: "long", timeZone: "UTC" }).format(new Date(Date.UTC(y!, m! - 1, d!, 12)));
}

export function quotationEmail(parts: QuotationEmailParts): { subject: string; html: string } {
  const { quotation, identity, t } = parts;
  const source = quotationPrintPayload(quotation, { today: parts.today, salespersonName: parts.salespersonName, proForma: parts.proForma });
  const money = (value: number) => formatCurrency(value, quotation.currency, t.locale);
  const label = quotationLabel(quotation, t("quotations.print.rev", "Rev"));
  const business = identity.businessName?.trim() || "";
  const dir = t.direction;
  const end = dir === "rtl" ? "left" : "right";
  const validUntil = dayText(quotation.validUntil, t);

  const title = parts.proForma
    ? t("quotations.print.mail.titleProForma", "Pro-forma invoice {number}", { number: label })
    : t("quotations.print.mail.title", "Quotation {number}", { number: label });
  const subject = parts.proForma
    ? t("quotations.print.mail.subjectProForma", "Pro-forma invoice {number} from {business}", { number: label, business })
    : t("quotations.print.mail.subject", "Quotation {number} from {business}", { number: label, business });

  const facts: Array<[string, string]> = [
    [t("quotations.print.mail.number", "Quotation no."), label],
    [t("quotations.print.mail.issuedOn", "Date"), dayText(quotation.issuedOn, t)],
    [t("quotations.print.mail.validUntil", "Valid until"), validUntil],
    ...(parts.salespersonName?.trim() ? [[t("quotations.print.mail.preparedBy", "Prepared by"), parts.salespersonName.trim()] as [string, string]] : []),
  ];
  const lineRows = source.lines
    .map((line) => {
      const detail = `${line.quantity}${line.unit ? ` ${line.unit}` : ""} × ${money(line.price)}${line.discount ? ` (−${money(line.discount)})` : ""}`;
      return `<tr><td style="padding:6px 0;border-bottom:1px solid #eee">${escapeHtml(line.name)}<br/><span style="color:#666;font-size:12px">${escapeHtml(detail)}</span></td><td style="padding:6px 0;border-bottom:1px solid #eee;text-align:${end};white-space:nowrap">${escapeHtml(money(line.amount))}</td></tr>`;
    })
    .join("");
  const totals: Array<{ label: string; value: string; strong?: boolean }> = [{ label: t("quotations.print.mail.subtotal", "Subtotal"), value: money(source.subtotal) }];
  if (source.discount > 0) totals.push({ label: t("quotations.print.mail.discount", "Discount"), value: `-${money(source.discount)}` });
  if (source.taxMode === "exempt") {
    if (source.tax > 0) totals.push({ label: t("quotations.print.mail.taxExempt", "Tax exempt"), value: `-${money(source.tax)}` });
  } else if (source.tax > 0) {
    totals.push({
      label: source.taxMode === "included" ? t("quotations.print.mail.taxIncluded", "Tax included") : t("quotations.print.mail.tax", "Tax"),
      value: money(source.tax),
    });
  }
  if (source.rounding) totals.push({ label: t("quotations.print.mail.rounding", "Rounding"), value: money(source.rounding) });
  totals.push({ label: t("quotations.print.mail.total", "Total"), value: money(source.total), strong: true });

  const row = (cells: [string, string], strong = false) =>
    `<tr><td style="padding:4px 0;${strong ? "font-weight:700" : "color:#555"}">${escapeHtml(cells[0])}</td><td style="padding:4px 0;text-align:${end};${strong ? "font-weight:700" : ""}">${escapeHtml(cells[1])}</td></tr>`;
  const meta = [identity.address, identity.phone, identity.email].filter(Boolean).map((line) => `<div>${escapeHtml(String(line))}</div>`).join("");
  const block = (heading: string, body: string | null) =>
    body ? `<p style="font-size:13px;margin:16px 0 4px;font-weight:700">${escapeHtml(heading)}</p><p style="font-size:13px;color:#444;margin:0;white-space:pre-wrap">${escapeHtml(body)}</p>` : "";
  const greeting = quotation.customerName.trim()
    ? t("quotations.print.mail.greeting", "Dear {name},", { name: quotation.customerName.trim() })
    : t("quotations.print.mail.greetingNoName", "Hello,");

  const html = `<!doctype html><html lang="${t.locale}" dir="${dir}"><head><meta charset="utf-8"><title>${escapeHtml(title)}</title></head><body style="margin:0;background:#f4f4f5;font-family:Helvetica,Arial,sans-serif;color:#111">
<div style="max-width:560px;margin:24px auto;background:#fff;border-radius:12px;padding:24px" dir="${dir}">
  ${identity.logoUrl ? `<img src="${escapeHtml(identity.logoUrl)}" alt="" style="max-height:48px;margin-bottom:12px"/>` : ""}
  <div style="font-size:18px;font-weight:700">${escapeHtml(business)}</div>
  <div style="color:#666;font-size:13px;margin-top:4px">${meta}${identity.branchName ? `<div>${escapeHtml(identity.branchName)}</div>` : ""}</div>
  <h1 style="margin:20px 0 12px;font-size:20px">${escapeHtml(title)}</h1>
  <p style="font-size:14px;margin:0 0 8px">${escapeHtml(greeting)}</p>
  <p style="font-size:14px;margin:0 0 12px">${escapeHtml(t("quotations.print.mail.intro", "Thank you for your enquiry. Here is our quotation, valid until {date}.", { date: validUntil }))}</p>
  ${parts.proForma ? `<p style="font-size:13px;margin:0 0 12px;font-style:italic">${escapeHtml(t("quotations.print.mail.proFormaNote", "This is a pro-forma invoice, not a tax invoice. No payment has been taken."))}</p>` : ""}
  <table style="width:100%;font-size:14px;border-collapse:collapse">${facts.map((fact) => row(fact)).join("")}</table>
  <table style="width:100%;margin-top:12px;font-size:14px;border-collapse:collapse">${lineRows}</table>
  <table style="width:100%;margin-top:12px;font-size:14px;border-collapse:collapse">${totals.map((total) => row([total.label, total.value], total.strong)).join("")}</table>
  ${block(t("quotations.print.mail.note", "Note"), quotation.note?.trim() || null)}
  ${block(t("quotations.print.mail.terms", "Terms and conditions"), quotation.terms?.trim() || null)}
  <p style="font-size:14px;margin-top:20px">${escapeHtml(t("quotations.print.mail.reply", "To accept this quotation or ask about it, reply to this email."))}</p>
  ${identity.footer ? `<p style="font-size:13px;color:#555;white-space:pre-wrap;margin-top:16px">${escapeHtml(identity.footer)}</p>` : ""}
</div></body></html>`;
  return { subject, html };
}

/** Refuses a quotation that is no longer an offer, or past its last day (extend it first). */
export function assertQuotationEmailable(quotation: Pick<QuotationRecord, "status" | "validUntil">, today: string): void {
  if (!isOpenQuotation(quotation.status)) throw new QuotationRuleError(`A ${quotation.status} quotation is not emailed`);
  if (isQuotationExpired(quotation, today)) throw new QuotationRuleError("This quotation has expired: extend it first", "QUOTATION_EXPIRED");
}

export interface EmailQuotationInput {
  quotationId: string;
  /** Another address; absent or empty: the quotation's own. */
  to?: string | null;
  proForma?: boolean;
  actor: { userId: string; name?: string | null };
  /** The branches the caller works at: a quotation outside them is a 404. */
  scope: LocationScope;
  /** One email per key (a retry sends nothing twice). */
  idempotencyKey: string;
  settings?: ISettingsData;
  now?: Date;
}

export interface EmailQuotationResult {
  quotation: QuotationRecord;
  to: string;
  /** What became of the email: sent, still being tried, or failed. */
  delivery: EmailDeliveryOutcome;
  /** A draft that this email moved to `sent`. */
  movedToSent: boolean;
}

export async function emailQuotation(input: EmailQuotationInput): Promise<EmailQuotationResult> {
  const quotation = await loadQuotation(input.quotationId);
  if (!quotation || !canAccessLocation(input.scope, quotation.locationId)) throw new NotFoundError("Quotation");
  const settings = input.settings ?? (await getSettingsLean());
  if (!isEmailDeliveryConfigured(settings)) throw new ConflictError("Email is not set up. Set it up in Settings → Email first.");
  const now = input.now ?? new Date();
  const kit = await quotationPrintKit(quotation, { now });
  try {
    assertQuotationEmailable(quotation, kit.today);
  } catch (error) {
    if (error instanceof QuotationRuleError) throw new ConflictError(error.message);
    throw error;
  }

  const typed = String(input.to ?? "").trim();
  const to = typed ? normalizeEmail(typed) : normalizeEmail(quotation.customerEmail);
  if (typed && !to) throw new ValidationError({ to: ["Enter an email address"] });
  if (!to) throw new ValidationError({ to: ["This quotation has no email address. Enter one."] });

  const t = notificationTranslator(settings.general?.defaultLanguage);
  const identity = { ...kit.identity, logoUrl: absoluteUrl(kit.identity.logoUrl) };
  const email = quotationEmail({ quotation, identity, t, today: kit.today, salespersonName: kit.salespersonName, proForma: input.proForma });
  const replyTo = normalizeEmail(identity.email) ?? normalizeEmail(settings.general?.storeEmail) ?? undefined;
  const delivery = await queueEmailWithEvidence({
    to,
    subject: email.subject,
    html: email.html,
    settings,
    category: "quotation",
    dedupeKey: `quotation:${quotation._id}:email:${input.actor.userId}:${input.idempotencyKey}`.slice(0, 250),
    ...(replyTo ? { replyTo } : {}),
  });
  if (!delivery.jobId) throw new ConflictError(delivery.error || "The email could not be sent");

  const actor = { userId: input.actor.userId, name: input.actor.name ?? null };
  const movedToSent = await withTransaction("quotation.email", async (tx) => {
    const current = await lockQuotation(tx, quotation._id);
    if (!current) throw new NotFoundError("Quotation");
    // A retry under the same key finds its email already on the quotation: nothing new is recorded.
    if (current.events.some((event) => event.type === "emailed" && event.emailId === delivery.jobId)) return false;
    let moved = false;
    if (current.status === "draft" && delivery.status !== "failed") {
      moved = await setQuotationStatus(tx, current._id, "sent", {
        at: now,
        from: ["draft"],
        event: quotationEvent("sent", now, actor, { revision: current.revision }),
      });
    }
    await appendQuotationEvent(tx, current._id, quotationEvent("emailed", now, actor, { revision: current.revision, to, emailId: delivery.jobId! }));
    return moved;
  });
  return { quotation: (await loadQuotation(quotation._id))!, to, delivery, movedToSent };
}

/** One email sent about a quotation, and what became of it. */
export interface QuotationEmailDelivery {
  emailId: string;
  to: string;
  /** When it was asked for (ISO). */
  at: string;
  by: string | null;
  revision: number | null;
  /** `unknown`: the outbox no longer holds it (its log is kept 90 days). */
  status: EmailDeliveryOutcome["status"] | "unknown";
  sentAt: string | null;
  error: string | null;
}

/** The most recent emails a detail page lists. */
export const QUOTATION_DELIVERY_LIMIT = 20;

/** The quotation's emails, newest first, each with the outbox's word on it now. */
export async function quotationEmailDeliveries(quotation: Pick<QuotationRecord, "events">): Promise<QuotationEmailDelivery[]> {
  const emailed = quotation.events
    .filter((event) => event.type === "emailed" && event.emailId)
    .slice(-QUOTATION_DELIVERY_LIMIT)
    .reverse();
  return Promise.all(
    emailed.map(async (event) => {
      const outcome = await readEmailDelivery(event.emailId!);
      return {
        emailId: event.emailId!,
        to: event.to ?? "",
        at: event.at,
        by: event.actor?.name ?? null,
        revision: event.revision ?? null,
        status: outcome?.status ?? "unknown",
        sentAt: outcome?.sentAt ? outcome.sentAt.toISOString() : null,
        error: outcome?.status === "failed" || outcome?.status === "retrying" ? (outcome.error ?? null) : null,
      };
    }),
  );
}
