import type { MessageTemplateContent, MessageTemplateText } from "@/lib/pg/schema/marketing";

// The screens read a template's shape from here (components/ never import @/lib/pg).
export type { MessageTemplateContent, MessageTemplateText };
import type { CustomerNoticeKey } from "@/lib/settings/sections/notifications";

/**
 * What a message template may say (docs/CRM_PLAN.md §4.4, P12–P14): the
 * messages posify sends on an event, the fields each one may use, and the
 * rules a template is saved by. Client-safe and runtime-free, so the
 * Templates page checks a template with the same rules the API saves it by;
 * lib/marketing/templates.ts renders them.
 *
 * A template is plain text with `{field}` blanks, as the locale files write
 * theirs. An email is a subject, paragraphs (separated by an empty line) and
 * an optional button (a label and an https link) inside the business's own
 * email frame; never HTML of the owner's.
 */

/**
 * The messages posify sends on an event, in the order the Templates page
 * lists them (P14). A receipt's text is two templates, as it is two texts
 * today: paid in full, and with something still to pay.
 */
export const AUTOMATIC_TEMPLATE_EVENTS = [
  "receipt",
  "receiptWithDue",
  "paymentReceived",
  "dueReminder",
  // CRM 2 P24: a due reminder's firmer and last steps.
  "dueReminderFirm",
  "dueReminderFinal",
  "storeCreditExpiring",
  // CRM 2 P33: points about to run out.
  "pointsExpiring",
  "statement",
  // CRM 2 P46: "how was it?", the day after a sale.
  "feedbackRequest",
] as const;
export type AutomaticTemplateEvent = (typeof AUTOMATIC_TEMPLATE_EVENTS)[number];

export type TemplateChannel = "sms" | "email";
export type TemplateTextField = keyof MessageTemplateText;

/** The fields every message may use. */
export const COMMON_TEMPLATE_FIELDS = ["customer_name", "first_name", "business", "business_phone"] as const;

/** The fields an offer written for one customer may use (P15: no coupon there). */
export const PROMOTIONAL_TEMPLATE_FIELDS = [...COMMON_TEMPLATE_FIELDS, "tier", "points", "store_credit"] as const;

/**
 * A coupon's fields (Phase 5): the code (the shared one, or each person's
 * own), what it takes off, and its last day. Only an offer template has them,
 * and only a campaign or an automation with a coupon fills them.
 */
export const COUPON_TEMPLATE_FIELDS = ["coupon_code", "coupon_value", "coupon_ends"] as const;
export type CouponTemplateField = (typeof COUPON_TEMPLATE_FIELDS)[number];

/** The coupon blanks as words: what a translated sentence that names them is given for them. */
export const COUPON_BLANKS: Record<CouponTemplateField, string> = { coupon_code: "{coupon_code}", coupon_value: "{coupon_value}", coupon_ends: "{coupon_ends}" };

/** The fields an offer template may use: an offer's, and its coupon's. */
export const OFFER_TEMPLATE_FIELDS = [...PROMOTIONAL_TEMPLATE_FIELDS, ...COUPON_TEMPLATE_FIELDS] as const;

/** The coupon fields a text uses. */
export function couponFieldsIn(text: string | null | undefined): CouponTemplateField[] {
  if (!text) return [];
  return templateFieldsIn(text).filter((name): name is CouponTemplateField => (COUPON_TEMPLATE_FIELDS as readonly string[]).includes(name));
}

export interface AutomaticTemplateSpec {
  channels: readonly TemplateChannel[];
  /** The fields this message adds to the common ones. */
  fields: readonly string[];
  /** The Settings → Notifications → Customers row that switches it on, if it has one. */
  notice?: CustomerNoticeKey;
}

// CRM 2 P45: the link to the customer's own page goes with a receipt, a due reminder and a points notice.
export const AUTOMATIC_TEMPLATES: Record<AutomaticTemplateEvent, AutomaticTemplateSpec> = {
  receipt: { channels: ["sms", "email"], fields: ["sale_number", "amount", "due", "portal_link"] },
  receiptWithDue: { channels: ["sms"], fields: ["sale_number", "amount", "due", "portal_link"] },
  paymentReceived: { channels: ["sms", "email"], fields: ["amount", "due", "date"], notice: "paymentReceived" },
  dueReminder: { channels: ["sms", "email"], fields: ["amount", "portal_link"], notice: "dueReminder" },
  dueReminderFirm: { channels: ["sms", "email"], fields: ["amount", "portal_link"], notice: "dueReminder" },
  dueReminderFinal: { channels: ["sms", "email"], fields: ["amount", "portal_link"], notice: "dueReminder" },
  storeCreditExpiring: { channels: ["sms", "email"], fields: ["amount", "date"], notice: "storeCreditExpiring" },
  pointsExpiring: { channels: ["sms", "email"], fields: ["points", "date", "portal_link"], notice: "pointsExpiring" },
  statement: { channels: ["email"], fields: ["from", "to", "due"] },
  // Switched on in Settings → Marketing, not by a customer notice.
  feedbackRequest: { channels: ["sms", "email"], fields: ["sale_number", "feedback_link"] },
};

export function isAutomaticTemplateEvent(value: unknown): value is AutomaticTemplateEvent {
  return typeof value === "string" && (AUTOMATIC_TEMPLATE_EVENTS as readonly string[]).includes(value);
}

/** The template that writes a Settings → Notifications → Customers row's message. */
export function templateEventOfNotice(notice: CustomerNoticeKey): AutomaticTemplateEvent {
  return (AUTOMATIC_TEMPLATE_EVENTS.find((event) => AUTOMATIC_TEMPLATES[event].notice === notice) ?? notice) as AutomaticTemplateEvent;
}

/** Every field a template may use: the common ones and the message's own. */
export function allowedTemplateFields(template: { kind: "automatic"; event: AutomaticTemplateEvent } | { kind: "promotional" }): string[] {
  return template.kind === "promotional"
    ? [...OFFER_TEMPLATE_FIELDS]
    : [...COMMON_TEMPLATE_FIELDS, ...AUTOMATIC_TEMPLATES[template.event].fields];
}

/** The text fields a channel is written in. */
export const CHANNEL_FIELDS: Record<TemplateChannel, readonly TemplateTextField[]> = {
  sms: ["sms"],
  email: ["emailSubject", "emailBody", "buttonLabel", "buttonUrl"],
};

export const TEMPLATE_LIMITS = {
  name: 80,
  sms: 1000,
  emailSubject: 200,
  emailBody: 5000,
  buttonLabel: 40,
  buttonUrl: 500,
  /** A value put into a blank: a name longer than this is cut. */
  value: 100,
  name_value: 40,
} as const;

const BLANK = /\{([^{}]*)\}/g;

/** The `{field}` names a text uses, in order, each once. */
export function templateFieldsIn(text: string): string[] {
  return [...new Set([...text.matchAll(BLANK)].map((match) => match[1]!.trim()))];
}

/**
 * The text with each `{field}` it names replaced by its value. A field with
 * no value is left as written (saving refuses one that is not allowed).
 */
export function fillTemplate(text: string, values: Readonly<Record<string, string>>): string {
  return text.replace(BLANK, (token, name: string) =>
    Object.prototype.hasOwnProperty.call(values, name.trim()) ? values[name.trim()]! : token,
  );
}

/** An email body's paragraphs: separated by an empty line, blank ones dropped. */
export function emailParagraphs(body: string): string[] {
  return body
    .replace(/\r\n?/g, "\n")
    .split(/\n[ \t]*\n/)
    .map((paragraph) => paragraph.trim())
    .filter(Boolean);
}

/** The first word of a name, for `{first_name}`. */
export function firstNameOf(name: string): string {
  return name.trim().split(/\s+/)[0] ?? "";
}

/** A value as it goes into a blank: trimmed, a name cut at 40 characters and anything else at 100. */
export function clipTemplateValue(field: string, value: string): string {
  const max = field === "customer_name" || field === "first_name" ? TEMPLATE_LIMITS.name_value : TEMPLATE_LIMITS.value;
  const text = value.trim();
  return text.length > max ? `${text.slice(0, max - 1)}…` : text;
}

/** A template's text for one language with empty fields left out; null when nothing is left. */
export function cleanTemplateText(text: MessageTemplateText | null | undefined): MessageTemplateText | null {
  if (!text) return null;
  const out: MessageTemplateText = {};
  for (const field of ["sms", "emailSubject", "emailBody", "buttonLabel", "buttonUrl"] as const) {
    const value = typeof text[field] === "string" ? text[field]!.replace(/\r\n?/g, "\n").trim() : "";
    if (value) out[field] = value;
  }
  return Object.keys(out).length > 0 ? out : null;
}

/** A template's content with its empty languages and fields left out. */
export function cleanTemplateContent(content: MessageTemplateContent | null | undefined): MessageTemplateContent {
  const out: MessageTemplateContent = {};
  for (const [locale, text] of Object.entries(content ?? {})) {
    const clean = cleanTemplateText(text);
    if (clean) out[locale] = clean;
  }
  return out;
}

/** Why a template cannot be saved, by `content.<locale>.<field>`: a problem's code and what it needs. */
export type TemplateProblem =
  | { code: "unknown_field"; fields: string[]; allowed: string[] }
  | { code: "too_long"; max: number }
  | { code: "button_url" }
  | { code: "button_label" }
  | { code: "unknown_language" }
  | { code: "channel_not_used" }
  | { code: "needs_default_language"; locale: string }
  | { code: "email_incomplete" }
  | { code: "empty" }
  | { code: "name_required" };

export type TemplateProblems = Record<string, TemplateProblem>;

const HTTPS = /^https:\/\/[^\s/$.?#][^\s]*$/i;

/**
 * What stops a template being saved (P12, P13): a blank no field of this
 * message fills, a text over its length, a button without its https link or
 * its label, a language posify has not got, a channel the message is not sent
 * on. An offer also needs a name and its words in the business's default
 * language. Empty: it can be saved.
 */
export function templateProblems(params: {
  template: { kind: "automatic"; event: AutomaticTemplateEvent } | { kind: "promotional"; name?: string | null };
  content: MessageTemplateContent;
  locales: readonly string[];
  defaultLocale: string;
}): TemplateProblems {
  const problems: TemplateProblems = {};
  const allowed = allowedTemplateFields(params.template);
  const channels: readonly TemplateChannel[] =
    params.template.kind === "automatic" ? AUTOMATIC_TEMPLATES[params.template.event].channels : ["sms", "email"];
  for (const [locale, text] of Object.entries(params.content)) {
    const at = (field: string) => `content.${locale}.${field}`;
    if (!params.locales.includes(locale)) {
      problems[`content.${locale}`] = { code: "unknown_language" };
      continue;
    }
    for (const field of ["sms", "emailSubject", "emailBody", "buttonLabel", "buttonUrl"] as const) {
      const value = text[field];
      if (value === undefined) continue;
      if (!channels.includes(field === "sms" ? "sms" : "email")) {
        problems[at(field)] = { code: "channel_not_used" };
        continue;
      }
      if (value.length > TEMPLATE_LIMITS[field]) {
        problems[at(field)] = { code: "too_long", max: TEMPLATE_LIMITS[field] };
        continue;
      }
      if (field === "buttonUrl") {
        if (!HTTPS.test(value)) problems[at(field)] = { code: "button_url" };
        continue;
      }
      const unknown = templateFieldsIn(value).filter((name) => !allowed.includes(name));
      if (unknown.length > 0) problems[at(field)] = { code: "unknown_field", fields: unknown, allowed };
    }
    if (text.buttonLabel && !text.buttonUrl && !problems[at("buttonUrl")]) problems[at("buttonUrl")] = { code: "button_url" };
    if (text.buttonUrl && !text.buttonLabel && !problems[at("buttonLabel")]) problems[at("buttonLabel")] = { code: "button_label" };
    // An offer's email is whole or not there: a subject with no words, or words with no subject, cannot go.
    if (params.template.kind === "promotional" && Boolean(text.emailSubject) !== Boolean(text.emailBody)) {
      problems[at(text.emailSubject ? "emailBody" : "emailSubject")] ??= { code: "email_incomplete" };
    }
  }
  if (params.template.kind === "promotional") {
    if (!params.template.name?.trim()) problems.name = { code: "name_required" };
    else if (params.template.name.trim().length > TEMPLATE_LIMITS.name) problems.name = { code: "too_long", max: TEMPLATE_LIMITS.name };
    const own = params.content[params.defaultLocale];
    if (Object.keys(params.content).length === 0) problems.content = { code: "empty" };
    else if (!own || (!own.sms && !own.emailSubject)) problems.content = { code: "needs_default_language", locale: params.defaultLocale };
  }
  return problems;
}
