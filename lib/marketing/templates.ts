import "server-only";

import { and, desc, eq, inArray, sql } from "drizzle-orm";
import { isValidLocale, locales } from "@/config/i18n.config";
import { ConflictError, NotFoundError, ValidationError } from "@/lib/api/errors";
import { audit, type AuditContext } from "@/lib/audit";
import { isValidId } from "@/lib/ids";
import {
  AUTOMATIC_TEMPLATE_EVENTS,
  AUTOMATIC_TEMPLATES,
  cleanTemplateContent,
  clipTemplateValue,
  emailParagraphs,
  fillTemplate,
  firstNameOf,
  templateProblems,
  type AutomaticTemplateEvent,
  type TemplateProblems,
} from "@/lib/marketing/template-catalog";
import type { NotificationContent } from "@/lib/notifications/dispatch";
import { notificationTranslator, type NotificationTranslator } from "@/lib/notifications/notification-text";
import { db } from "@/lib/pg/client";
import { campaigns, messageTemplates, type MessageTemplateContent, type MessageTemplateText } from "@/lib/pg/schema/marketing";
import type { ISettingsData } from "@/lib/settings/settings-types";

/**
 * Message templates (docs/CRM_PLAN.md §4.4, P12–P14): the words of the
 * messages posify sends a customer, and of the business's offers.
 *
 * `renderTemplate` finds each part of a message in this order: the owner's
 * words in the reader's language → the owner's words in the business's
 * default language → today's translated words from the locale files (an
 * automatic message only). With no template edited, a message is exactly
 * what it was before templates existed: the last step makes the same
 * `t(key, English, values)` calls the senders made
 * (tests/message-templates-snapshot.test.ts).
 *
 * A blank's value is cut to length (a name at 40 characters) when it goes
 * into the owner's words; an email's words are escaped by the frame they sit
 * in (`brandedEmailHtml`, the receipt's own), never here.
 */

/** A message's values, by the template's own field names (`{customer_name}`, `{amount}` …). */
export type TemplateValues = Record<string, string>;

/** A template as the senders read it. */
export interface LoadedTemplate {
  id: string;
  content: MessageTemplateContent;
}

/** A message, worded. Absent parts: the message has no such part (a statement has no text). */
export interface RenderedTemplate {
  sms?: string;
  emailSubject?: string;
  emailParagraphs?: string[];
  /** The owner's button (an https link); today's messages have none. */
  button?: { label: string; url: string } | null;
  /** The template whose words went out; null: the locale files' words only. */
  templateId: string | null;
}

interface DefaultWords {
  sms?: (t: NotificationTranslator, v: TemplateValues) => string;
  emailSubject?: (t: NotificationTranslator, v: TemplateValues) => string;
  emailBody?: (t: NotificationTranslator, v: TemplateValues) => string[];
}

/**
 * Today's words, by event: the locale files' keys with the values the senders
 * have always passed them (their names are the locale files', not the
 * template's). Kept as calls of `t` with the key and its English, so
 * tests/notification-templates.test.ts finds every key in the 18 locales.
 */
const DEFAULT_WORDS: Record<AutomaticTemplateEvent, DefaultWords> = {
  receipt: {
    sms: (t, v) =>
      t("emails.receipt.sms", "Thank you! Receipt {number}, total {total}. Keep this number for returns.", {
        number: v.sale_number!,
        total: v.amount!,
      }),
    emailSubject: (t, v) =>
      t("emails.receipt.subject", "Your receipt from {business} — {number}", { business: v.business!, number: v.sale_number! }),
    emailBody: (t) => [t("emails.receipt.keepNumber", "Keep this receipt number for returns.")],
  },
  receiptWithDue: {
    sms: (t, v) =>
      t("emails.receipt.smsWithDue", "Thank you! Receipt {number}, total {total}, {due} still to pay. Keep this number for returns.", {
        number: v.sale_number!,
        total: v.amount!,
        due: v.due!,
      }),
  },
  paymentReceived: {
    sms: (t, v) => paymentReceivedMessage(t, v),
    emailSubject: (t, v) =>
      t("notifications.customers.paymentReceived.title", "Payment received by {business}", { name: v.customer_name!, business: v.business! }),
    emailBody: (t, v) => [paymentReceivedMessage(t, v)],
  },
  dueReminder: {
    sms: (t, v) => dueReminderMessage(t, v),
    emailSubject: (t, v) =>
      t("notifications.customers.dueReminder.title", "A reminder from {business}", { name: v.customer_name!, amount: v.amount!, business: v.business! }),
    emailBody: (t, v) => [
      dueReminderMessage(t, v),
      t("notifications.customers.dueReminder.closing", "If you have already paid, thank you, and please ignore this message."),
    ],
  },
  // CRM 2 P24: the firmer and last steps of a due reminder (nothing sends them before X1-A).
  dueReminderFirm: {
    sms: (t, v) => dueReminderFirmMessage(t, v),
    emailSubject: (t, v) => t("notifications.customers.dueReminderFirm.title", "Payment overdue at {business}", { business: v.business! }),
    emailBody: (t, v) => [
      dueReminderFirmMessage(t, v),
      t("notifications.customers.dueReminderFirm.closing", "If you have already paid, thank you. If not, please pay it soon or contact us."),
    ],
  },
  dueReminderFinal: {
    sms: (t, v) => dueReminderFinalMessage(t, v),
    emailSubject: (t, v) => t("notifications.customers.dueReminderFinal.title", "Final reminder from {business}", { business: v.business! }),
    emailBody: (t, v) => [
      dueReminderFinalMessage(t, v),
      t("notifications.customers.dueReminderFinal.closing", "If you cannot pay it all at once, please contact us so we can agree on a plan."),
    ],
  },
  storeCreditExpiring: {
    sms: (t, v) => storeCreditMessage(t, v),
    emailSubject: (t) => t("notifications.customers.storeCreditExpiring.title", "Your store credit expires soon"),
    emailBody: (t, v) => [storeCreditMessage(t, v)],
  },
  // CRM 2 P33 (X1-C sends it).
  pointsExpiring: {
    sms: (t, v) => pointsExpiringMessage(t, v),
    emailSubject: (t) => t("notifications.customers.pointsExpiring.title", "Your points expire soon"),
    emailBody: (t, v) => [pointsExpiringMessage(t, v)],
  },
  statement: {
    emailSubject: (t, v) =>
      t("notifications.customers.statement.title", "Your statement from {business}", statementValues(v)),
    emailBody: (t, v) => [
      t("notifications.customers.statement.message", "Your account statement from {business} is attached. Your balance on {day} is {amount}.", statementValues(v)),
      t("notifications.customers.statement.closing", "If you have a question about it, please contact us."),
    ],
  },
  // CRM 2 P46 (X2-C sends it).
  feedbackRequest: {
    sms: (t, v) => feedbackRequestMessage(t, v),
    emailSubject: (t, v) => t("notifications.customers.feedbackRequest.title", "How was your visit to {business}?", { business: v.business! }),
    emailBody: (t, v) => [feedbackRequestMessage(t, v)],
  },
};

function dueReminderFirmMessage(t: NotificationTranslator, v: TemplateValues): string {
  return t("notifications.customers.dueReminderFirm.message", "Your payment of {amount} to {business} is overdue. Please pay it as soon as you can.", {
    name: v.customer_name!,
    amount: v.amount!,
    business: v.business!,
  });
}

function dueReminderFinalMessage(t: NotificationTranslator, v: TemplateValues): string {
  return t("notifications.customers.dueReminderFinal.message", "Final reminder: {amount} is still unpaid at {business}. Please pay it now.", {
    name: v.customer_name!,
    amount: v.amount!,
    business: v.business!,
  });
}

function pointsExpiringMessage(t: NotificationTranslator, v: TemplateValues): string {
  return t(
    "notifications.customers.pointsExpiring.message",
    "Your {points} points at {business} expire on {date}. Use them on your next visit.",
    { name: v.customer_name!, points: v.points!, date: v.date!, business: v.business! },
  );
}

function feedbackRequestMessage(t: NotificationTranslator, v: TemplateValues): string {
  return t(
    "notifications.customers.feedbackRequest.message",
    "Thank you for shopping at {business}. How was it? Tell us from 1 to 5: {link}",
    { name: v.customer_name!, business: v.business!, number: v.sale_number!, link: v.feedback_link! },
  );
}

function dueReminderMessage(t: NotificationTranslator, v: TemplateValues): string {
  return t("notifications.customers.dueReminder.message", "You have {amount} still to pay at {business}.", {
    name: v.customer_name!,
    amount: v.amount!,
    business: v.business!,
  });
}

function storeCreditMessage(t: NotificationTranslator, v: TemplateValues): string {
  return t(
    "notifications.customers.storeCreditExpiring.message",
    "{amount} of your store credit at {business} expires on {date}. Use it on your next visit.",
    { name: v.customer_name!, amount: v.amount!, date: v.date!, business: v.business! },
  );
}

function paymentReceivedMessage(t: NotificationTranslator, v: TemplateValues): string {
  return t(
    "notifications.customers.paymentReceived.message",
    "Thank you! {business} received your payment of {amount} on {date}. You now owe {due}.",
    { name: v.customer_name!, amount: v.amount!, due: v.due!, date: v.date!, business: v.business! },
  );
}

/** The statement's words name the period's end `{day}` and the balance `{amount}`; the template calls them `{to}` and `{due}`. */
function statementValues(v: TemplateValues) {
  return { name: v.customer_name!, business: v.business!, amount: v.due!, day: v.to! };
}

/** The fields every message fills: the customer's name and the business's. */
export function commonTemplateValues(params: {
  settings: Pick<ISettingsData, "general">;
  customerName?: string | null;
  business?: string | null;
}): TemplateValues {
  const name = String(params.customerName ?? "").trim();
  return {
    customer_name: name,
    first_name: firstNameOf(name),
    business: params.business ?? (params.settings.general?.storeName?.trim() || ""),
    business_phone: params.settings.general?.storePhone?.trim() || "",
  };
}

/** The owner's words for one part, in the reader's language, else the business's. */
function ownWords(
  template: LoadedTemplate | null,
  locale: string,
  defaultLocale: string | null | undefined,
  field: keyof MessageTemplateText,
): string | undefined {
  if (!template) return undefined;
  const own = template.content[locale]?.[field]?.trim();
  if (own) return own;
  return defaultLocale ? template.content[defaultLocale]?.[field]?.trim() || undefined : undefined;
}

/**
 * A message in the reader's language (`t`), from a template already read
 * (`loadAutomaticTemplate`, `loadTemplateById`): the owner's words where they
 * wrote some, today's words for the rest. Pure, so a sender can word one
 * message per reader without reading the template again.
 */
export function renderTemplateWith(params: {
  /** The automatic message; absent for an offer, which has only the owner's words. */
  event?: AutomaticTemplateEvent;
  t: NotificationTranslator;
  defaultLocale?: string | null;
  values: TemplateValues;
  template: LoadedTemplate | null;
}): RenderedTemplate {
  const { t, template } = params;
  const defaults = params.event ? DEFAULT_WORDS[params.event] : {};
  const clipped = Object.fromEntries(Object.entries(params.values).map(([field, value]) => [field, clipTemplateValue(field, value)]));
  const own = (field: keyof MessageTemplateText) => ownWords(template, t.locale, params.defaultLocale, field);
  let edited = false;
  const word = (field: "sms" | "emailSubject", fallback: DefaultWords["sms"]) => {
    const text = own(field);
    if (text) {
      edited = true;
      return fillTemplate(text, clipped);
    }
    return fallback?.(t, params.values);
  };

  const sms = word("sms", defaults.sms);
  const emailSubject = word("emailSubject", defaults.emailSubject);
  const body = own("emailBody");
  if (body) edited = true;
  const paragraphs = body ? emailParagraphs(fillTemplate(body, clipped)) : defaults.emailBody?.(t, params.values);
  const label = own("buttonLabel");
  const url = own("buttonUrl");
  const button = label && url ? { label: fillTemplate(label, clipped), url } : null;
  if (button) edited = true;
  return {
    ...(sms !== undefined ? { sms } : {}),
    ...(emailSubject !== undefined ? { emailSubject } : {}),
    ...(paragraphs !== undefined ? { emailParagraphs: paragraphs } : {}),
    button,
    templateId: edited && template ? template.id : null,
  };
}

/**
 * A customer notice as `dispatchNotification` sends it: the email's subject,
 * greeting ("Hello {name},", today's words) and paragraphs, the text, and the
 * owner's button if they gave one.
 */
export function customerNoticeContent(t: NotificationTranslator, rendered: RenderedTemplate, name: string): NotificationContent {
  const paragraphs = rendered.emailParagraphs ?? [];
  return {
    title: rendered.emailSubject ?? "",
    greeting: t("notifications.customers.greeting", "Hello {name},", { name }),
    message: rendered.sms ?? paragraphs[0] ?? "",
    paragraphs,
    ...(rendered.sms !== undefined ? { sms: rendered.sms } : {}),
    button: rendered.button ?? null,
    templateId: rendered.templateId,
  };
}

/** The owner's template for an automatic message; null when they changed nothing (or it cannot be read: today's words go). */
export async function loadAutomaticTemplate(event: AutomaticTemplateEvent): Promise<LoadedTemplate | null> {
  try {
    const [row] = await db
      .select({ _id: messageTemplates._id, content: messageTemplates.content })
      .from(messageTemplates)
      .where(and(eq(messageTemplates.kind, "automatic"), eq(messageTemplates.event, event)))
      .limit(1);
    return row ? { id: row._id, content: row.content ?? {} } : null;
  } catch (error) {
    // A message must still go: in today's words.
    console.error(`message template ${event} could not be read:`, error);
    return null;
  }
}

/** An offer's template, active or not. */
export async function loadTemplateById(id: string): Promise<LoadedTemplate | null> {
  if (!isValidId(id)) return null;
  const [row] = await db
    .select({ _id: messageTemplates._id, content: messageTemplates.content })
    .from(messageTemplates)
    .where(eq(messageTemplates._id, id))
    .limit(1);
  return row ? { id: row._id, content: row.content ?? {} } : null;
}

/**
 * `renderTemplate({event|templateId, locale, values})` (§4.4): reads the
 * template and words the message in `locale` (else the business's default
 * language, else posify's).
 */
export async function renderTemplate(params: {
  event?: AutomaticTemplateEvent;
  templateId?: string;
  locale?: string | null;
  defaultLocale?: string | null;
  values: TemplateValues;
}): Promise<RenderedTemplate> {
  const template = params.event
    ? await loadAutomaticTemplate(params.event)
    : params.templateId
      ? await loadTemplateById(params.templateId)
      : null;
  const t = notificationTranslator(params.locale || params.defaultLocale);
  return renderTemplateWith({ event: params.event, t, defaultLocale: params.defaultLocale, values: params.values, template });
}

// ---------------------------------------------------------------------------
// The Templates page
// ---------------------------------------------------------------------------

/** Today's words of an automatic message in one language, with the template's blanks (`{sale_number}`) where its values go. */
export function defaultTemplateText(event: AutomaticTemplateEvent, locale: string): MessageTemplateText {
  const t = notificationTranslator(locale);
  const fields = ["customer_name", "first_name", "business", "business_phone", ...AUTOMATIC_TEMPLATES[event].fields];
  const blanks = Object.fromEntries(fields.map((field) => [field, `{${field}}`]));
  const words = DEFAULT_WORDS[event];
  return {
    ...(words.sms ? { sms: words.sms(t, blanks) } : {}),
    ...(words.emailSubject ? { emailSubject: words.emailSubject(t, blanks) } : {}),
    ...(words.emailBody ? { emailBody: words.emailBody(t, blanks).join("\n\n") } : {}),
  };
}

/** The languages a business writes its templates in: the ones it offers, its default first. */
export function templateLocales(settings: Pick<ISettingsData, "general">): string[] {
  const fallback = isValidLocale(String(settings.general?.defaultLanguage ?? "")) ? settings.general!.defaultLanguage : "en";
  const offered = (settings.general?.supportedLanguages ?? []).filter((code) => isValidLocale(code));
  return [fallback, ...offered.filter((code) => code !== fallback)];
}

export interface AutomaticTemplateRow {
  event: AutomaticTemplateEvent;
  id: string | null;
  content: MessageTemplateContent;
  /** Today's words, by language: what goes where the owner wrote nothing. */
  defaults: Record<string, MessageTemplateText>;
  updatedAt: string | null;
}

export interface PromotionalTemplateRow {
  id: string;
  name: string;
  content: MessageTemplateContent;
  isActive: boolean;
  createdAt: string;
  updatedAt: string;
}

export async function listTemplates(settings: Pick<ISettingsData, "general">): Promise<{
  locales: string[];
  defaultLocale: string;
  automatic: AutomaticTemplateRow[];
  promotional: PromotionalTemplateRow[];
}> {
  const shown = templateLocales(settings);
  const rows = await db
    .select()
    .from(messageTemplates)
    .orderBy(desc(messageTemplates.createdAt), desc(messageTemplates._id));
  const byEvent = new Map(rows.filter((row) => row.kind === "automatic").map((row) => [row.event, row]));
  return {
    locales: shown,
    defaultLocale: shown[0]!,
    automatic: AUTOMATIC_TEMPLATE_EVENTS.map((event) => {
      const row = byEvent.get(event);
      return {
        event,
        id: row?._id ?? null,
        content: row?.content ?? {},
        defaults: Object.fromEntries(shown.map((locale) => [locale, defaultTemplateText(event, locale)])),
        updatedAt: row ? row.updatedAt.toISOString() : null,
      };
    }),
    promotional: rows
      .filter((row) => row.kind === "promotional")
      .map((row) => ({
        id: row._id,
        name: row.name ?? "",
        content: row.content ?? {},
        isActive: row.isActive,
        createdAt: row.createdAt.toISOString(),
        updatedAt: row.updatedAt.toISOString(),
      })),
  };
}

/** A template's problems as the API answers them: a field's message, with the problem in `details`. */
export class TemplateProblemsError extends ValidationError {
  constructor(problems: TemplateProblems) {
    super(
      Object.fromEntries(
        Object.entries(problems).map(([field, problem]) => [
          field,
          [
            problem.code === "unknown_field"
              ? `Unknown blank ${problem.fields.map((name) => `{${name}}`).join(", ")}. You can use: ${problem.allowed.map((name) => `{${name}}`).join(" ")}`
              : problem.code === "too_long"
                ? `At most ${problem.max} characters`
                : problem.code === "button_url"
                  ? "A button needs a link starting with https://"
                  : problem.code === "button_label"
                    ? "A button needs its words"
                    : problem.code === "needs_default_language"
                      ? `Write it in the business's default language (${problem.locale}) first`
                      : problem.code === "name_required"
                        ? "Give it a name"
                        : problem.code === "email_incomplete"
                          ? "An email needs both a subject and its words"
                          : problem.code === "channel_not_used"
                            ? "This message is not sent on this channel"
                            : problem.code === "empty"
                              ? "Write the message"
                              : "Unknown language",
          ],
        ]),
      ),
    );
    this.code = "TEMPLATE_INVALID";
    this.details = { problems };
  }
}

function assertNoProblems(problems: TemplateProblems): void {
  if (Object.keys(problems).length > 0) throw new TemplateProblemsError(problems);
}

function languagesOf(content: MessageTemplateContent): string {
  return Object.keys(content).sort().join(", ") || "none";
}

/**
 * Saves the owner's words for an automatic message (`marketing.manage`): the
 * whole content, so a language left out goes back to today's words ("Default
 * text" on the page). Nothing left: the template is gone.
 */
export async function saveAutomaticTemplate(
  event: AutomaticTemplateEvent,
  input: { content: MessageTemplateContent },
  actor: { userId: string; audit: AuditContext; settings: Pick<ISettingsData, "general"> },
): Promise<AutomaticTemplateRow> {
  const content = cleanTemplateContent(input.content);
  const shown = templateLocales(actor.settings);
  assertNoProblems(templateProblems({ template: { kind: "automatic", event }, content, locales, defaultLocale: shown[0]! }));
  const [before] = await db.select().from(messageTemplates).where(and(eq(messageTemplates.kind, "automatic"), eq(messageTemplates.event, event))).limit(1);
  let saved: typeof before | undefined;
  if (Object.keys(content).length === 0) {
    if (before) await db.delete(messageTemplates).where(eq(messageTemplates._id, before._id));
  } else {
    [saved] = await db
      .insert(messageTemplates)
      .values({ kind: "automatic", event, content, isActive: true, createdBy: actor.userId })
      .onConflictDoUpdate({
        target: messageTemplates.event,
        targetWhere: sql`${messageTemplates.event} is not null`,
        set: { content, updatedAt: new Date() },
      })
      .returning();
  }
  if (before || saved) {
    await audit(actor.audit, {
      action: before ? (saved ? "UPDATE" : "DELETE") : "CREATE",
      resource: "messageTemplate",
      resourceId: (saved ?? before)!._id,
      resourceName: event,
      changes: {
        summary: saved
          ? `Changed the words of the "${event}" message (languages written: ${languagesOf(content)})`
          : `Put the "${event}" message back to the default words`,
        ...(before ? { before: { content: before.content } } : {}),
        ...(saved ? { after: { content } } : {}),
      },
      metadata: { kind: "automatic", event },
    });
  }
  return {
    event,
    id: saved?._id ?? null,
    content: saved?.content ?? {},
    defaults: Object.fromEntries(shown.map((locale) => [locale, defaultTemplateText(event, locale)])),
    updatedAt: saved ? saved.updatedAt.toISOString() : null,
  };
}

function promotionalRow(row: typeof messageTemplates.$inferSelect): PromotionalTemplateRow {
  return {
    id: row._id,
    name: row.name ?? "",
    content: row.content ?? {},
    isActive: row.isActive,
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
  };
}

export async function createPromotionalTemplate(
  input: { name: string; content: MessageTemplateContent },
  actor: { userId: string; audit: AuditContext; settings: Pick<ISettingsData, "general"> },
): Promise<PromotionalTemplateRow> {
  const content = cleanTemplateContent(input.content);
  const name = input.name.trim();
  assertNoProblems(
    templateProblems({ template: { kind: "promotional", name }, content, locales, defaultLocale: templateLocales(actor.settings)[0]! }),
  );
  const [row] = await db
    .insert(messageTemplates)
    .values({ kind: "promotional", name, content, isActive: true, createdBy: actor.userId })
    .returning();
  await audit(actor.audit, {
    action: "CREATE",
    resource: "messageTemplate",
    resourceId: row!._id,
    resourceName: name,
    changes: { summary: `Made the offer template "${name}" (languages written: ${languagesOf(content)})`, after: { name, content } },
    metadata: { kind: "promotional" },
  });
  return promotionalRow(row!);
}

async function promotionalTemplate(id: string) {
  if (!isValidId(id)) throw new NotFoundError("Template");
  const [row] = await db.select().from(messageTemplates).where(and(eq(messageTemplates._id, id), eq(messageTemplates.kind, "promotional"))).limit(1);
  if (!row) throw new NotFoundError("Template");
  return row;
}

export async function updatePromotionalTemplate(
  id: string,
  input: { name?: string; content?: MessageTemplateContent; isActive?: boolean },
  actor: { audit: AuditContext; settings: Pick<ISettingsData, "general"> },
): Promise<PromotionalTemplateRow> {
  const before = await promotionalTemplate(id);
  const name = input.name !== undefined ? input.name.trim() : (before.name ?? "");
  const content = input.content !== undefined ? cleanTemplateContent(input.content) : (before.content ?? {});
  assertNoProblems(
    templateProblems({ template: { kind: "promotional", name }, content, locales, defaultLocale: templateLocales(actor.settings)[0]! }),
  );
  const isActive = input.isActive ?? before.isActive;
  const [row] = await db
    .update(messageTemplates)
    .set({ name, content, isActive, updatedAt: new Date() })
    .where(eq(messageTemplates._id, id))
    .returning();
  await audit(actor.audit, {
    action: "UPDATE",
    resource: "messageTemplate",
    resourceId: id,
    resourceName: name,
    changes: {
      summary:
        input.isActive !== undefined && input.isActive !== before.isActive
          ? `${isActive ? "Restored" : "Archived"} the offer template "${name}"`
          : `Changed the offer template "${name}" (languages written: ${languagesOf(content)})`,
      before: { name: before.name, content: before.content, isActive: before.isActive },
      after: { name, content, isActive },
    },
    metadata: { kind: "promotional" },
  });
  return promotionalRow(row!);
}

/** Deletes an offer template no campaign waiting to go still names (one that went keeps its words in its snapshot). */
export async function deletePromotionalTemplate(id: string, actor: { audit: AuditContext }): Promise<void> {
  const before = await promotionalTemplate(id);
  const [waiting] = await db
    .select({ _id: campaigns._id })
    .from(campaigns)
    .where(and(eq(campaigns.templateId, id), inArray(campaigns.status, ["draft", "scheduled", "sending", "paused"])))
    .limit(1);
  if (waiting) throw new ConflictError("A campaign that has not finished uses this template. Archive it instead.", { code: "TEMPLATE_IN_USE" });
  await db.delete(messageTemplates).where(eq(messageTemplates._id, id));
  await audit(actor.audit, {
    action: "DELETE",
    resource: "messageTemplate",
    resourceId: id,
    resourceName: before.name ?? "",
    changes: { summary: `Deleted the offer template "${before.name ?? ""}"`, before: { name: before.name, content: before.content } },
    metadata: { kind: "promotional" },
  });
}
