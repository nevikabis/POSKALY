import "server-only";

import { eq } from "drizzle-orm";
import { ValidationError } from "@/lib/api/errors";
import { storedId, withoutNulls } from "@/lib/catalog/db-helpers";
import { absoluteUrl } from "@/lib/email/email-layout";
import { isEmailDeliveryConfigured, sendEmailWithOutcome } from "@/lib/email/email";
import { printHtmlToPdf } from "@/lib/exports/chrome-pdf";
import { formatCurrency } from "@/lib/intl/money";
import { isValidLocale } from "@/config/i18n.config";
import { portalLinkValue } from "@/lib/customers/portal-link";
import { commonTemplateValues, loadAutomaticTemplate, renderTemplateWith } from "@/lib/marketing/templates";
import { notificationTranslator, type NotificationTranslator } from "@/lib/notifications/notification-text";
import { partyDefaultsFrom } from "@/lib/parties/party-settings";
import { db } from "@/lib/pg/client";
import { customers, locations } from "@/lib/pg/schema";
import { labelOf } from "@/lib/sales/tenders";
import { receiptEmailHtml, receiptSlipHtml, type ReceiptParts } from "@/lib/sales/receipt-email";
import type { SaleDetail } from "@/lib/sales/sale-read";
import { resolveReceiptTemplate } from "@/lib/settings/sections/receipt";
import { type ISettingsData } from "@/lib/settings/settings-types";
import { normalizePhoneNumber } from "@/lib/sms/phone";
import { sendSms } from "@/lib/sms/sms";
import { buildNotificationSmsBody, smsStoreName } from "@/lib/sms/sms-text";
import { isSmsReady } from "@/lib/sms/sms-verification";

/**
 * Sending a counter sale's receipt by email or text (main-app F2, on F1's
 * email and SMS cores and M2's receipt template; N1 words it in the
 * recipient's language — the business's, a customer having none of their
 * own — and attaches the receipt as a PDF). The cashier asks from the
 * sale-complete screen or from a sale found again. Refuses up front what
 * cannot work — no channel set up, an address that is not one — so the
 * cashier hears it at the counter. A second press within the same minute to
 * the same address sends nothing new (the outboxes dedupe it).
 *
 * The words are the receipt's template's (Marketing → Templates; today's
 * words where the owner changed nothing), in the customer's own language
 * when they have one (docs/CRM_PLAN.md P5). A receipt for a sale filed under
 * a customer is kept in their message history as sent by the cashier (P19).
 *
 * A text needs SMS switched on and its sender verified by a test
 * (`isSmsReady`), like every text the app sends.
 */
export type POSReceiptChannel = "email" | "sms";

/** How long the PDF may take before the email goes without it. */
const PDF_TIMEOUT_MS = 15_000;

export function receiptTenderLabel(t: NotificationTranslator) {
  return (method: string) => t(`pos.tenders.${method}`, labelOf(method as Parameters<typeof labelOf>[0]));
}

/**
 * The receipt as a PDF, printed from the till's slip; null when this server
 * cannot print (no Chrome: the email still goes, without it).
 */
export async function receiptPdf(parts: ReceiptParts): Promise<Buffer | null> {
  try {
    return await printHtmlToPdf(receiptSlipHtml(parts), { direction: parts.t.direction, timeoutMs: PDF_TIMEOUT_MS });
  } catch (error) {
    console.warn(`Receipt ${parts.sale.number}: no PDF attached (${error instanceof Error ? error.message : String(error)})`);
    return null;
  }
}

/**
 * The receipt's print for a sale's branch: the branch's own receipt words (a
 * field never set left out), else the business's. Also the customer's own
 * page's receipt PDF (CRM 2 P45).
 */
export async function receiptTemplateOf(sale: Pick<SaleDetail, "locationId">, settings: ISettingsData): Promise<ReceiptParts["template"]> {
  const branch = await db
    .select({
      name: locations.name,
      code: locations.code,
      address: locations.address,
      phone: locations.phone,
      email: locations.email,
      receiptHeader: locations.receiptHeader,
      receiptFooter: locations.receiptFooter,
      taxRegistrationNumber: locations.taxRegistrationNumber,
    })
    .from(locations)
    .where(eq(locations._id, storedId(String(sale.locationId ?? ""))))
    .limit(1)
    .then(([row]) => (row ? withoutNulls(row) : null))
    .catch(() => null);
  const resolved = resolveReceiptTemplate(settings, branch);
  // A mail client and the PDF printer have no base to resolve "/uploads/…" against.
  return { ...resolved, logoUrl: absoluteUrl(resolved.logoUrl) };
}

export async function sendPosReceipt(params: {
  sale: SaleDetail;
  channel: POSReceiptChannel;
  to?: string;
  settings: ISettingsData;
  now?: Date;
  /** Who pressed send: the history says so. */
  sentBy?: string | null;
}): Promise<{ to: string; status: "sent" | "queued" | "duplicate" }> {
  const { sale, settings } = params;
  const minute = Math.floor((params.now ?? new Date()).getTime() / 60_000);
  const language = sale.customerId ? await customerLanguage(String(sale.customerId)) : null;
  const t = notificationTranslator(language ?? settings.general?.defaultLanguage);
  const template = await receiptTemplateOf(sale, settings);
  const businessName = template.businessName || smsStoreName(settings.general?.storeName);
  const money = (value: number) => formatCurrency(value, sale.currency);
  // A text says what is still to pay in a template of its own (it was its own sentence before templates).
  const event = params.channel === "sms" && sale.due > 0 ? "receiptWithDue" : "receipt";
  const wording = await loadAutomaticTemplate(event);
  const words = renderTemplateWith({
    event,
    t,
    defaultLocale: settings.general?.defaultLanguage,
    values: {
      ...commonTemplateValues({ settings, customerName: sale.customerName, business: businessName }),
      sale_number: sale.number,
      amount: money(sale.total),
      due: money(sale.due),
      // CRM 2 P45: a walk-in has no page of their own.
      ...(await portalLinkValue(wording, sale.customerId ? String(sale.customerId) : null, settings)),
    },
    template: wording,
  });
  const customerMessage = sale.customerId
    ? { customerId: String(sale.customerId), kind: "service" as const, event, templateId: words.templateId, sentBy: params.sentBy ?? null }
    : undefined;

  if (params.channel === "email") {
    if (!isEmailDeliveryConfigured(settings)) throw new ValidationError("Email is not set up for this business");
    const to = String(params.to || sale.customerEmail || "").trim().toLowerCase();
    if (!/^\S+@\S+\.\S+$/.test(to)) throw new ValidationError("Enter an email address for the receipt");
    const parts: ReceiptParts = { sale, template, t, tenderLabel: receiptTenderLabel(t) };
    const pdf = await receiptPdf(parts);
    const outcome = await sendEmailWithOutcome({
      to,
      subject: words.emailSubject!,
      html: receiptEmailHtml({ ...parts, words: { paragraphs: words.emailParagraphs, button: words.button } }),
      ...(pdf ? { attachments: [{ filename: `${sale.number}.pdf`, content: pdf, contentType: "application/pdf" }] } : {}),
      settings: settings,
      category: "pos_receipt",
      dedupeKey: `pos-receipt:${sale.id}:email:${to}:${minute}`,
      customerMessage,
    });
    return { to, status: outcome.sent ? "sent" : "queued" };
  }

  if (!isSmsReady(settings)) throw new ValidationError("Text messages are not set up for this business");
  const defaults = partyDefaultsFrom(settings);
  const to = normalizePhoneNumber(params.to || sale.customerPhone || "", { defaultCountry: defaults.defaultCountry });
  if (!to) throw new ValidationError("Enter a phone number for the receipt");
  const result = await sendSms({
    to,
    body: buildNotificationSmsBody({ storeName: businessName, message: words.sms! }),
    category: "pos_receipt",
    dedupeKey: `pos-receipt:${sale.id}:sms:${to}:${minute}`,
    settings,
    customerMessage,
  });
  if (result.status === "failed") throw new ValidationError(result.error || "The text could not be sent");
  return { to, status: result.status === "duplicate" ? "duplicate" : result.status === "sent" ? "sent" : "queued" };
}

/** The language a customer reads their messages in (P5); null: the business's. Never fails a receipt. */
async function customerLanguage(customerId: string): Promise<string | null> {
  const [row] = await db
    .select({ language: customers.language })
    .from(customers)
    .where(eq(customers._id, storedId(customerId)))
    .limit(1)
    .catch(() => []);
  return row?.language && isValidLocale(row.language) ? row.language : null;
}
