import "server-only";

import { eq } from "drizzle-orm";
import { NotFoundError, RateLimitError, ServiceUnavailableError, ValidationError } from "@/lib/api/errors";
import { defaultLocale, isValidLocale, type Locale } from "@/config/i18n.config";
import { audit } from "@/lib/audit";
import { idOf } from "@/lib/accounting/books-db";
import { brandedEmailHtml } from "@/lib/email/email-layout";
import { isEmailDeliveryConfigured, sendEmailWithOutcome } from "@/lib/email/email";
import { printHtmlToPdf, PdfUnavailableError } from "@/lib/exports/chrome-pdf";
import { formatDay, reportHtml } from "@/lib/exports/report-html";
import { safeFilename } from "@/lib/exports/report-document";
import { formatCurrency } from "@/lib/intl/money";
import { checkRateLimit, resetRateLimit } from "@/lib/rate-limit";
import type { AccountingActor } from "@/lib/accounting/accounting-actor";
import { customerStatementDocument } from "@/lib/accounting/statements/party-documents";
import { documentContext } from "@/lib/accounting/statements/statement-request";
import { statementContext } from "@/lib/accounting/statements/statement-context";
import { commonTemplateValues, customerNoticeContent, loadAutomaticTemplate, renderTemplateWith } from "@/lib/marketing/templates";
import { portalLinkValue } from "@/lib/customers/portal-link";
import { dispatchNotification } from "@/lib/notifications/dispatch";
import { notificationTranslator } from "@/lib/notifications/notification-text";
import { isSmsReady } from "@/lib/sms/sms-verification";
import {
  CUSTOMER_SEND_BLOCKED,
  CUSTOMER_SEND_FAILED,
  CUSTOMER_SEND_LIMITED,
  CUSTOMER_SEND_LIMITS,
  reminderBlock,
  reminderChannels,
  statementBlock,
  type CustomerContactFacts,
  type CustomerDeliveryReady,
  type CustomerSendBlock,
  type CustomerSendKind,
} from "@/lib/receivables/customer-send-rules";
import { customerStatement, receivablesAging } from "@/lib/receivables/statements";
import { isValidId } from "@/lib/ids";
import { db } from "@/lib/pg/client";
import { customers } from "@/lib/pg/schema";
import { getSettingsLean } from "@/lib/settings/settings-store";
import { type ISettingsData } from "@/lib/settings/settings-types";

/**
 * Money review, C2 item 4: a payment reminder or a statement sent to one
 * customer now, by a person (customer-send-rules.ts says who and when).
 *
 * - **Reminder**: the automatic reminder's own words (its template,
 *   Marketing → Templates, as scheduled-events.ts sends it) for what the
 *   customer owes the business, on every channel that reaches them.
 *   It is sent only when they owe something at the sender's branches, so a
 *   person limited to one branch cannot write to another branch's debtors.
 * - **Statement**: the Statement tab's file (party-documents.ts), as a PDF,
 *   emailed for the period on screen, in the customer's language (else the
 *   business's), in the words of its template. It reads the sender's
 *   branches, as the tab's download does.
 *
 * Both are kept in the customer's message history as sent by the person who
 * pressed (docs/CRM_PLAN.md P19), limited per customer (whoever presses) and
 * audited. A send that
 * breaks before anything is queued gives its allowance back; one the mail
 * server has not answered yet stays in the outbox, which retries it.
 */

const SYSTEM_VIEWER = { userId: "system", name: "System", scope: { locationIds: null, registerIds: null }, permissions: [] as string[] };

/** The business's channels that can reach a customer now. */
export function customerDeliveryReady(settings: ISettingsData | null | undefined): CustomerDeliveryReady {
  return { email: isEmailDeliveryConfigured(settings), sms: isSmsReady(settings) };
}

const BLOCK_MESSAGE: Record<CustomerSendBlock, string> = {
  nothing_owed: "This customer owes nothing at your branches",
  no_channel: "Set up email or SMS first",
  no_contact: "This customer has no email address or phone number that can be reached",
  no_email_setup: "Email is not set up for this business",
  no_email: "This customer has no email address",
};

function blocked(reason: CustomerSendBlock): never {
  const error = new ValidationError(BLOCK_MESSAGE[reason]);
  error.code = CUSTOMER_SEND_BLOCKED;
  error.details = { reason };
  throw error;
}

/** Over the per-customer allowance: the screen words it in its own language. */
export class CustomerSendLimitedError extends RateLimitError {
  constructor(retryAfter: number) {
    super("A message was already sent to this customer a short while ago. Try again later.", retryAfter);
    this.code = CUSTOMER_SEND_LIMITED;
  }
}

const limitKey = (kind: CustomerSendKind, customerId: string) => `customer-send:${kind}:${customerId}`;

async function takeAllowance(kind: CustomerSendKind, customerId: string): Promise<void> {
  const result = await checkRateLimit(limitKey(kind, customerId), CUSTOMER_SEND_LIMITS[kind]);
  if (!result.allowed) throw new CustomerSendLimitedError(result.resetIn);
}

function notSent(message: string): ServiceUnavailableError {
  return new ServiceUnavailableError(message, undefined, CUSTOMER_SEND_FAILED);
}

type ContactDoc = { _id: string; name: string; email?: string; phone?: string; isActive?: boolean; language?: string };

async function customerContact(customerId: string): Promise<ContactDoc> {
  if (!isValidId(customerId)) throw new NotFoundError("Customer");
  const [customer] = await db
    .select({
      _id: customers._id,
      name: customers.name,
      email: customers.email,
      phone: customers.phone,
      isActive: customers.isActive,
      language: customers.language,
    })
    .from(customers)
    .where(eq(customers._id, idOf(customerId)))
    .limit(1);
  if (!customer) throw new NotFoundError("Customer");
  return {
    _id: customer._id,
    name: customer.name,
    ...(customer.email ? { email: customer.email } : {}),
    ...(customer.phone ? { phone: customer.phone } : {}),
    isActive: customer.isActive,
    ...(customer.language ? { language: customer.language } : {}),
  };
}

/** The customer's own language (P5), else the business's. */
function languageOf(settings: ISettingsData, customer?: Pick<ContactDoc, "language">): Locale {
  if (customer?.language && isValidLocale(customer.language)) return customer.language;
  const asked = String(settings.general?.defaultLanguage ?? "");
  return isValidLocale(asked) ? asked : defaultLocale;
}

/** What the Statement tab needs to enable its send buttons: the business's channels and the customer's contacts (never the addresses). */
export async function customerSendOptions(customerId: string): Promise<{ ready: CustomerDeliveryReady; contact: CustomerContactFacts }> {
  const [settings, customer] = await Promise.all([getSettingsLean(), customerContact(customerId)]);
  return { ready: customerDeliveryReady(settings), contact: { hasEmail: Boolean(customer.email), hasPhone: Boolean(customer.phone) } };
}

export interface CustomerSendResult {
  /** The channels it went out on. */
  email: boolean;
  sms: boolean;
  /**
   * `queued`: the mail server did not answer yet; the outbox retries it on
   * its own (email-queue.ts), so the allowance is kept and it is not sent
   * twice by a second press.
   */
  status: "sent" | "queued";
}

/** Sends the payment reminder to one customer now. */
export async function sendCustomerReminder(customerId: string, actor: AccountingActor): Promise<CustomerSendResult> {
  const [settings, customer] = await Promise.all([getSettingsLean(), customerContact(customerId)]);
  // What they owe at the sender's branches decides whether it may go; what they owe the business is what it says.
  const atMine = await receivablesAging(actor, { customerId });
  const atAll = actor.scope.locationIds === null ? atMine : await receivablesAging(SYSTEM_VIEWER, { customerId });
  const mine = atMine.rows[0];
  const whole = atAll.rows[0];
  const ready = customerDeliveryReady(settings);
  const contact = { hasEmail: Boolean(customer.email), hasPhone: Boolean(customer.phone) };
  const reason = reminderBlock(ready, contact, Math.min(mine?.net ?? 0, whole?.net ?? 0));
  if (reason) blocked(reason);
  const channels = reminderChannels(ready, contact);
  const amount = whole!.net;
  const currency = atAll.currency;

  await takeAllowance("reminder", customerId);
  const template = await loadAutomaticTemplate("dueReminder");
  const portal = await portalLinkValue(template, customer._id, settings);
  const result = await dispatchNotification({
    type: "customer_due",
    channels: { inApp: false, ...channels },
    settings: settings,
    recipients: [{ customerId: customer._id, name: customer.name, email: customer.email, phone: customer.phone, locale: customer.language }],
    data: { customerId, amount, manual: true },
    // Each press is its own message: the allowance above, not the outbox, stops a repeat.
    dedupeKey: `customer_due_manual:${customerId}:${Date.now()}`,
    customerMessage: { kind: "service", event: "dueReminder", sentBy: actor.userId },
    render: (t) =>
      customerNoticeContent(
        t,
        renderTemplateWith({
          event: "dueReminder",
          t,
          defaultLocale: settings.general?.defaultLanguage,
          values: { ...commonTemplateValues({ settings, customerName: customer.name }), amount: formatCurrency(amount, currency), ...portal },
          template,
        }),
        customer.name,
      ),
  });
  const confirmed = result.emails + result.texts > 0;
  // Nothing went and something broke on the way: the press is given back. Nothing confirmed but
  // nothing broke: the outbox holds it and retries.
  if (!confirmed && result.failed > 0) {
    await resetRateLimit(limitKey("reminder", customerId));
    throw notSent("The reminder could not be sent. Try again later.");
  }
  const sent: CustomerSendResult = { ...channels, status: confirmed ? "sent" : "queued" };
  await audit(actor.audit, {
    action: "CREATE",
    resource: "notification",
    resourceId: customerId,
    resourceName: customer.name,
    changes: {
      summary: `Sent a payment reminder to ${customer.name} for ${amount} ${currency} by ${[sent.email ? "email" : "", sent.sms ? "SMS" : ""].filter(Boolean).join(" and ")}${confirmed ? "" : " (queued)"}`,
      after: { amount, currency, email: sent.email, sms: sent.sms, status: sent.status },
    },
    metadata: { kind: "customer_due_reminder", customerId, manual: true },
  });
  return sent;
}

/** Emails one customer their statement for a period of business days (none: from the first document to today). */
export async function sendCustomerStatement(
  customerId: string,
  period: { fromDay?: string | null; toDay?: string | null },
  actor: AccountingActor,
): Promise<CustomerSendResult> {
  const [settings, customer] = await Promise.all([getSettingsLean(), customerContact(customerId)]);
  const reason = statementBlock(customerDeliveryReady(settings), { hasEmail: Boolean(customer.email) });
  if (reason) blocked(reason);
  // Validates the days and the customer before any allowance is spent.
  const statement = await customerStatement(customerId, actor, { fromDay: period.fromDay ?? null, toDay: period.toDay ?? null });

  await takeAllowance("statement", customerId);
  const giveBack = () => resetRateLimit(limitKey("statement", customerId));
  const locale = languageOf(settings, customer);
  const doc = customerStatementDocument(statement, await documentContext(locale, actor.scope, null, await statementContext()));
  let pdf: Buffer;
  try {
    pdf = await printHtmlToPdf(reportHtml(doc), { direction: doc.direction, footerText: [doc.business, doc.title].filter(Boolean).join(" · ") });
  } catch (error) {
    await giveBack();
    if (error instanceof PdfUnavailableError) throw new ServiceUnavailableError(error.message, undefined, "PDF_UNAVAILABLE");
    throw error;
  }

  const t = notificationTranslator(locale);
  const content = customerNoticeContent(
    t,
    renderTemplateWith({
      event: "statement",
      t,
      defaultLocale: settings.general?.defaultLanguage,
      values: {
        ...commonTemplateValues({ settings, customerName: customer.name, business: settings.general?.storeName?.trim() || doc.business || "" }),
        from: statement.fromDay ? formatDay(statement.fromDay, locale) : "",
        to: formatDay(statement.toDay, locale),
        due: formatCurrency(statement.closing, statement.currency),
      },
      template: await loadAutomaticTemplate("statement"),
    }),
    customer.name,
  );
  const outcome = await sendEmailWithOutcome({
    to: customer.email!,
    subject: content.title,
    html: brandedEmailHtml({
      settings,
      t,
      title: content.title,
      greeting: content.greeting,
      paragraphs: content.paragraphs,
      action: content.button ?? null,
    }),
    attachments: [{ filename: `${safeFilename(doc.filename)}.pdf`, content: pdf, contentType: "application/pdf" }],
    settings: settings,
    category: "customer_statement",
    customerMessage: { customerId: customer._id, kind: "service", event: "statement", templateId: content.templateId, sentBy: actor.userId },
  });
  // Not confirmed: the outbox keeps the job and retries it (as a POS receipt's email), so the press stands.
  const status = outcome.sent ? "sent" : "queued";
  await audit(actor.audit, {
    action: "CREATE",
    resource: "notification",
    resourceId: customerId,
    resourceName: customer.name,
    changes: {
      summary: `Emailed ${customer.name} their statement ${statement.fromDay ?? "from the start"} to ${statement.toDay} (balance ${statement.closing} ${statement.currency})${outcome.sent ? "" : " (queued)"}`,
      after: { from: statement.fromDay, to: statement.toDay, closing: statement.closing, currency: statement.currency, status },
    },
    metadata: { kind: "customer_statement", customerId, manual: true },
  });
  return { email: true, sms: false, status };
}
