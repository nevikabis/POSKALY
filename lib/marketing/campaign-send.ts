import "server-only";

import { randomUUID } from "node:crypto";
import { and, count, eq, gte, inArray, isNull, lt, lte, ne, notInArray, or } from "drizzle-orm";
import * as z from "zod";
import { isValidLocale } from "@/config/i18n.config";
import { ConflictError, NotFoundError, ValidationError } from "@/lib/api/errors";
import { appBaseUrl } from "@/lib/app-url";
import { audit, createSystemAuditContext, type AuditContext } from "@/lib/audit";
import { businessDay, resolveTimeZone } from "@/lib/dates/business-time";
import { isDemoModeEnabled } from "@/lib/demo-mode";
import { queueEmailWithEvidence } from "@/lib/email/email";
import { brandedEmailHtml } from "@/lib/email/email-layout";
import { formatCurrency } from "@/lib/intl/money";
import { isValidId } from "@/lib/ids";
import { tierView } from "@/lib/loyalty/tier-view";
import { channelAddress, recentOffersSql, skipReasonFor } from "@/lib/marketing/audience";
import {
  campaignCouponOf,
  CampaignCouponSchema,
  couponFieldsUsed,
  couponTemplateValues,
  loadMessageCoupon,
  messageCouponRefusal,
  newPersonalCode,
  recipientCouponCode,
  type MessageCoupon,
} from "@/lib/marketing/campaign-coupons";
import { couponsSwitchedOn } from "@/lib/marketing/coupon-switch";
import {
  assertCampaignSendable,
  defaultOptOutLine,
  fixCampaignAudience,
  recipientStateCounts,
  smsCarrierOf,
} from "@/lib/marketing/campaigns";
import type { CustomerMessageDraft } from "@/lib/marketing/customer-messages";
import { MESSAGE_CHANNELS, type CampaignRecipientStatus, type CampaignSkipReason, type MessageChannel } from "@/lib/marketing/marketing-values";
import {
  businessDayStart,
  firstSendableAt,
  inQuietHours,
  nextDayResumeAt,
  smsOptOutLine,
  withOptOutLine,
} from "@/lib/marketing/send-limits";
import {
  COMMON_TEMPLATE_FIELDS,
  PROMOTIONAL_TEMPLATE_FIELDS,
  TEMPLATE_LIMITS,
  templateFieldsIn,
} from "@/lib/marketing/template-catalog";
import { commonTemplateValues, loadTemplateById, renderTemplateWith, templateLocales, type LoadedTemplate, type RenderedTemplate } from "@/lib/marketing/templates";
import { createUnsubscribeToken } from "@/lib/marketing/unsubscribe-token";
import { dispatchNotification, ownerRecipients } from "@/lib/notifications/dispatch";
import { notificationTranslator, type NotificationTranslator } from "@/lib/notifications/notification-text";
import { partyDefaultsFrom } from "@/lib/parties/party-settings";
import { getDb } from "@/lib/pg/client";
import { emailDeliveries, smsDeliveries, users } from "@/lib/pg/schema/identity";
import { campaignRecipients, campaigns, customerMessages, type MessageTemplateContent } from "@/lib/pg/schema/marketing";
import { customers } from "@/lib/pg/schema/parties";
import { normalizeMarketingSettings, type MarketingSettings } from "@/lib/settings/sections/marketing";
import { getSettings } from "@/lib/settings/settings-store";
import type { ISettingsData } from "@/lib/settings/settings-types";
import { buildNotificationSmsBody, smsStoreName } from "@/lib/sms/sms-text";
import { sendSms } from "@/lib/sms/sms";
import { isSmsReady } from "@/lib/sms/sms-verification";

/**
 * The sending engine (docs/CRM_PLAN.md §4.6, P16–P18, P22): the cron job
 * `marketing-send` runs it every minute (app/api/cron/marketing-send).
 *
 * Each run:
 * 1. Never sends on a demo (P22).
 * 2. Starts the scheduled campaigns that are due, fixing their audience; one
 *    due inside the quiet hours waits for their end.
 * 3. Goes on with the campaigns the daily SMS cap paused, once a new business
 *    day has begun.
 * 4. Gives back recipients a dead run claimed but never sent.
 * 5. Outside the quiet hours, sends at most a batch (100) per channel of each
 *    sending campaign. Each customer is checked again first (archived, said
 *    no since, or the frequency cap reached since), and the daily SMS cap is
 *    counted before every SMS batch: reached, the campaign pauses until the
 *    next day and the Owners are told.
 * 6. A campaign with nobody left waiting is finished.
 *
 * Every message goes through the outboxes (`sendSms`, `queueEmailWithEvidence`)
 * under the dedupe key `campaign:<id>:<customer>:<channel>`: a run that dies
 * halfway and is run again never sends anyone a second one. Nothing is sent
 * when there is nothing to do: a run with no campaign is a few reads.
 */

/** The most messages a run sends per channel of one campaign. */
export const BATCH_SIZE = 100;
/** Messages a batch sends at once. */
const CONCURRENCY = 5;
/** A recipient claimed this long ago and never sent belongs to a run that died. */
const STALE_CLAIM_MS = 10 * 60_000;

export type SendSettings = ISettingsData & { marketing?: unknown; loyalty?: unknown };

export interface MarketingSendSummary {
  demo?: boolean;
  quietHours?: boolean;
  started: number;
  resumed: number;
  paused: number;
  finished: number;
  sent: number;
  skipped: number;
  failed: number;
}

function emptySummary(): MarketingSendSummary {
  return { started: 0, resumed: 0, paused: 0, finished: 0, sent: 0, skipped: 0, failed: 0 };
}

/** The dedupe key of one campaign message: one per campaign, customer and channel. */
export function campaignDedupeKey(campaignId: string, customerId: string, channel: MessageChannel): string {
  return `campaign:${campaignId}:${customerId}:${channel}`;
}

/** An outbox state, as a campaign's recipient row reads it. */
export function recipientStatusOf(outboxStatus: string | null | undefined): CampaignRecipientStatus {
  switch (outboxStatus) {
    case "sent":
      return "sent";
    case "delivered":
      return "delivered";
    case "failed":
    case "undelivered":
    case "cancelled":
    case "unconfigured":
      return "failed";
    default:
      return "queued";
  }
}

// ---------------------------------------------------------------------------
// Wording one offer

/** What an offer reads of its customer. */
export interface OfferCustomer {
  id: string;
  name: string;
  language: string | null;
  phone: string | null;
  email: string | null;
  isActive: boolean;
  smsConsent: CustomerConsent;
  emailConsent: CustomerConsent;
  balanceLoyaltyPoints: number;
  balanceStoreCredit: number;
  loyaltyLifetimePoints: number;
  recentOffers: number;
}
type CustomerConsent = (typeof customers.$inferSelect)["smsConsent"];

export interface Wording {
  settings: SendSettings;
  marketing: MarketingSettings;
  defaultLocale: string;
  carrier: ReturnType<typeof smsCarrierOf>;
  currency: string;
  /** The business's clock: a coupon's last day is read on it. */
  timeZone: string;
}

export function wordingOf(settings: SendSettings): Wording {
  return {
    settings,
    marketing: normalizeMarketingSettings(settings.marketing),
    defaultLocale: templateLocales(settings)[0]!,
    carrier: smsCarrierOf(settings),
    currency: partyDefaultsFrom(settings).currency,
    timeZone: resolveTimeZone(settings.general?.timezone),
  };
}

/** The language a customer reads: theirs, else the business's. */
export function readerLocale(language: string | null | undefined, wording: Wording): string {
  return language && isValidLocale(language) ? language : wording.defaultLocale;
}

/** An offer's blanks for one customer (§4.4: the common ones, the tier, points and store credit). */
export function offerValues(customer: Pick<OfferCustomer, "name" | "balanceLoyaltyPoints" | "balanceStoreCredit" | "loyaltyLifetimePoints">, wording: Wording, locale: string) {
  return {
    ...commonTemplateValues({ settings: wording.settings, customerName: customer.name }),
    tier: tierView(customer.loyaltyLifetimePoints, wording.settings.loyalty)?.name ?? "",
    points: String(customer.balanceLoyaltyPoints ?? 0),
    store_credit: formatCurrency(Number(customer.balanceStoreCredit) || 0, wording.currency, locale),
  };
}

/** A coupon's blanks for one message (`{coupon_code}` is the shared code or theirs). */
export function offerCouponValues(coupon: MessageCoupon, code: string, wording: Wording, locale: string) {
  return couponTemplateValues(coupon, code, { currency: wording.currency, locale, timeZone: wording.timeZone });
}

/**
 * One customer's blanks in an offer with a coupon: the offer's, and the
 * coupon's with their code, made now when each person gets their own.
 */
export async function offerValuesWithCoupon(
  customer: Pick<OfferCustomer, "id" | "name" | "balanceLoyaltyPoints" | "balanceStoreCredit" | "loyaltyLifetimePoints">,
  coupon: MessageCoupon | null,
  campaignId: string,
  wording: Wording,
  locale: string,
): Promise<Record<string, string>> {
  const values = offerValues(customer, wording, locale);
  if (!coupon) return values;
  return { ...values, ...offerCouponValues(coupon, await recipientCouponCode(coupon, campaignId, customer.id), wording, locale) };
}

/** The unsubscribe page and its one-click address for one customer's channel (P17). */
export function unsubscribeLinks(customerId: string, channel: MessageChannel, locale: string): { page: string; oneClick: string } | null {
  const token = createUnsubscribeToken({ customerId, channel });
  if (!token) return null;
  const base = appBaseUrl();
  return { page: `${base}/${locale}/unsubscribe/${token}`, oneClick: `${base}/api/unsubscribe/${token}` };
}

/** The headers that let a mail client offer "Unsubscribe" itself, in one click (RFC 8058). */
export function unsubscribeHeaders(oneClick: string): Record<string, string> {
  return { "List-Unsubscribe": `<${oneClick}>`, "List-Unsubscribe-Post": "List-Unsubscribe=One-Click" };
}

/** An offer text as it goes: the business's name, the words, the opt-out line (P18). Null: no line can be added. */
export function offerSmsBody(rendered: RenderedTemplate, wording: Wording, locale: string): string | null {
  if (!rendered.sms?.trim()) return null;
  const line = smsOptOutLine({
    marketing: wording.marketing,
    locale,
    defaultLocale: wording.defaultLocale,
    carrier: wording.carrier,
    defaultLine: defaultOptOutLine(locale),
  });
  if (!line) return null;
  return buildNotificationSmsBody({ storeName: smsStoreName(wording.settings.general?.storeName), message: withOptOutLine(rendered.sms, line) });
}

/** An offer email's HTML, with its unsubscribe line under the footer (P17). */
export function offerEmailHtml(params: {
  rendered: RenderedTemplate;
  wording: Wording;
  t: NotificationTranslator;
  unsubscribeUrl: string | null;
  /** A service message: no unsubscribe line (it is not an offer). */
  service?: boolean;
}): string {
  const { rendered, t } = params;
  return brandedEmailHtml({
    settings: params.wording.settings,
    t,
    title: rendered.emailSubject ?? "",
    paragraphs: rendered.emailParagraphs ?? [],
    action: rendered.button ?? null,
    unsubscribe:
      !params.service && params.unsubscribeUrl
        ? {
            text: t("unsubscribe.email.footer", "You get these offers because you agreed to them."),
            label: t("unsubscribe.email.link", "Unsubscribe"),
            url: params.unsubscribeUrl,
          }
        : null,
  });
}

// ---------------------------------------------------------------------------
// The daily SMS cap (P16c)

/** Offer texts queued today, across the business (failed ones cost nothing and do not count). */
export async function offerTextsToday(now: Date, timeZone: string): Promise<number> {
  const [row] = await getDb()
    .select({ n: count() })
    .from(customerMessages)
    .where(
      and(
        eq(customerMessages.kind, "promotional"),
        eq(customerMessages.channel, "sms"),
        gte(customerMessages.createdAt, businessDayStart(now, timeZone)),
        notInArray(customerMessages.status, ["failed", "cancelled"]),
      ),
    );
  return Number(row?.n ?? 0);
}

/** How many more offer texts may go today; Infinity with no cap. */
export async function offerTextsLeftToday(marketing: MarketingSettings, now: Date, timeZone: string): Promise<number> {
  if (marketing.dailySmsCap <= 0) return Number.POSITIVE_INFINITY;
  return Math.max(0, marketing.dailySmsCap - (await offerTextsToday(now, timeZone)));
}

// ---------------------------------------------------------------------------
// The engine

interface CampaignRow {
  _id: string;
  name: string;
  templateId: string | null;
  contentSnapshot: MessageTemplateContent | null;
  /** The coupon its words carry, as it stands at this batch. */
  coupon: MessageCoupon | null;
}

export async function loadOfferCustomers(ids: string[], since: Date, campaignId: string | null): Promise<Map<string, OfferCustomer>> {
  if (ids.length === 0) return new Map();
  const rows = await getDb()
    .select({
      id: customers._id,
      name: customers.name,
      language: customers.language,
      phone: customers.phone,
      email: customers.email,
      isActive: customers.isActive,
      smsConsent: customers.smsConsent,
      emailConsent: customers.emailConsent,
      balanceLoyaltyPoints: customers.balanceLoyaltyPoints,
      balanceStoreCredit: customers.balanceStoreCredit,
      loyaltyLifetimePoints: customers.loyaltyLifetimePoints,
      recentOffers: recentOffersSql(since, campaignId),
    })
    .from(customers)
    .where(inArray(customers._id, ids));
  return new Map(rows.map((row) => [row.id, { ...row, recentOffers: Number(row.recentOffers) || 0, balanceStoreCredit: Number(row.balanceStoreCredit) || 0 }]));
}

/** Why a claimed recipient may not be sent after all: archived, said no since, or reached the cap since. */
function skipNow(customer: OfferCustomer | undefined, channel: MessageChannel, to: string | null, marketing: MarketingSettings): CampaignSkipReason | null {
  if (!customer || !customer.isActive) return "no_consent";
  return skipReasonFor({
    to,
    consent: channel === "sms" ? customer.smsConsent : customer.emailConsent,
    recentOffers: customer.recentOffers,
    frequencyCap: marketing.frequencyCap,
  });
}

/** The outbox row a dedupe key queued: its history row and its state. */
export async function outboxRowOf(
  channel: MessageChannel,
  dedupeKey: string,
): Promise<{ customerMessageId: string | null; status: string; errorCode: string | null } | null> {
  if (channel === "sms") {
    const [row] = await getDb()
      .select({ customerMessageId: smsDeliveries.customerMessageId, status: smsDeliveries.status, errorCode: smsDeliveries.errorCode })
      .from(smsDeliveries)
      .where(eq(smsDeliveries.dedupeKey, dedupeKey))
      .limit(1);
    return row ?? null;
  }
  const [row] = await getDb()
    .select({ customerMessageId: emailDeliveries.customerMessageId, status: emailDeliveries.status })
    .from(emailDeliveries)
    .where(eq(emailDeliveries.dedupeKey, dedupeKey))
    .limit(1);
  return row ? { ...row, errorCode: null } : null;
}

async function setRecipient(
  campaignId: string,
  customerId: string,
  channel: MessageChannel,
  values: { status: CampaignRecipientStatus; skipReason?: CampaignSkipReason | null; customerMessageId?: string | null },
  /** After a send: a row the outbox skipped meanwhile (a STOP reply, lib/marketing/consent-signals.ts) keeps its reason. */
  options: { keepSkipped?: boolean } = {},
) {
  await getDb()
    .update(campaignRecipients)
    .set({
      status: values.status,
      skipReason: values.status === "skipped" ? (values.skipReason ?? "no_consent") : null,
      ...(values.customerMessageId !== undefined ? { customerMessageId: values.customerMessageId } : {}),
      updatedAt: new Date(),
    })
    .where(
      and(
        eq(campaignRecipients.campaignId, campaignId),
        eq(campaignRecipients.customerId, customerId),
        eq(campaignRecipients.channel, channel),
        options.keepSkipped ? ne(campaignRecipients.status, "skipped") : undefined,
      ),
    );
}

/** Sends one campaign message, then records on its recipient row where it stands. */
async function sendOne(
  campaign: CampaignRow,
  recipient: { customerId: string; to: string | null },
  channel: MessageChannel,
  customer: OfferCustomer | undefined,
  wording: Wording,
): Promise<CampaignRecipientStatus> {
  const skip = skipNow(customer, channel, recipient.to, wording.marketing);
  if (skip || !customer || !recipient.to) {
    await setRecipient(campaign._id, recipient.customerId, channel, { status: "skipped", skipReason: skip ?? "no_address" });
    return "skipped";
  }
  const locale = readerLocale(customer.language, wording);
  const t = notificationTranslator(locale);
  const template: LoadedTemplate | null = campaign.contentSnapshot ? { id: campaign.templateId ?? "", content: campaign.contentSnapshot } : null;
  const values = await offerValuesWithCoupon(customer, campaign.coupon, campaign._id, wording, locale);
  const rendered = renderTemplateWith({ t, defaultLocale: wording.defaultLocale, values, template });
  const dedupeKey = campaignDedupeKey(campaign._id, customer.id, channel);
  const draft: CustomerMessageDraft = {
    customerId: customer.id,
    kind: "promotional",
    campaignId: campaign._id,
    templateId: campaign.templateId,
  };

  let outcome: string;
  if (channel === "sms") {
    const body = offerSmsBody(rendered, wording, locale);
    if (!body) {
      await setRecipient(campaign._id, customer.id, channel, { status: "failed" });
      return "failed";
    }
    const result = await sendSms({ to: recipient.to, body, category: "marketing", dedupeKey, settings: wording.settings, customerMessage: draft });
    outcome = result.status === "retrying" ? "queued" : result.status;
  } else {
    if (!rendered.emailSubject?.trim() || !(rendered.emailParagraphs ?? []).length) {
      await setRecipient(campaign._id, customer.id, channel, { status: "failed" });
      return "failed";
    }
    const links = unsubscribeLinks(customer.id, "email", locale);
    const result = await queueEmailWithEvidence({
      to: recipient.to,
      subject: rendered.emailSubject,
      html: offerEmailHtml({ rendered, wording, t, unsubscribeUrl: links?.page ?? null }),
      category: "marketing",
      dedupeKey,
      settings: wording.settings,
      ...(links ? { headers: unsubscribeHeaders(links.oneClick) } : {}),
      customerMessage: draft,
    });
    outcome = result.status;
  }
  // The outbox row is the truth: a repeat (a run that died) reads the first one's.
  const row = await outboxRowOf(channel, dedupeKey);
  // Twilio 21610: they had replied STOP. The outbox made their consent `unsubscribed`; the row says why.
  if (row?.errorCode === "21610") {
    await setRecipient(campaign._id, customer.id, channel, { status: "skipped", skipReason: "unsubscribed", customerMessageId: row.customerMessageId });
    return "skipped";
  }
  const status = row ? recipientStatusOf(row.status) : recipientStatusOf(outcome === "duplicate" ? "queued" : outcome);
  await setRecipient(campaign._id, customer.id, channel, { status, customerMessageId: row?.customerMessageId ?? null }, { keepSkipped: true });
  return status;
}

/** Runs `work` over `items`, a few at a time. */
async function inPool<T, R>(items: readonly T[], work: (item: T) => Promise<R>): Promise<R[]> {
  const results: R[] = new Array(items.length);
  let next = 0;
  const lanes = Array.from({ length: Math.min(CONCURRENCY, items.length) }, async () => {
    while (next < items.length) {
      const index = next++;
      results[index] = await work(items[index]!);
    }
  });
  await Promise.all(lanes);
  return results;
}

/** Claims up to `limit` waiting recipients of one channel (rows another run holds are passed over). */
async function claimRecipients(campaignId: string, channel: MessageChannel, limit: number, now: Date) {
  if (limit <= 0) return [];
  // Picked, then moved, in one transaction: an `IN (select … limit … skip locked)`
  // inside the update may be run again by the planner and take more than `limit`.
  return getDb().transaction(async (tx) => {
    const waiting = await tx
      .select({ customerId: campaignRecipients.customerId })
      .from(campaignRecipients)
      .where(and(eq(campaignRecipients.campaignId, campaignId), eq(campaignRecipients.channel, channel), eq(campaignRecipients.status, "pending")))
      .orderBy(campaignRecipients.customerId)
      .limit(limit)
      .for("update", { skipLocked: true });
    if (waiting.length === 0) return [];
    return tx
      .update(campaignRecipients)
      .set({ status: "queued", queuedAt: now, updatedAt: now })
      .where(
        and(
          eq(campaignRecipients.campaignId, campaignId),
          eq(campaignRecipients.channel, channel),
          inArray(
            campaignRecipients.customerId,
            waiting.map((row) => row.customerId),
          ),
        ),
      )
      .returning({ customerId: campaignRecipients.customerId, to: campaignRecipients.to });
  });
}

async function hasWaiting(campaignId: string, channel?: MessageChannel): Promise<boolean> {
  const [row] = await getDb()
    .select({ customerId: campaignRecipients.customerId })
    .from(campaignRecipients)
    .where(and(eq(campaignRecipients.campaignId, campaignId), eq(campaignRecipients.status, "pending"), channel ? eq(campaignRecipients.channel, channel) : undefined))
    .limit(1);
  return row !== undefined;
}

/**
 * Whether anyone is still to be sent: waiting, or claimed by a run (this one or
 * another, overlapping one) that has not handed their message to an outbox yet.
 * Finishing on "nobody waiting" alone let one run mark the campaign sent while
 * another still held claimed recipients; had that run then died, its claims
 * stayed queued under a finished campaign and nobody sent them.
 */
async function hasUnsent(campaignId: string): Promise<boolean> {
  const [row] = await getDb()
    .select({ customerId: campaignRecipients.customerId })
    .from(campaignRecipients)
    .where(
      and(
        eq(campaignRecipients.campaignId, campaignId),
        or(eq(campaignRecipients.status, "pending"), and(eq(campaignRecipients.status, "queued"), isNull(campaignRecipients.customerMessageId))),
      ),
    )
    .limit(1);
  return row !== undefined;
}

/** The daily SMS cap was reached: the campaign waits for the next day, and the Owners are told (P16c). */
async function pauseForDailyCap(campaign: CampaignRow, wording: Wording, now: Date, timeZone: string): Promise<boolean> {
  const [paused] = await getDb()
    .update(campaigns)
    .set({ status: "paused", pausedReason: "daily_cap", updatedAt: now })
    .where(and(eq(campaigns._id, campaign._id), eq(campaigns.status, "sending")))
    .returning({ _id: campaigns._id });
  if (!paused) return false;
  const resumeAt = nextDayResumeAt(now, timeZone, wording.marketing.quietHours);
  await audit(createSystemAuditContext(), {
    action: "STATUS_CHANGE",
    resource: "campaign",
    resourceId: campaign._id,
    resourceName: campaign.name,
    changes: {
      summary: `Paused the campaign "${campaign.name}": today's limit of ${wording.marketing.dailySmsCap} offer texts was reached`,
      after: { status: "paused", pausedReason: "daily_cap", resumeAt: resumeAt.toISOString() },
    },
  });
  try {
    await dispatchNotification({
      type: "system",
      recipients: await ownerRecipients(),
      link: `/marketing/campaigns/${campaign._id}`,
      dedupeKey: `campaign-daily-cap:${campaign._id}:${businessDay(now, timeZone)}`,
      data: { campaignId: campaign._id, cap: wording.marketing.dailySmsCap },
      render: (t) => ({
        title: t("marketing.campaigns.notice.dailyCapTitle", "A campaign paused: today's SMS limit reached"),
        message: t(
          "marketing.campaigns.notice.dailyCapMessage",
          "\"{name}\" reached the limit of {cap} offer texts a day (Settings → Marketing). It goes on by itself tomorrow at {time}.",
          {
            name: campaign.name,
            cap: wording.marketing.dailySmsCap,
            time: new Intl.DateTimeFormat(t.locale, { timeStyle: "short", timeZone }).format(resumeAt),
          },
        ),
      }),
    });
  } catch (error) {
    console.error("the daily SMS cap notice could not be sent:", error);
  }
  return true;
}

/**
 * The campaign's coupon can no longer be used (switched off, ended, used up,
 * coupons switched off): it pauses, so nobody is sent a code that does not
 * work, and the Owners are told. Resumed by hand once the coupon is fixed.
 */
async function pauseForCoupon(campaign: CampaignRow, reason: string, now: Date): Promise<boolean> {
  const [paused] = await getDb()
    .update(campaigns)
    .set({ status: "paused", pausedReason: "coupon", updatedAt: now })
    .where(and(eq(campaigns._id, campaign._id), eq(campaigns.status, "sending")))
    .returning({ _id: campaigns._id });
  if (!paused) return false;
  await audit(createSystemAuditContext(), {
    action: "STATUS_CHANGE",
    resource: "campaign",
    resourceId: campaign._id,
    resourceName: campaign.name,
    changes: { summary: `Paused the campaign "${campaign.name}": ${reason}`, after: { status: "paused", pausedReason: "coupon" } },
  });
  try {
    await dispatchNotification({
      type: "system",
      recipients: await ownerRecipients(),
      link: `/marketing/campaigns/${campaign._id}`,
      dedupeKey: `campaign-coupon:${campaign._id}:${now.toISOString().slice(0, 13)}`,
      data: { campaignId: campaign._id },
      render: (t) => ({
        title: t("marketing.couponMessages.notice.pausedTitle", "A campaign paused: its coupon cannot be used"),
        message: t(
          "marketing.couponMessages.notice.pausedMessage",
          "\"{name}\" stopped because its coupon is switched off, has ended or is used up. Fix the coupon in Marketing → Coupons, then resume the campaign.",
          { name: campaign.name },
        ),
      }),
    });
  } catch (error) {
    console.error("the campaign coupon notice could not be sent:", error);
  }
  return true;
}

/** Finishes a campaign nobody is left to send to, with its counts. */
async function finishIfDone(campaign: CampaignRow, now: Date): Promise<boolean> {
  if (await hasUnsent(campaign._id)) {
    await getDb().update(campaigns).set({ counts: await recipientStateCounts(campaign._id) }).where(eq(campaigns._id, campaign._id));
    return false;
  }
  const counts = await recipientStateCounts(campaign._id);
  const [done] = await getDb()
    .update(campaigns)
    .set({ status: "sent", finishedAt: now, counts, updatedAt: now })
    .where(and(eq(campaigns._id, campaign._id), eq(campaigns.status, "sending")))
    .returning({ _id: campaigns._id });
  if (!done) return false;
  await audit(createSystemAuditContext(), {
    action: "STATUS_CHANGE",
    resource: "campaign",
    resourceId: campaign._id,
    resourceName: campaign.name,
    changes: { summary: `Finished the campaign "${campaign.name}"`, after: { status: "sent", counts } },
  });
  return true;
}

/**
 * One batch of one sending campaign: up to `BATCH_SIZE` emails and as many
 * texts as the daily cap still allows. Nothing inside the quiet hours.
 */
export async function sendCampaignBatch(campaignId: string, now: Date = new Date(), loaded?: { settings: SendSettings }): Promise<MarketingSendSummary> {
  const summary = emptySummary();
  if (isDemoModeEnabled()) return { ...summary, demo: true };
  const settings = loaded?.settings ?? ((await getSettings()) as SendSettings);
  const wording = wordingOf(settings);
  const timeZone = resolveTimeZone(settings.general?.timezone);
  if (inQuietHours(now, timeZone, wording.marketing.quietHours)) return { ...summary, quietHours: true };
  const [row] = await getDb()
    .select({
      _id: campaigns._id,
      name: campaigns.name,
      templateId: campaigns.templateId,
      contentSnapshot: campaigns.contentSnapshot,
      channels: campaigns.channels,
      audience: campaigns.audience,
    })
    .from(campaigns)
    .where(and(eq(campaigns._id, campaignId), eq(campaigns.kind, "one_off"), eq(campaigns.status, "sending")))
    .limit(1);
  if (!row) return summary;
  const choice = campaignCouponOf(row.audience);
  const campaign: CampaignRow = { ...row, coupon: choice ? await loadMessageCoupon(choice, now) : null };
  if (choice) {
    const refusal = messageCouponRefusal(campaign.coupon, await couponsSwitchedOn(settings));
    if (refusal) {
      if (await pauseForCoupon(campaign, refusal.message, now)) summary.paused += 1;
      return summary;
    }
  }
  const since = new Date(now.getTime() - wording.marketing.frequencyCap.days * 86_400_000);

  for (const channel of MESSAGE_CHANNELS) {
    let limit = BATCH_SIZE;
    if (channel === "sms") {
      const left = await offerTextsLeftToday(wording.marketing, now, timeZone);
      if (left <= 0) {
        if (await hasWaiting(campaign._id, "sms")) {
          if (await pauseForDailyCap(campaign, wording, now, timeZone)) summary.paused += 1;
          return summary;
        }
        continue;
      }
      limit = Math.min(limit, left);
    }
    const claimed = await claimRecipients(campaign._id, channel, limit, now);
    if (claimed.length === 0) continue;
    const people = await loadOfferCustomers(claimed.map((row) => row.customerId), since, campaign._id);
    const results = await inPool(claimed, (row) =>
      sendOne(campaign, row, channel, people.get(row.customerId), wording).catch(async (error) => {
        console.error(`campaign ${campaign._id} could not send to ${row.customerId}:`, error);
        // Back to waiting: the dedupe key keeps the next try from sending twice.
        await setRecipient(campaign._id, row.customerId, channel, { status: "pending" }).catch(() => undefined);
        return "pending" as const;
      }),
    );
    for (const status of results) {
      if (status === "skipped") summary.skipped += 1;
      else if (status === "failed") summary.failed += 1;
      else if (status !== "pending") summary.sent += 1;
    }
  }
  if (await finishIfDone(campaign, now)) summary.finished += 1;
  return summary;
}

/**
 * Gives back recipients a run claimed and died on before it sent them (their dedupe key keeps them single).
 * A campaign already marked sent while such claims were left (before `hasUnsent`) goes back to sending,
 * so the next batches reach them.
 */
async function releaseStaleClaims(now: Date): Promise<void> {
  const released = await getDb()
    .update(campaignRecipients)
    .set({ status: "pending", updatedAt: now })
    .where(
      and(
        eq(campaignRecipients.status, "queued"),
        isNull(campaignRecipients.customerMessageId),
        lt(campaignRecipients.queuedAt, new Date(now.getTime() - STALE_CLAIM_MS)),
        inArray(
          campaignRecipients.campaignId,
          getDb()
            .select({ id: campaigns._id })
            .from(campaigns)
            .where(and(eq(campaigns.kind, "one_off"), inArray(campaigns.status, ["sending", "sent"]))),
        ),
      ),
    )
    .returning({ campaignId: campaignRecipients.campaignId });
  const campaignIds = [...new Set(released.map((row) => row.campaignId))];
  if (campaignIds.length === 0) return;
  const reopened = await getDb()
    .update(campaigns)
    .set({ status: "sending", finishedAt: null, updatedAt: now })
    .where(and(inArray(campaigns._id, campaignIds), eq(campaigns.status, "sent")))
    .returning({ _id: campaigns._id, name: campaigns.name });
  for (const campaign of reopened) {
    const count = released.filter((row) => row.campaignId === campaign._id).length;
    await audit(createSystemAuditContext(), {
      action: "STATUS_CHANGE",
      resource: "campaign",
      resourceId: campaign._id,
      resourceName: campaign.name,
      changes: { summary: `Went on with the campaign "${campaign.name}": ${count} recipient(s) were never sent`, after: { status: "sending" } },
    });
  }
}

/** The cron's run (see the top of this file). */
export async function runMarketingSend(now: Date = new Date()): Promise<MarketingSendSummary> {
  const summary = emptySummary();
  // P22: a demo shows campaigns, it never sends one.
  if (isDemoModeEnabled()) return { ...summary, demo: true };
  const settings = (await getSettings()) as SendSettings;
  const marketing = normalizeMarketingSettings(settings.marketing);
  const timeZone = resolveTimeZone(settings.general?.timezone);
  const system = createSystemAuditContext();

  // Paused by the daily cap on an earlier business day: on again (nothing goes before the quiet hours end).
  const resumed = await getDb()
    .update(campaigns)
    .set({ status: "sending", pausedReason: null, updatedAt: now })
    .where(
      and(
        eq(campaigns.kind, "one_off"),
        eq(campaigns.status, "paused"),
        eq(campaigns.pausedReason, "daily_cap"),
        lt(campaigns.updatedAt, businessDayStart(now, timeZone)),
      ),
    )
    .returning({ _id: campaigns._id, name: campaigns.name });
  for (const row of resumed) {
    summary.resumed += 1;
    await audit(system, {
      action: "STATUS_CHANGE",
      resource: "campaign",
      resourceId: row._id,
      resourceName: row.name,
      changes: { summary: `Went on with the campaign "${row.name}" on a new day`, after: { status: "sending" } },
    });
  }

  const quiet = inQuietHours(now, timeZone, marketing.quietHours);
  const due = await getDb()
    .select({ _id: campaigns._id, name: campaigns.name })
    .from(campaigns)
    .where(and(eq(campaigns.kind, "one_off"), eq(campaigns.status, "scheduled"), lte(campaigns.scheduledAt, now)));
  for (const row of due) {
    if (quiet) continue;
    try {
      if (await fixCampaignAudience(row._id, system, now)) summary.started += 1;
    } catch (error) {
      // It cannot go as it stands (SMS switched off, the template archived): back to a draft, and said why.
      console.error(`campaign ${row._id} could not start:`, error);
      await getDb().update(campaigns).set({ status: "draft", updatedAt: now }).where(and(eq(campaigns._id, row._id), eq(campaigns.status, "scheduled")));
      await audit(system, {
        action: "STATUS_CHANGE",
        resource: "campaign",
        resourceId: row._id,
        resourceName: row.name,
        success: false,
        errorMessage: error instanceof Error ? error.message : String(error),
        changes: { summary: `The campaign "${row.name}" could not start at its time and went back to a draft`, after: { status: "draft" } },
      });
    }
  }

  await releaseStaleClaims(now);
  if (quiet) return { ...summary, quietHours: true };

  // An automation's campaign row is never sent from here: lib/marketing/automations.ts sends its messages.
  const sending = await getDb()
    .select({ _id: campaigns._id })
    .from(campaigns)
    .where(and(eq(campaigns.kind, "one_off"), eq(campaigns.status, "sending")));
  for (const row of sending) {
    const batch = await sendCampaignBatch(row._id, now, { settings });
    summary.paused += batch.paused;
    summary.finished += batch.finished;
    summary.sent += batch.sent;
    summary.skipped += batch.skipped;
    summary.failed += batch.failed;
  }
  return summary;
}

// ---------------------------------------------------------------------------
// One customer (P15) and the test to oneself (P16e)

export const SingleMessageBodySchema = z
  .object({
    customerId: z.string().regex(/^[0-9a-f]{24}$/i, "Not a valid id").transform((value) => value.toLowerCase()),
    /** `service`: about their own purchase or account, no consent needed; `promotional`: an offer. */
    kind: z.enum(["service", "promotional"]),
    channels: z
      .array(z.enum(MESSAGE_CHANNELS))
      .min(1, "Choose SMS, email or both")
      .transform((channels) => MESSAGE_CHANNELS.filter((channel) => channels.includes(channel))),
    /** An offer template (promotional only); else the words below. */
    templateId: z.string().regex(/^[0-9a-f]{24}$/i).transform((value) => value.toLowerCase()).optional(),
    sms: z.string().trim().max(TEMPLATE_LIMITS.sms).optional(),
    emailSubject: z.string().trim().max(TEMPLATE_LIMITS.emailSubject).optional(),
    emailBody: z.string().trim().max(TEMPLATE_LIMITS.emailBody).optional(),
  })
  .superRefine((body, context) => {
    if (body.kind === "service" && body.templateId) {
      context.addIssue({ code: "custom", path: ["templateId"], message: "An offer template is for an offer, not a service message" });
    }
    if (body.templateId) return;
    const allowed: readonly string[] = body.kind === "promotional" ? PROMOTIONAL_TEMPLATE_FIELDS : COMMON_TEMPLATE_FIELDS;
    const words = { sms: body.sms, emailSubject: body.emailSubject, emailBody: body.emailBody };
    if (body.channels.includes("sms") && !body.sms) context.addIssue({ code: "custom", path: ["sms"], message: "Write the text" });
    if (body.channels.includes("email") && !(body.emailSubject && body.emailBody)) {
      context.addIssue({ code: "custom", path: [body.emailSubject ? "emailBody" : "emailSubject"], message: "An email needs both a subject and its words" });
    }
    for (const [field, text] of Object.entries(words)) {
      const unknown = text ? templateFieldsIn(text).filter((name) => !allowed.includes(name)) : [];
      if (unknown.length > 0) {
        context.addIssue({
          code: "custom",
          path: [field],
          message: `Unknown blank ${unknown.map((name) => `{${name}}`).join(", ")}. You can use: ${allowed.map((name) => `{${name}}`).join(" ")}`,
        });
      }
    }
  });
export type SingleMessageBody = z.infer<typeof SingleMessageBodySchema>;

export interface SingleMessageResult {
  channel: MessageChannel;
  status: CampaignRecipientStatus | "refused";
  to: string | null;
  reason?: string;
}

function conflict(message: string, code: string): ConflictError {
  const error = new ConflictError(message);
  error.code = code;
  return error;
}

/** The words of a message written in the dialog, as a one-language template. */
function writtenTemplate(body: SingleMessageBody, locale: string): LoadedTemplate {
  return { id: "", content: { [locale]: { sms: body.sms, emailSubject: body.emailSubject, emailBody: body.emailBody } } };
}

/**
 * Sends one customer a message from their page (P15). A service message
 * needs no consent and carries no unsubscribe line; an offer goes only to a
 * channel they agreed on and obeys the quiet hours, the frequency cap and the
 * daily SMS cap, refused with a 409 that says which.
 */
export async function sendCustomerMessage(
  body: SingleMessageBody,
  actor: { userId: string; audit: AuditContext },
  now: Date = new Date(),
): Promise<SingleMessageResult[]> {
  const settings = (await getSettings()) as SendSettings;
  const wording = wordingOf(settings);
  const timeZone = resolveTimeZone(settings.general?.timezone);
  const offer = body.kind === "promotional";
  const since = new Date(now.getTime() - wording.marketing.frequencyCap.days * 86_400_000);
  const customer = (await loadOfferCustomers([body.customerId], since, null)).get(body.customerId);
  if (!customer) throw new NotFoundError("Customer");

  let template: LoadedTemplate | null;
  if (body.templateId) {
    template = await loadTemplateById(body.templateId);
    if (!template) throw new ValidationError({ templateId: ["Choose one of your offer templates"] });
    // A coupon goes with a campaign or an automation, which choose it; one customer's offer has none to fill it with.
    const couponFields = couponFieldsUsed(template.content, body.channels);
    if (couponFields.length > 0) {
      throw new ValidationError({
        templateId: [`This offer's words use ${couponFields.map((name) => `{${name}}`).join(", ")}: send it as a campaign, where you choose its coupon`],
      });
    }
  } else {
    template = writtenTemplate(body, readerLocale(customer.language, wording));
  }

  if (offer) {
    if (!customer.isActive) throw conflict("This customer is archived: offers do not go to them.", "CUSTOMER_ARCHIVED");
    if (inQuietHours(now, timeZone, wording.marketing.quietHours)) {
      const at = firstSendableAt(now, timeZone, wording.marketing.quietHours);
      throw conflict(`Offers do not go out in the quiet hours (Settings → Marketing). Send it after ${at.toISOString()}.`, "QUIET_HOURS");
    }
  }
  if (body.channels.includes("sms") && !isSmsReady(settings as Parameters<typeof isSmsReady>[0])) {
    throw conflict("Text messages are not set up: switch SMS on and send a test from Settings → SMS first.", "SMS_NOT_READY");
  }

  const locale = readerLocale(customer.language, wording);
  const t = notificationTranslator(locale);
  const values = offer ? offerValues(customer, wording, locale) : commonTemplateValues({ settings, customerName: customer.name });
  const rendered = renderTemplateWith({ t, defaultLocale: wording.defaultLocale, values, template });
  const { defaultCountry } = partyDefaultsFrom(settings);
  const results: SingleMessageResult[] = [];
  const key = randomUUID();

  for (const channel of body.channels) {
    const to = channelAddress(channel, customer, defaultCountry);
    if (offer) {
      const skip = skipReasonFor({
        to,
        consent: channel === "sms" ? customer.smsConsent : customer.emailConsent,
        recentOffers: customer.recentOffers,
        frequencyCap: wording.marketing.frequencyCap,
      });
      if (skip) {
        results.push({ channel, status: "refused", to, reason: skip });
        continue;
      }
      if (channel === "sms" && (await offerTextsLeftToday(wording.marketing, now, timeZone)) <= 0) {
        results.push({ channel, status: "refused", to, reason: "daily_cap" });
        continue;
      }
    } else if (!to) {
      results.push({ channel, status: "refused", to, reason: "no_address" });
      continue;
    }
    const dedupeKey = `message:${key}:${channel}`;
    const draft: CustomerMessageDraft = {
      customerId: customer.id,
      kind: offer ? "promotional" : "service",
      templateId: body.templateId ?? null,
      sentBy: isValidId(actor.userId) ? actor.userId.toLowerCase() : null,
    };
    if (channel === "sms") {
      const text = offer
        ? offerSmsBody(rendered, wording, locale)
        : rendered.sms?.trim()
          ? buildNotificationSmsBody({ storeName: smsStoreName(settings.general?.storeName), message: rendered.sms })
          : null;
      if (!text) {
        results.push({ channel, status: "refused", to, reason: offer ? "no_opt_out_line" : "no_text" });
        continue;
      }
      await sendSms({ to: to!, body: text, category: offer ? "marketing" : "customer_message", dedupeKey, settings, customerMessage: draft });
    } else {
      if (!rendered.emailSubject?.trim()) {
        results.push({ channel, status: "refused", to, reason: "no_text" });
        continue;
      }
      const links = offer ? unsubscribeLinks(customer.id, "email", locale) : null;
      await queueEmailWithEvidence({
        to: to!,
        subject: rendered.emailSubject,
        html: offerEmailHtml({ rendered, wording, t, unsubscribeUrl: links?.page ?? null, service: !offer }),
        category: offer ? "marketing" : "customer_message",
        dedupeKey,
        settings,
        ...(links ? { headers: unsubscribeHeaders(links.oneClick) } : {}),
        customerMessage: draft,
      });
    }
    const row = await outboxRowOf(channel, dedupeKey);
    results.push({ channel, status: recipientStatusOf(row?.status ?? "failed"), to });
  }

  const went = results.filter((result) => result.status !== "refused");
  await audit(actor.audit, {
    action: "CREATE",
    resource: "notification",
    resourceId: customer.id,
    resourceName: customer.name,
    success: went.length > 0,
    changes: {
      summary:
        went.length > 0
          ? `Sent ${customer.name} ${offer ? "an offer" : "a service message"} by ${went.map((result) => (result.channel === "sms" ? "SMS" : "email")).join(" and ")}`
          : `Could not send ${customer.name} ${offer ? "an offer" : "a service message"}: ${results.map((result) => `${result.channel} ${result.reason}`).join(", ")}`,
      after: { kind: body.kind, templateId: body.templateId ?? null, results },
    },
    metadata: { kind: "customer_message", messageKind: body.kind, customerId: customer.id, manual: true },
  });
  return results;
}

export const CampaignTestBodySchema = z.object({
  templateId: z.string().regex(/^[0-9a-f]{24}$/i, "Not a valid id").transform((value) => value.toLowerCase()),
  channels: z
    .array(z.enum(MESSAGE_CHANNELS))
    .min(1, "Choose SMS, email or both")
    .transform((channels) => MESSAGE_CHANNELS.filter((channel) => channels.includes(channel))),
  /** The language to word it in; the business's default when absent. */
  locale: z.string().optional(),
  /** The coupon the campaign will carry; a per-person code is shown as a sample, never made. */
  coupon: CampaignCouponSchema.nullable().optional(),
});

/**
 * "Send me a test" (P16e): an offer as a customer would get it, to the
 * sender's own phone and email. Not a customer's message: no history, no
 * consent, and it counts toward no limit.
 */
export async function sendCampaignTest(
  input: z.infer<typeof CampaignTestBodySchema>,
  actor: { userId: string },
): Promise<SingleMessageResult[]> {
  const settings = (await getSettings()) as SendSettings;
  const wording = wordingOf(settings);
  const template = await loadTemplateById(input.templateId);
  if (!template) throw new ValidationError({ templateId: ["Choose one of your offer templates"] });
  const { coupon } = await assertCampaignSendable(
    { templateId: input.templateId, channels: input.channels as unknown as MessageChannel[][], coupon: input.coupon ?? null },
    settings,
  );
  const [me] = await getDb().select({ name: users.name, email: users.email, phone: users.phone }).from(users).where(eq(users.id, actor.userId)).limit(1);
  if (!me) throw new NotFoundError("User");
  const locale = input.locale && isValidLocale(input.locale) ? input.locale : wording.defaultLocale;
  const t = notificationTranslator(locale);
  const sample = { name: me.name ?? "", balanceLoyaltyPoints: 120, balanceStoreCredit: 0, loyaltyLifetimePoints: 0 };
  // A per-person code is a sample here: made for nobody, it works at no till.
  const values = {
    ...offerValues(sample, wording, locale),
    ...(coupon ? offerCouponValues(coupon, coupon.perPerson || !coupon.code ? newPersonalCode() : coupon.code, wording, locale) : {}),
  };
  const rendered = renderTemplateWith({ t, defaultLocale: wording.defaultLocale, values, template });
  const { defaultCountry } = partyDefaultsFrom(settings);
  const key = randomUUID();
  const results: SingleMessageResult[] = [];
  for (const channel of input.channels) {
    const to = channelAddress(channel, { phone: me.phone ?? null, email: me.email ?? null }, defaultCountry);
    if (!to) {
      results.push({ channel, status: "refused", to: null, reason: "no_address" });
      continue;
    }
    if (channel === "sms") {
      const body = offerSmsBody(rendered, wording, locale);
      if (!body) {
        results.push({ channel, status: "refused", to, reason: "no_opt_out_line" });
        continue;
      }
      const result = await sendSms({ to, body, category: "marketing-test", dedupeKey: `marketing-test:${key}:sms`, settings });
      results.push({ channel, status: recipientStatusOf(result.status === "retrying" ? "queued" : result.status), to, ...(result.error ? { reason: result.error } : {}) });
    } else {
      const result = await queueEmailWithEvidence({
        to,
        subject: `[${t("marketing.campaigns.testPrefix", "Test")}] ${rendered.emailSubject ?? ""}`,
        html: offerEmailHtml({ rendered, wording, t, unsubscribeUrl: `${appBaseUrl()}/${locale}/unsubscribe/test` }),
        category: "marketing-test",
        dedupeKey: `marketing-test:${key}:email`,
        settings,
        maxAttempts: 1,
      });
      results.push({ channel, status: recipientStatusOf(result.status), to, ...(result.error ? { reason: result.error } : {}) });
    }
  }
  return results;
}
