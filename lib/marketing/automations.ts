import "server-only";

import { and, eq, inArray, or, sql, type SQL } from "drizzle-orm";
import * as z from "zod";
import { ValidationError } from "@/lib/api/errors";
import { auditUpdate, type AuditContext } from "@/lib/audit";
import { addDays, businessDay, businessMinuteOfDay, dayStart, resolveTimeZone } from "@/lib/dates/business-time";
import { isDemoModeEnabled } from "@/lib/demo-mode";
import { queueEmailWithEvidence } from "@/lib/email/email";
import { isValidId } from "@/lib/ids";
import { tierFor } from "@/lib/loyalty/loyalty-rules";
import { channelAddress, skipReasonFor } from "@/lib/marketing/audience";
import { couponChoices, withCampaignCoupon, type CampaignCoupon, type CouponChoice, type MessageCoupon } from "@/lib/marketing/campaign-coupons";
import {
  loadOfferCustomers,
  offerEmailHtml,
  offerSmsBody,
  offerTextsLeftToday,
  offerValuesWithCoupon,
  outboxRowOf,
  readerLocale,
  recipientStatusOf,
  unsubscribeHeaders,
  unsubscribeLinks,
  wordingOf,
  type OfferCustomer,
  type SendSettings,
  type Wording,
} from "@/lib/marketing/campaign-send";
import { assertCampaignSendable } from "@/lib/marketing/campaigns";
import type { CustomerMessageDraft } from "@/lib/marketing/customer-messages";
import {
  MARKETING_AUTOMATION_KEYS,
  MESSAGE_CHANNELS,
  type CampaignRecipientStatus,
  type CampaignSkipReason,
  type MarketingAutomationKey,
  type MessageChannel,
} from "@/lib/marketing/marketing-values";
import { parseSegmentRules } from "@/lib/marketing/segment-rules";
import { buildSegmentWhere, segmentRulesOf, type SegmentViewer } from "@/lib/marketing/segments";
import { inQuietHours } from "@/lib/marketing/send-limits";
import { renderTemplateWith, type LoadedTemplate } from "@/lib/marketing/templates";
import { notificationTranslator } from "@/lib/notifications/notification-text";
import { partyDefaultsFrom } from "@/lib/parties/party-settings";
import { getDb } from "@/lib/pg/client";
import {
  campaignRecipients,
  campaigns,
  customerBranchStats,
  coupons,
  customerSegments,
  customers,
  loyaltyTransactions,
  marketingAutomations,
  messageTemplates,
} from "@/lib/pg/schema";
import { runTransaction } from "@/lib/pg/transaction";
import { normalizeLoyaltySettings } from "@/lib/settings/sections/loyalty";
import { getSettings } from "@/lib/settings/settings-store";
import { sendSms } from "@/lib/sms/sms";

/**
 * The messages posify sends by itself (docs/CRM_PLAN.md §4.8, Phase 4B):
 *
 * | key            | when                                                   | dedupe key                               |
 * | -------------- | ------------------------------------------------------ | ---------------------------------------- |
 * | birthday       | on the birthday, from `hour` (29 Feb: 28 Feb, P5)      | `auto:birthday:<customer>:<year>`        |
 * | win_back       | the last purchase exactly `days` days ago              | `auto:win_back:<customer>:<last_sale_at>` |
 * | first_purchase | the day after the first purchase, from `hour`          | `auto:first:<customer>`                  |
 * | tier_up        | after a sale that moved them up a tier (after commit)  | `auto:tier:<customer>:<tier name>`       |
 *
 * Each is off until the owner switches it on (Marketing → Campaigns →
 * Automatic), with its channels, one of their offer templates and, if they
 * like, a segment ("Gold and up") and a coupon, shared or a code for each
 * person (lib/marketing/campaign-coupons.ts). Its messages count under its
 * own campaign row (kind `automation`), so the results page and
 * `campaign_recipients` serve it as they serve a one-off; the engine
 * (campaign-send.ts) never sends that row.
 *
 * Every message is an offer: it goes only to an active customer whose
 * consent on that channel is `subscribed`, through the outboxes with the
 * opt-out line and the unsubscribe link, and obeys the frequency cap and the
 * daily SMS cap (left out as `frequency` / `daily_cap`). Nothing goes in the
 * quiet hours:
 * - The three daily ones are run by the hourly notification digests
 *   (lib/notifications/scheduled-events.ts) on every call. Each day's list
 *   becomes due at the automation's `hour` and stays due for 24 hours, so a
 *   run inside the quiet hours sends nothing and the first run after them
 *   (09:00) sends it.
 * - A tier rise inside the quiet hours waits as a `pending` recipient row,
 *   which the first hourly run after them sends.
 *
 * `campaign_recipients` holds one row per customer and channel (its primary
 * key): a customer's next birthday or a later tier overwrites last time's
 * row. Each message itself stays in the customer's history
 * (`customer_messages`), and the dedupe key keeps any of them single.
 */

export const DAILY_AUTOMATIONS = ["birthday", "win_back", "first_purchase"] as const satisfies readonly MarketingAutomationKey[];
type DailyAutomation = (typeof DAILY_AUTOMATIONS)[number];

export const AUTOMATION_BOUNDS = {
  hour: { min: 0, max: 23 },
  days: { min: 7, max: 730 },
} as const;
export const DEFAULT_AUTOMATION_HOUR = 10;
export const DEFAULT_WIN_BACK_DAYS = 60;

/** The most customers one daily run takes per automation; the rest go at the next hourly run. */
const DAILY_BATCH = 500;

/** An automation's own settings: the hour its day's list goes from, and win-back's days. */
export interface AutomationOptions {
  hour?: number;
  days?: number;
}

/** The campaign row an automation's messages count under is named once, in English, as the activity log is. */
export const AUTOMATION_CAMPAIGN_NAMES: Record<MarketingAutomationKey, string> = {
  birthday: "Birthday wishes (automatic)",
  win_back: "We miss you (automatic)",
  first_purchase: "Thank you for your first purchase (automatic)",
  tier_up: "Moved up a tier (automatic)",
};

/** Whose eyes the segment filter is worked out with: the whole business (marketing is the business's, P20). */
const EVERYONE: SegmentViewer = { locationIds: null, sales: true, dues: true };

function inBounds(value: unknown, bounds: { min: number; max: number }): value is number {
  return typeof value === "number" && Number.isInteger(value) && value >= bounds.min && value <= bounds.max;
}

/** An automation's options as it reads them, defaults filled in; tier-up has none. */
export function automationOptions(key: MarketingAutomationKey, raw: unknown): AutomationOptions {
  const stored = raw && typeof raw === "object" ? (raw as Record<string, unknown>) : {};
  if (key === "tier_up") return {};
  const hour = inBounds(stored.hour, AUTOMATION_BOUNDS.hour) ? stored.hour : DEFAULT_AUTOMATION_HOUR;
  if (key !== "win_back") return { hour };
  return { hour, days: inBounds(stored.days, AUTOMATION_BOUNDS.days) ? stored.days : DEFAULT_WIN_BACK_DAYS };
}

/** Whether each message makes its customer a code of their own (`options.perPersonCode`, Phase 5). */
function perPersonCodeOf(raw: unknown): boolean {
  return Boolean(raw && typeof raw === "object" && (raw as Record<string, unknown>).perPersonCode === true);
}

/** An automation's coupon (`coupon_id` and `options.perPersonCode`); null: none. */
function automationCouponOf(row: Pick<AutomationRecord, "couponId" | "options">): CampaignCoupon | null {
  return row.couponId ? { couponId: row.couponId, perPerson: perPersonCodeOf(row.options) } : null;
}

/** `campaigns.channels` / `marketing_automations.channels` as the list the column holds. */
function channelsOf(value: unknown): MessageChannel[] {
  const list = Array.isArray(value) ? (value as unknown[]) : [];
  return MESSAGE_CHANNELS.filter((channel) => list.includes(channel));
}

// ---------------------------------------------------------------------------
// The four automations, as the Automatic tab shows them

type AutomationRecord = typeof marketingAutomations.$inferSelect;

export interface AutomationView {
  key: MarketingAutomationKey;
  isEnabled: boolean;
  channels: MessageChannel[];
  templateId: string | null;
  templateName: string | null;
  options: AutomationOptions;
  segmentId: string | null;
  segmentName: string | null;
  /** The coupon each message carries (Phase 5); null: none. */
  couponId: string | null;
  couponName: string | null;
  /** Each customer gets a code of their own. */
  perPersonCode: boolean;
  /** The campaign row its results are counted under; null until it is first saved. */
  campaignId: string | null;
  /** Its recipient rows by state (each customer and channel once: their latest message). */
  counts: { sent: number; failed: number; skipped: number; waiting: number };
  /** When it last handed a message to the outbox. */
  lastSentAt: string | null;
  updatedAt: string | null;
}

function defaultRecord(key: MarketingAutomationKey): AutomationRecord {
  return {
    key,
    isEnabled: false,
    channels: [] as unknown as AutomationRecord["channels"],
    templateId: null,
    options: {},
    segmentId: null,
    campaignId: null,
    couponId: null,
    createdAt: null as unknown as Date,
    updatedAt: null as unknown as Date,
  };
}

async function automationRecords(): Promise<Map<MarketingAutomationKey, AutomationRecord>> {
  const rows = await getDb().select().from(marketingAutomations);
  return new Map(rows.map((row) => [row.key, row]));
}

/** Every automation, in the tab's order, with what it has sent. */
export async function listAutomations(): Promise<AutomationView[]> {
  const stored = await automationRecords();
  const records = MARKETING_AUTOMATION_KEYS.map((key) => stored.get(key) ?? defaultRecord(key));
  const templateIds = records.flatMap((row) => (row.templateId ? [row.templateId] : []));
  const segmentIds = records.flatMap((row) => (row.segmentId ? [row.segmentId] : []));
  const couponIds = records.flatMap((row) => (row.couponId ? [row.couponId] : []));
  const campaignIds = records.flatMap((row) => (row.campaignId ? [row.campaignId] : []));
  const [templates, segments, couponRows, tallies] = await Promise.all([
    templateIds.length
      ? getDb().select({ id: messageTemplates._id, name: messageTemplates.name }).from(messageTemplates).where(inArray(messageTemplates._id, templateIds))
      : [],
    segmentIds.length
      ? getDb().select({ id: customerSegments._id, name: customerSegments.name }).from(customerSegments).where(inArray(customerSegments._id, segmentIds))
      : [],
    couponIds.length ? getDb().select({ id: coupons._id, name: coupons.name }).from(coupons).where(inArray(coupons._id, couponIds)) : [],
    campaignIds.length
      ? getDb()
          .select({
            campaignId: campaignRecipients.campaignId,
            sent: sql<number>`count(*) filter (where ${campaignRecipients.status} in ('queued', 'sent', 'delivered'))`.mapWith(Number),
            failed: sql<number>`count(*) filter (where ${campaignRecipients.status} = 'failed')`.mapWith(Number),
            skipped: sql<number>`count(*) filter (where ${campaignRecipients.status} = 'skipped')`.mapWith(Number),
            waiting: sql<number>`count(*) filter (where ${campaignRecipients.status} = 'pending')`.mapWith(Number),
            lastSentAt: sql<Date | null>`max(${campaignRecipients.queuedAt})`,
          })
          .from(campaignRecipients)
          .where(inArray(campaignRecipients.campaignId, campaignIds))
          .groupBy(campaignRecipients.campaignId)
      : [],
  ]);
  const templateName = new Map(templates.map((row) => [row.id, row.name]));
  const segmentName = new Map(segments.map((row) => [row.id, row.name]));
  const couponName = new Map(couponRows.map((row) => [row.id, row.name]));
  const tally = new Map(tallies.map((row) => [row.campaignId, row]));
  return records.map((row) => {
    const counts = row.campaignId ? tally.get(row.campaignId) : undefined;
    return {
      key: row.key,
      isEnabled: row.isEnabled,
      channels: channelsOf(row.channels),
      templateId: row.templateId,
      templateName: row.templateId ? (templateName.get(row.templateId) ?? null) : null,
      options: automationOptions(row.key, row.options),
      segmentId: row.segmentId,
      segmentName: row.segmentId ? (segmentName.get(row.segmentId) ?? null) : null,
      couponId: row.couponId,
      couponName: row.couponId ? (couponName.get(row.couponId) ?? null) : null,
      perPersonCode: perPersonCodeOf(row.options),
      campaignId: row.campaignId,
      counts: { sent: counts?.sent ?? 0, failed: counts?.failed ?? 0, skipped: counts?.skipped ?? 0, waiting: counts?.waiting ?? 0 },
      lastSentAt: counts?.lastSentAt ? new Date(counts.lastSentAt).toISOString() : null,
      updatedAt: row.updatedAt ? new Date(row.updatedAt).toISOString() : null,
    };
  });
}

/**
 * What the Automatic tab offers: the active offer templates and the segments,
 * by name, and the coupons a message may carry (none while coupons are off).
 */
export async function automationChoices(): Promise<{
  templates: Array<{ id: string; name: string }>;
  segments: Array<{ id: string; name: string }>;
  coupons: CouponChoice[];
}> {
  const settings = (await getSettings()) as SendSettings;
  const wording = wordingOf(settings);
  const [templates, segments, offered] = await Promise.all([
    getDb()
      .select({ id: messageTemplates._id, name: messageTemplates.name })
      .from(messageTemplates)
      .where(and(eq(messageTemplates.kind, "promotional"), eq(messageTemplates.isActive, true)))
      .orderBy(messageTemplates.name, messageTemplates._id),
    getDb().select({ id: customerSegments._id, name: customerSegments.name }).from(customerSegments).orderBy(customerSegments.name, customerSegments._id),
    couponChoices({ settings, currency: wording.currency, locale: wording.defaultLocale, timeZone: wording.timeZone }),
  ]);
  return {
    templates: templates.map((row) => ({ id: row.id, name: row.name ?? "" })),
    segments,
    // Kept for one campaign's customers: an automation is a campaign of its own and cannot carry it.
    coupons: offered.coupons.filter((coupon) => coupon.forCampaignId === null),
  };
}

const recordId = z
  .string()
  .regex(/^[0-9a-f]{24}$/i, "Not a valid id")
  .transform((value) => value.toLowerCase());

export const AutomationKeySchema = z.enum(MARKETING_AUTOMATION_KEYS);

/** A change from the Automatic tab: any of its fields. */
export const AutomationPatchSchema = z
  .object({
    isEnabled: z.boolean().optional(),
    channels: z
      .array(z.enum(MESSAGE_CHANNELS))
      .transform((channels) => MESSAGE_CHANNELS.filter((channel) => channels.includes(channel)))
      .optional(),
    templateId: recordId.nullable().optional(),
    segmentId: recordId.nullable().optional(),
    couponId: recordId.nullable().optional(),
    perPersonCode: z.boolean().optional(),
    hour: z.number().int().min(AUTOMATION_BOUNDS.hour.min).max(AUTOMATION_BOUNDS.hour.max).optional(),
    days: z.number().int().min(AUTOMATION_BOUNDS.days.min).max(AUTOMATION_BOUNDS.days.max).optional(),
  })
  .strict();
export type AutomationPatch = z.infer<typeof AutomationPatchSchema>;

/** What the activity log compares of an automation. */
function auditShape(row: Pick<AutomationRecord, "isEnabled" | "templateId" | "segmentId" | "couponId" | "options" | "key"> & { channels: unknown }) {
  return {
    isEnabled: row.isEnabled,
    channels: channelsOf(row.channels),
    templateId: row.templateId,
    segmentId: row.segmentId,
    couponId: row.couponId,
    ...(row.couponId ? { perPersonCode: perPersonCodeOf(row.options) } : {}),
    ...automationOptions(row.key, row.options),
  };
}

/**
 * Saves the Automatic tab's change to one automation. Switching it on needs
 * its channels, an active offer template with words for each, and SMS or
 * email set up (as a campaign does: `assertCampaignSendable`). Its campaign
 * row is made the first time and follows the switch: `sending` while on,
 * `paused` while off. Switching it off drops the tier rises still waiting
 * for the quiet hours to end.
 */
export async function updateAutomation(
  key: MarketingAutomationKey,
  patch: AutomationPatch,
  actor: { userId: string | null; audit: AuditContext },
): Promise<AutomationView> {
  const settings = (await getSettings()) as SendSettings;
  const before = (await automationRecords()).get(key) ?? defaultRecord(key);
  const options = { ...automationOptions(key, before.options) };
  if (patch.hour !== undefined && key !== "tier_up") options.hour = patch.hour;
  if (patch.days !== undefined && key === "win_back") options.days = patch.days;
  const couponId = patch.couponId !== undefined ? patch.couponId : before.couponId;
  const perPersonCode = couponId ? (patch.perPersonCode ?? perPersonCodeOf(before.options)) : false;
  const next = {
    isEnabled: patch.isEnabled ?? before.isEnabled,
    channels: patch.channels ?? channelsOf(before.channels),
    templateId: patch.templateId !== undefined ? patch.templateId : before.templateId,
    segmentId: patch.segmentId !== undefined ? patch.segmentId : before.segmentId,
    couponId,
    options: { ...options, ...(perPersonCode ? { perPersonCode: true } : {}) } as Record<string, unknown>,
  };
  const coupon = automationCouponOf(next);

  if (next.segmentId && (await segmentRulesOf(next.segmentId)) === undefined) {
    throw new ValidationError({ segmentId: ["Choose one of your segments"] });
  }
  if (next.templateId) {
    const [template] = await getDb()
      .select({ kind: messageTemplates.kind })
      .from(messageTemplates)
      .where(eq(messageTemplates._id, next.templateId))
      .limit(1);
    if (template?.kind !== "promotional") throw new ValidationError({ templateId: ["Choose one of your offer templates"] });
  }
  if (next.couponId) {
    const [found] = await getDb().select({ id: coupons._id }).from(coupons).where(eq(coupons._id, next.couponId)).limit(1);
    if (!found) throw new ValidationError({ couponId: ["Choose one of your coupons"] });
  }
  if (next.isEnabled) {
    if (next.channels.length === 0) throw new ValidationError({ channels: ["Choose SMS, email or both"] });
    // A campaign row's channels are typed one level too deep (see campaign-results.ts `channelsOf`).
    await assertCampaignSendable(
      { _id: before.campaignId ?? undefined, templateId: next.templateId, channels: next.channels as unknown as MessageChannel[][], coupon },
      settings,
    );
  }

  const now = new Date();
  await runTransaction("marketing.automation.update", async (tx) => {
    const campaignValues = {
      name: AUTOMATION_CAMPAIGN_NAMES[key],
      channels: next.channels as unknown as MessageChannel[][],
      templateId: next.templateId,
      // The coupon goes on the campaign row too: the results page reads a campaign's coupon there.
      audience: withCampaignCoupon(next.segmentId ? { segmentId: next.segmentId } : { everyone: true }, coupon),
      status: next.isEnabled ? ("sending" as const) : ("paused" as const),
      pausedReason: next.isEnabled ? null : "manual",
      updatedAt: now,
    };
    let campaignId: string;
    if (before.campaignId) {
      campaignId = before.campaignId;
      await tx
        .update(campaigns)
        .set({ ...campaignValues, ...(next.isEnabled ? { startedAt: sql`coalesce(${campaigns.startedAt}, ${now.toISOString()}::timestamptz)` } : {}) })
        .where(eq(campaigns._id, campaignId));
    } else {
      const [created] = await tx
        .insert(campaigns)
        .values({
          ...campaignValues,
          kind: "automation",
          startedAt: next.isEnabled ? now : null,
          createdBy: actor.userId && isValidId(actor.userId) ? actor.userId.toLowerCase() : null,
        })
        .returning({ _id: campaigns._id });
      campaignId = created!._id;
    }
    const values = {
      isEnabled: next.isEnabled,
      channels: next.channels as unknown as MessageChannel[][],
      templateId: next.templateId,
      segmentId: next.segmentId,
      couponId: next.couponId,
      options: next.options as Record<string, unknown>,
      campaignId,
      updatedAt: now,
    };
    await tx.insert(marketingAutomations).values({ key, ...values }).onConflictDoUpdate({ target: marketingAutomations.key, set: values });
    if (!next.isEnabled) {
      await tx.delete(campaignRecipients).where(and(eq(campaignRecipients.campaignId, campaignId), eq(campaignRecipients.status, "pending")));
    }
  });

  await auditUpdate(actor.audit, "automation", key, auditShape(before), auditShape({ key, ...next }), AUTOMATION_CAMPAIGN_NAMES[key]);
  return (await listAutomations()).find((row) => row.key === key)!;
}

// ---------------------------------------------------------------------------
// Sending

interface SendContext {
  now: Date;
  settings: SendSettings;
  wording: Wording;
  timeZone: string;
  defaultCountry: string | null;
  /** Where the frequency cap counts from. */
  since: Date;
}

function sendContextOf(settings: SendSettings, now: Date): SendContext {
  const wording = wordingOf(settings);
  return {
    now,
    settings,
    wording,
    timeZone: resolveTimeZone(settings.general?.timezone),
    defaultCountry: partyDefaultsFrom(settings).defaultCountry,
    since: new Date(now.getTime() - wording.marketing.frequencyCap.days * 86_400_000),
  };
}

/** An automation that may send: switched on, with its campaign row and a template that still can go. */
interface Sendable {
  key: MarketingAutomationKey;
  campaignId: string;
  channels: MessageChannel[];
  template: LoadedTemplate;
  /** The coupon each message carries, checked usable at this run. */
  coupon: MessageCoupon | null;
  segmentId: string | null;
  options: AutomationOptions;
}

async function sendableAutomation(row: AutomationRecord, settings: SendSettings): Promise<Sendable | null> {
  if (!row.isEnabled || !row.campaignId) return null;
  const channels = channelsOf(row.channels);
  try {
    // Archived since, SMS switched off since, the opt-out line gone, the coupon ended: nothing goes until it is fixed.
    const template = await assertCampaignSendable(
      { _id: row.campaignId, templateId: row.templateId, channels: channels as unknown as MessageChannel[][], coupon: automationCouponOf(row) },
      settings,
    );
    return {
      key: row.key,
      campaignId: row.campaignId,
      channels,
      template,
      coupon: template.coupon,
      segmentId: row.segmentId,
      options: automationOptions(row.key, row.options),
    };
  } catch (error) {
    console.error(`the ${row.key} automation cannot send:`, error instanceof Error ? error.message : error);
    return null;
  }
}

/** The SQL condition on `customers` for an automation's segment (none: every active customer). */
async function segmentFilter(automation: Sendable, settings: SendSettings, now: Date): Promise<SQL> {
  const context = { loyalty: settings.loyalty, now };
  if (!automation.segmentId) return buildSegmentWhere({}, EVERYONE, context);
  const rules = await segmentRulesOf(automation.segmentId);
  // A segment deleted meanwhile: everyone; one whose rules no longer read: nobody (as a campaign's).
  if (rules === undefined) return buildSegmentWhere({}, EVERYONE, context);
  return buildSegmentWhere(rules ?? parseSegmentRules(null), EVERYONE, context);
}

async function writeRecipient(
  campaignId: string,
  customerId: string,
  channel: MessageChannel,
  values: {
    status: CampaignRecipientStatus;
    to: string | null;
    skipReason?: CampaignSkipReason | null;
    customerMessageId?: string | null;
    queuedAt?: Date | null;
  },
) {
  const set = {
    to: values.to,
    status: values.status,
    skipReason: values.status === "skipped" ? (values.skipReason ?? "no_consent") : null,
    customerMessageId: values.customerMessageId ?? null,
    queuedAt: values.queuedAt ?? null,
    updatedAt: new Date(),
  };
  await getDb()
    .insert(campaignRecipients)
    .values({ campaignId, customerId, channel, ...set })
    .onConflictDoUpdate({ target: [campaignRecipients.campaignId, campaignRecipients.customerId, campaignRecipients.channel], set });
}

/**
 * Sends one automatic message, or records why it did not go. A key the
 * outbox already holds (an hourly run again, two runs at once) is not sent
 * again: its row's state is recorded instead.
 */
async function deliver(
  ctx: SendContext,
  automation: Sendable,
  customer: OfferCustomer,
  channel: MessageChannel,
  dedupeKey: string,
): Promise<CampaignRecipientStatus> {
  const to = channelAddress(channel, customer, ctx.defaultCountry);
  const already = await outboxRowOf(channel, dedupeKey);
  if (already) {
    const status = recipientStatusOf(already.status);
    await writeRecipient(automation.campaignId, customer.id, channel, { status, to, customerMessageId: already.customerMessageId, queuedAt: ctx.now });
    return status;
  }
  const skip: CampaignSkipReason | null = !customer.isActive
    ? "no_consent"
    : skipReasonFor({
        to,
        consent: channel === "sms" ? customer.smsConsent : customer.emailConsent,
        recentOffers: customer.recentOffers,
        frequencyCap: ctx.wording.marketing.frequencyCap,
      });
  const capped = !skip && channel === "sms" && (await offerTextsLeftToday(ctx.wording.marketing, ctx.now, ctx.timeZone)) <= 0;
  if (skip || capped || !to) {
    await writeRecipient(automation.campaignId, customer.id, channel, { status: "skipped", to, skipReason: skip ?? (capped ? "daily_cap" : "no_address") });
    return "skipped";
  }

  const locale = readerLocale(customer.language, ctx.wording);
  const t = notificationTranslator(locale);
  const values = await offerValuesWithCoupon(customer, automation.coupon, automation.campaignId, ctx.wording, locale);
  const rendered = renderTemplateWith({ t, defaultLocale: ctx.wording.defaultLocale, values, template: automation.template });
  const draft: CustomerMessageDraft = { customerId: customer.id, kind: "promotional", campaignId: automation.campaignId, templateId: automation.template.id };

  let outcome: string;
  if (channel === "sms") {
    const body = offerSmsBody(rendered, ctx.wording, locale);
    if (!body) {
      await writeRecipient(automation.campaignId, customer.id, channel, { status: "failed", to });
      return "failed";
    }
    const result = await sendSms({ to, body, category: "marketing", dedupeKey, settings: ctx.settings, customerMessage: draft });
    outcome = result.status === "retrying" ? "queued" : result.status;
  } else {
    if (!rendered.emailSubject?.trim() || !(rendered.emailParagraphs ?? []).length) {
      await writeRecipient(automation.campaignId, customer.id, channel, { status: "failed", to });
      return "failed";
    }
    const links = unsubscribeLinks(customer.id, "email", locale);
    const result = await queueEmailWithEvidence({
      to,
      subject: rendered.emailSubject,
      html: offerEmailHtml({ rendered, wording: ctx.wording, t, unsubscribeUrl: links?.page ?? null }),
      category: "marketing",
      dedupeKey,
      settings: ctx.settings,
      ...(links ? { headers: unsubscribeHeaders(links.oneClick) } : {}),
      customerMessage: draft,
    });
    outcome = result.status;
  }
  const row = await outboxRowOf(channel, dedupeKey);
  // Twilio 21610: they had replied STOP; the outbox made their consent `unsubscribed`.
  if (row?.errorCode === "21610") {
    await writeRecipient(automation.campaignId, customer.id, channel, { status: "skipped", to, skipReason: "unsubscribed", customerMessageId: row.customerMessageId });
    return "skipped";
  }
  const status = row ? recipientStatusOf(row.status) : recipientStatusOf(outcome === "duplicate" ? "queued" : outcome);
  await writeRecipient(automation.campaignId, customer.id, channel, {
    status,
    to,
    customerMessageId: row?.customerMessageId ?? null,
    queuedAt: status === "failed" ? null : ctx.now,
  });
  return status;
}

export interface AutomationRunSummary {
  sent: number;
  skipped: number;
  failed: number;
}

function tally(summary: AutomationRunSummary, status: CampaignRecipientStatus) {
  if (status === "skipped") summary.skipped += 1;
  else if (status === "failed") summary.failed += 1;
  else if (status !== "pending") summary.sent += 1;
}

// ---------------------------------------------------------------------------
// The daily three: birthday, win-back, first purchase

/**
 * The day whose list is due at `now` for an automation sent from `hour`:
 * today once the clock has passed it, else yesterday (whose list is due
 * until today's `hour`), and the instant that list became due.
 */
export function dueDay(now: Date, timeZone: string, hour: number): { day: string; from: Date } {
  const today = businessDay(now, timeZone);
  const day = businessMinuteOfDay(now, timeZone) >= hour * 60 ? today : addDays(today, -1);
  return { day, from: new Date(dayStart(day, timeZone).getTime() + hour * 3_600_000) };
}

function isLeapYear(year: number): boolean {
  return (year % 4 === 0 && year % 100 !== 0) || year % 400 === 0;
}

/** The customers whose birthday is `day` (P5: someone born on 29 February has it on the 28th in other years). */
export function birthdayWhere(day: string): SQL {
  const [year, month, date] = day.split("-").map(Number) as [number, number, number];
  const on = and(eq(customers.birthdayMonth, month), eq(customers.birthdayDay, date))!;
  if (month === 2 && date === 28 && !isLeapYear(year)) return or(on, and(eq(customers.birthdayMonth, 2), eq(customers.birthdayDay, 29)))!;
  return on;
}

const lastSaleSql = sql<Date | null>`(select max(${customerBranchStats.lastSaleAt}) from ${customerBranchStats} where ${customerBranchStats.customerId} = ${customers._id})`;
const firstSaleSql = sql<Date | null>`(select min(${customerBranchStats.firstSaleAt}) from ${customerBranchStats} where ${customerBranchStats.customerId} = ${customers._id})`;

/** One daily automation's list for `day`: who, and the dedupe key their message goes under. */
async function dailyCandidates(
  automation: Sendable & { key: DailyAutomation },
  day: string,
  from: Date,
  ctx: SendContext,
): Promise<Array<{ id: string; dedupeKey: string }>> {
  const tz = ctx.timeZone;
  const conditions: SQL[] = [await segmentFilter(automation, ctx.settings, ctx.now)];
  if (automation.key === "birthday") conditions.push(birthdayWhere(day));
  if (automation.key === "win_back") {
    const away = addDays(day, -(automation.options.days ?? DEFAULT_WIN_BACK_DAYS));
    conditions.push(sql`${lastSaleSql} >= ${dayStart(away, tz).toISOString()}::timestamptz`, sql`${lastSaleSql} < ${dayStart(addDays(away, 1), tz).toISOString()}::timestamptz`);
  }
  if (automation.key === "first_purchase") {
    const first = addDays(day, -1);
    conditions.push(sql`${firstSaleSql} >= ${dayStart(first, tz).toISOString()}::timestamptz`, sql`${firstSaleSql} < ${dayStart(day, tz).toISOString()}::timestamptz`);
  }
  // Already handled for this day's list (sent, or left out): not again until it is due anew.
  conditions.push(
    sql`not exists (select 1 from ${campaignRecipients} where ${campaignRecipients.campaignId} = ${automation.campaignId} and ${campaignRecipients.customerId} = ${customers._id} and ${campaignRecipients.updatedAt} >= ${from.toISOString()}::timestamptz)`,
  );
  const rows = await getDb()
    .select({ id: customers._id, lastSale: lastSaleSql })
    .from(customers)
    .where(and(...conditions))
    .orderBy(customers._id)
    .limit(DAILY_BATCH);
  return rows.map((row) => ({
    id: row.id,
    dedupeKey:
      automation.key === "birthday"
        ? `auto:birthday:${row.id}:${day.slice(0, 4)}`
        : automation.key === "win_back"
          ? `auto:win_back:${row.id}:${row.lastSale ? new Date(row.lastSale).toISOString() : ""}`
          : `auto:first:${row.id}`,
  }));
}

async function runDaily(automation: Sendable & { key: DailyAutomation }, ctx: SendContext): Promise<AutomationRunSummary> {
  const summary: AutomationRunSummary = { sent: 0, skipped: 0, failed: 0 };
  const { day, from } = dueDay(ctx.now, ctx.timeZone, automation.options.hour ?? DEFAULT_AUTOMATION_HOUR);
  const list = await dailyCandidates(automation, day, from, ctx);
  if (list.length === 0) return summary;
  const people = await loadOfferCustomers(
    list.map((row) => row.id),
    ctx.since,
    null,
  );
  for (const row of list) {
    const customer = people.get(row.id);
    if (!customer) continue;
    for (const channel of automation.channels) tally(summary, await deliver(ctx, automation, customer, channel, row.dedupeKey));
  }
  return summary;
}

// ---------------------------------------------------------------------------
// Tier up

/** A tier's dedupe key part: its name as the owner wrote it. */
function tierKey(customerId: string, tierName: string): string {
  return `auto:tier:${customerId}:${tierName}`;
}

async function inSegment(automation: Sendable, customerId: string, settings: SendSettings, now: Date): Promise<boolean> {
  const where = await segmentFilter(automation, settings, now);
  const [row] = await getDb()
    .select({ id: customers._id })
    .from(customers)
    .where(and(eq(customers._id, customerId), where))
    .limit(1);
  return row !== undefined;
}

/**
 * After a sale (the sale hook's after-commit, lib/marketing/automation-hooks.ts):
 * whether the points it earned moved the customer up a tier, and if so their
 * congratulations: now, or once the quiet hours end (a `pending` row).
 */
export async function tierUpAfterSale(params: { customerId: string; saleId: string; now?: Date }): Promise<AutomationRunSummary | null> {
  if (isDemoModeEnabled()) return null;
  const [row] = await getDb().select().from(marketingAutomations).where(eq(marketingAutomations.key, "tier_up")).limit(1);
  if (!row?.isEnabled) return null;
  const now = params.now ?? new Date();
  const settings = (await getSettings()) as SendSettings;
  const loyalty = normalizeLoyaltySettings(settings.loyalty);
  if (!loyalty.enabled || loyalty.tiers.length === 0) return null;

  const [earned] = await getDb()
    .select({ points: sql<string | null>`sum(${loyaltyTransactions.points})` })
    .from(loyaltyTransactions)
    .where(
      and(
        eq(loyaltyTransactions.saleId, params.saleId),
        eq(loyaltyTransactions.customerId, params.customerId),
        or(eq(loyaltyTransactions.kind, "earn"), and(eq(loyaltyTransactions.kind, "reverse"), eq(loyaltyTransactions.reverses, "earn"))),
      ),
    );
  const points = Number(earned?.points ?? 0);
  if (points <= 0) return null;
  const [customer] = await getDb()
    .select({ lifetime: customers.loyaltyLifetimePoints })
    .from(customers)
    .where(eq(customers._id, params.customerId))
    .limit(1);
  if (!customer) return null;
  const lifetime = Math.max(0, Number(customer.lifetime) || 0);
  const after = tierFor(lifetime, loyalty.tiers);
  const before = tierFor(Math.max(0, lifetime - points), loyalty.tiers);
  if (!after || (before && after.threshold <= before.threshold)) return null;

  const automation = await sendableAutomation(row, settings);
  if (!automation || !(await inSegment(automation, params.customerId, settings, now))) return null;
  const ctx = sendContextOf(settings, now);
  const summary: AutomationRunSummary = { sent: 0, skipped: 0, failed: 0 };
  const [person] = [...(await loadOfferCustomers([params.customerId], ctx.since, null)).values()];
  if (!person) return null;

  if (inQuietHours(now, ctx.timeZone, ctx.wording.marketing.quietHours)) {
    // P16a: it waits for the end of the quiet hours (sendWaitingAutomationMessages).
    for (const channel of automation.channels) {
      await writeRecipient(automation.campaignId, person.id, channel, { status: "pending", to: channelAddress(channel, person, ctx.defaultCountry) });
    }
    return summary;
  }
  for (const channel of automation.channels) tally(summary, await deliver(ctx, automation, person, channel, tierKey(person.id, after.name)));
  return summary;
}

/** The tier rises that waited out the quiet hours: sent at the first run after them, in the tier the customer is in now. */
async function sendWaitingTierUps(automation: Sendable, ctx: SendContext): Promise<AutomationRunSummary> {
  const summary: AutomationRunSummary = { sent: 0, skipped: 0, failed: 0 };
  const waiting = await getDb()
    .select({ customerId: campaignRecipients.customerId, channel: campaignRecipients.channel })
    .from(campaignRecipients)
    .where(and(eq(campaignRecipients.campaignId, automation.campaignId), eq(campaignRecipients.status, "pending")))
    .orderBy(campaignRecipients.customerId)
    .limit(DAILY_BATCH);
  if (waiting.length === 0) return summary;
  const loyalty = normalizeLoyaltySettings(ctx.settings.loyalty);
  const people = await loadOfferCustomers([...new Set(waiting.map((row) => row.customerId))], ctx.since, null);
  for (const row of waiting) {
    const customer = people.get(row.customerId);
    const tier = customer && loyalty.enabled ? tierFor(customer.loyaltyLifetimePoints, loyalty.tiers) : null;
    if (!customer || !tier || !automation.channels.includes(row.channel)) {
      // Fell back meanwhile (a return), loyalty switched off, the channel dropped: nothing to say.
      await getDb()
        .delete(campaignRecipients)
        .where(
          and(
            eq(campaignRecipients.campaignId, automation.campaignId),
            eq(campaignRecipients.customerId, row.customerId),
            eq(campaignRecipients.channel, row.channel),
            eq(campaignRecipients.status, "pending"),
          ),
        );
      continue;
    }
    tally(summary, await deliver(ctx, automation, customer, row.channel, tierKey(customer.id, tier.name)));
  }
  return summary;
}

// ---------------------------------------------------------------------------
// The hourly run

/**
 * Every hourly call of the notification digests runs this first: outside the
 * quiet hours, each daily automation that is on sends the list due now, and
 * the tier rises that waited are sent. Nothing on a demo (P22), and only a
 * read when every automation is off.
 */
export async function runMarketingAutomations(now: Date = new Date()): Promise<Partial<Record<MarketingAutomationKey, AutomationRunSummary>>> {
  if (isDemoModeEnabled()) return {};
  const enabled = await getDb().select().from(marketingAutomations).where(eq(marketingAutomations.isEnabled, true));
  if (enabled.length === 0) return {};
  const settings = (await getSettings()) as SendSettings;
  const ctx = sendContextOf(settings, now);
  if (inQuietHours(now, ctx.timeZone, ctx.wording.marketing.quietHours)) return {};
  const out: Partial<Record<MarketingAutomationKey, AutomationRunSummary>> = {};
  for (const row of enabled) {
    try {
      const automation = await sendableAutomation(row, settings);
      if (!automation) continue;
      out[row.key] =
        automation.key === "tier_up"
          ? await sendWaitingTierUps(automation, ctx)
          : await runDaily(automation as Sendable & { key: DailyAutomation }, ctx);
    } catch (error) {
      console.error(`the ${row.key} automation failed:`, error);
    }
  }
  return out;
}
