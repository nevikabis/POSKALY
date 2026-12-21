import "server-only";

import { count, eq, inArray } from "drizzle-orm";
import { resolveTimeZone } from "@/lib/dates/business-time";
import { isEmailDeliveryConfigured } from "@/lib/email/email";
import { formatCurrency } from "@/lib/intl/money";
import { isValidId } from "@/lib/ids";
import { couponChoices, couponFieldsUsed, type CouponChoice } from "@/lib/marketing/campaign-coupons";
import type { MessageChannel } from "@/lib/marketing/marketing-values";
import type { CouponTemplateField } from "@/lib/marketing/template-catalog";
import { defaultOptOutLine, smsCarrierOf } from "@/lib/marketing/campaigns";
import { offerTextsLeftToday } from "@/lib/marketing/campaign-send";
import type { SegmentRules } from "@/lib/marketing/segment-rules";
import { buildSegmentWhere, listSegments, type SegmentViewer } from "@/lib/marketing/segments";
import { smsOptOutLine, withOptOutLine } from "@/lib/marketing/send-limits";
import { commonTemplateValues, listTemplates, renderTemplateWith, templateLocales, type LoadedTemplate } from "@/lib/marketing/templates";
import { notificationTranslator } from "@/lib/notifications/notification-text";
import { partyDefaultsFrom } from "@/lib/parties/party-settings";
import { getDb } from "@/lib/pg/client";
import { users } from "@/lib/pg/schema/identity";
import { customers } from "@/lib/pg/schema/parties";
import { normalizeLoyaltySettings } from "@/lib/settings/sections/loyalty";
import { normalizeMarketingSettings, type MarketingSettings } from "@/lib/settings/sections/marketing";
import { getSettings } from "@/lib/settings/settings-store";
import type { ISettingsData } from "@/lib/settings/settings-types";
import { buildNotificationSmsBody, measureSmsText, smsStoreName, type SmsTextMeasure } from "@/lib/sms/sms-text";
import { isSmsReady } from "@/lib/sms/sms-verification";

/**
 * What the campaign wizard (docs/CRM_PLAN.md §4.6, Phase 3B) needs before its
 * first step: the offer templates with a sample of what each sends (the SMS
 * as it goes, with the business's name and the opt-out line, measured for
 * the estimate of step 4), the saved segments, whether SMS and email can go,
 * the quiet hours and the business's clock for step 5's warning, the
 * sender's own phone and email for "Send me a test", and the customers picked
 * on the list.
 */

/** The sample customer every template is worded for: a name of common length. */
const SAMPLE_NAME = "Sumon Ahmed";

/** The most customers the list may hand the wizard at once (a page of it). */
export const MAX_PICKED_FROM_LIST = 500;

export interface WizardTemplate {
  id: string;
  name: string;
  /** The text as a customer in the business's language gets it, and how it is billed; null: no SMS words. */
  sms: { text: string; measure: SmsTextMeasure } | null;
  /** The email's subject and paragraphs, for the sample customer; null: no email words. */
  email: { subject: string; paragraphs: string[]; button: { label: string; url: string } | null } | null;
  /** The coupon blanks its words use, by channel, in any language: left as written above, for step 3 to fill. */
  couponFields?: Record<MessageChannel, CouponTemplateField[]>;
}

export interface WizardOptions {
  templates: WizardTemplate[];
  segments: { id: string; name: string; count: number | null }[];
  channels: {
    sms: { ready: boolean; optOutMissing: boolean; textsLeftToday: number | null };
    email: { ready: boolean };
  };
  quietHours: MarketingSettings["quietHours"];
  frequencyCap: MarketingSettings["frequencyCap"];
  timeZone: string;
  /** Where "Send me a test" goes: the sender's own profile. */
  me: { phone: string | null; email: string | null };
  picked: { id: string; name: string }[];
  /**
   * Step 3's coupons (W4-A): those a message may carry now. `enabled` false:
   * coupons are switched off (Settings → Marketing). A template's words keep
   * their coupon blanks; the wizard fills them with the coupon picked.
   */
  coupons: { enabled: boolean; choices: CouponChoice[] };
}

type WizardSettings = ISettingsData & { marketing?: unknown; loyalty?: unknown };

/** One offer template worded for the sample customer in the business's language. */
export function wizardTemplate(
  template: LoadedTemplate & { name: string },
  context: { settings: WizardSettings; defaultLocale: string; optOutLine: string | null },
): WizardTemplate {
  const { settings, defaultLocale } = context;
  const t = notificationTranslator(defaultLocale);
  const currency = partyDefaultsFrom(settings).currency;
  const loyalty = normalizeLoyaltySettings(settings.loyalty);
  const values = {
    ...commonTemplateValues({ settings, customerName: SAMPLE_NAME }),
    tier: loyalty.enabled ? ([...loyalty.tiers].sort((a, b) => a.threshold - b.threshold)[1]?.name ?? loyalty.tiers[0]?.name ?? "") : "",
    points: "1250",
    store_credit: formatCurrency(300, currency, defaultLocale),
  };
  const rendered = renderTemplateWith({ t, defaultLocale, values, template });
  const words = rendered.sms?.trim() ?? "";
  const smsText = words
    ? buildNotificationSmsBody({
        storeName: smsStoreName(settings.general?.storeName),
        message: context.optOutLine ? withOptOutLine(words, context.optOutLine) : words,
      })
    : "";
  return {
    couponFields: { sms: couponFieldsUsed(template.content, ["sms"]), email: couponFieldsUsed(template.content, ["email"]) },
    id: template.id,
    name: template.name,
    sms: smsText ? { text: smsText, measure: measureSmsText(smsText) } : null,
    email: rendered.emailSubject?.trim()
      ? { subject: rendered.emailSubject, paragraphs: rendered.emailParagraphs ?? [], button: rendered.button ?? null }
      : null,
  };
}

/** Customers picked on the list (`?customers=`): the real, unarchived ones, by name. */
async function pickedCustomers(ids: readonly string[]): Promise<{ id: string; name: string }[]> {
  const valid = [...new Set(ids.filter((id) => isValidId(id)).map((id) => id.toLowerCase()))].slice(0, MAX_PICKED_FROM_LIST);
  if (valid.length === 0) return [];
  const rows = await getDb()
    .select({ id: customers._id, name: customers.name, isActive: customers.isActive })
    .from(customers)
    .where(inArray(customers._id, valid));
  const byId = new Map(rows.filter((row) => row.isActive).map((row) => [row.id, row.name]));
  return valid.filter((id) => byId.has(id)).map((id) => ({ id, name: byId.get(id)! }));
}

export async function campaignWizardOptions(params: { userId: string; viewer: SegmentViewer; pickedIds: readonly string[] }): Promise<WizardOptions> {
  const settings = (await getSettings()) as WizardSettings;
  const marketing = normalizeMarketingSettings(settings.marketing);
  const timeZone = resolveTimeZone(settings.general?.timezone);
  const [templates, segments, [me], picked, coupons] = await Promise.all([
    listTemplates(settings),
    listSegments(params.viewer),
    isValidId(params.userId)
      ? getDb().select({ phone: users.phone, email: users.email }).from(users).where(eq(users.id, params.userId)).limit(1)
      : Promise.resolve([]),
    pickedCustomers(params.pickedIds),
    couponChoices({ settings, currency: partyDefaultsFrom(settings).currency, locale: templateLocales(settings)[0]!, timeZone }),
  ]);
  const defaultLocale = templates.defaultLocale;
  const optOutLine = smsOptOutLine({
    marketing,
    locale: defaultLocale,
    defaultLocale,
    carrier: smsCarrierOf(settings),
    defaultLine: defaultOptOutLine(defaultLocale),
  });
  const smsReady = isSmsReady(settings as Parameters<typeof isSmsReady>[0]);
  return {
    templates: templates.promotional
      .filter((row) => row.isActive)
      .map((row) => wizardTemplate({ id: row.id, name: row.name, content: row.content }, { settings, defaultLocale, optOutLine })),
    segments: segments.filter((segment) => !segment.broken).map((segment) => ({ id: segment.id, name: segment.name, count: segment.count })),
    channels: {
      sms: {
        ready: smsReady,
        optOutMissing: smsReady && !optOutLine,
        textsLeftToday: smsReady && marketing.dailySmsCap > 0 ? await offerTextsLeftToday(marketing, new Date(), timeZone) : null,
      },
      email: { ready: isEmailDeliveryConfigured(settings) },
    },
    quietHours: marketing.quietHours,
    frequencyCap: marketing.frequencyCap,
    timeZone,
    me: { phone: me?.phone?.trim() || null, email: me?.email?.trim() || null },
    picked,
    coupons: { enabled: coupons.enabled, choices: coupons.coupons },
  };
}

/** How many customers each of the wizard's "Who" chips stands for on its own (docs/CRM_PLAN.md §14 U10). */
export interface WizardChipCounts {
  /** Every customer the viewer may send to: what "Every customer" means. */
  total: number;
  tiers: Record<string, number>;
  groups: Record<string, number>;
  tags: Record<string, number>;
  branches: Record<string, number>;
  /** Who agreed to offers on each channel. */
  consent: Record<MessageChannel, number>;
}

/**
 * The numbers beside the wizard's chips, counted once as the page opens:
 * each chip alone, not with the others picked (the live count beside the
 * steps does that). Worked out by the segments' own rules
 * (`buildSegmentWhere`), so archived customers are left out and someone
 * limited to some branches counts their branches' customers only.
 */
export async function wizardChipCounts(params: {
  viewer: SegmentViewer;
  /** Empty while loyalty is off: the wizard shows no tiers then. */
  tiers: readonly string[];
  groupIds: readonly string[];
  tags: readonly string[];
  branchIds: readonly string[];
  branchRule: "boughtAt" | "createdAt";
}): Promise<WizardChipCounts> {
  const settings = (await getSettings()) as WizardSettings;
  const context = { loyalty: settings.loyalty };
  const countOf = async (rules: SegmentRules) => {
    const [row] = await getDb().select({ n: count() }).from(customers).where(buildSegmentWhere(rules, params.viewer, context));
    return Number(row?.n ?? 0);
  };
  const each = async (values: readonly string[], rulesOf: (value: string) => SegmentRules) =>
    Object.fromEntries(await Promise.all(values.map(async (value) => [value, await countOf(rulesOf(value))] as const)));
  const [total, tiers, groups, tags, branches, sms, email] = await Promise.all([
    countOf({}),
    each(params.tiers, (name) => ({ tiers: [name] })),
    each(params.groupIds, (id) => ({ groupIds: [id] })),
    each(params.tags, (tag) => ({ tags: [tag] })),
    each(params.branchIds, (id) => (params.branchRule === "boughtAt" ? { boughtAtLocationIds: [id] } : { createdLocationIds: [id] })),
    countOf({ smsConsent: ["subscribed"] }),
    countOf({ emailConsent: ["subscribed"] }),
  ]);
  return { total, tiers, groups, tags, branches, consent: { sms, email } };
}
