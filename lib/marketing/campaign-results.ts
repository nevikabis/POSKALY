import "server-only";

import { and, asc, count, desc, eq, inArray, isNotNull, isNull, or, sql, type SQL } from "drizzle-orm";
import { inBranches } from "@/lib/accounting/books-db";
import { NotFoundError } from "@/lib/api/errors";
import { isValidId } from "@/lib/ids";
import {
  CAMPAIGN_RECIPIENT_STATUSES,
  CAMPAIGN_SKIP_REASONS,
  MESSAGE_CHANNELS,
  type CampaignKind,
  type CampaignRecipientStatus,
  type CampaignSkipReason,
  type CampaignStatus,
  type MessageChannel,
} from "@/lib/marketing/marketing-values";
import { campaignCouponOf, type CampaignCoupon } from "@/lib/marketing/campaign-coupons";
import type { SegmentViewer } from "@/lib/marketing/segments";
import { getDb } from "@/lib/pg/client";
import {
  campaignRecipients,
  campaigns,
  couponCodes,
  couponRedemptions,
  coupons,
  customerMessages,
  customerReceipts,
  customers,
  messageTemplates,
  sales,
  users,
} from "@/lib/pg/schema";
import { addDays, dayStart, resolveTimeZone } from "@/lib/dates/business-time";
import { MARKETING_BOUNDS, normalizeMarketingSettings } from "@/lib/settings/sections/marketing";
import { DUE_STEP_TEMPLATE_EVENTS, type DueStepTemplateEvent } from "@/lib/settings/sections/notifications";
import { getSettingsLean } from "@/lib/settings/settings-store";

/**
 * What a campaign came to (docs/CRM_PLAN.md §4.6 "results", P23): the
 * Campaigns list and the results page read here, and nothing here writes.
 *
 * Every figure is counted from `campaign_recipients` (one row per customer
 * and channel, fixed when the campaign started), never from the engine's
 * `campaigns.counts` cache: a run that died between moving a row and
 * refreshing the cache would otherwise show the wrong numbers.
 *
 * - Counts: chosen (every row), skipped by reason, waiting (`pending` or
 *   `queued`), sent (`sent` or `delivered`), delivered and failed, for each
 *   channel and in all, with the people behind them.
 * - SMS parts: what the texts that went were billed as, from the message
 *   history (`customer_messages.segments`). A history row the housekeeping
 *   already dropped (P19) leaves its text uncounted, and the page says so.
 * - "Came back" (P23): the customers reached (handed to the outbox, not
 *   failed) with at least one sale that was not voided within N days after
 *   their first message, and what those sales came to. N is
 *   `marketing.returnWindowDays` unless the page asks for another. It reads
 *   sales, so it needs `sales.view` (P11), and for someone limited to some
 *   branches it counts their branches' sales only (P20). It does not prove
 *   the message brought them; the page says that too.
 * - "Used the code" (W4-A): the coupon its words carried and its uses still
 *   standing, of a code made for this campaign or of the shared code by
 *   someone it reached, after their message. Sales again: `sales.view`.
 *
 * Marketing belongs to the whole business (P20): the counts and the
 * recipient list are the campaign's own, whoever reads them, as customers are
 * one list for every branch.
 */

const DAY_MS = 86_400_000;

/** The recipient states that mean the message left posify (or is about to): the reached ones. */
const REACHED: readonly CampaignRecipientStatus[] = ["queued", "sent", "delivered"];

export interface CampaignSummary {
  id: string;
  kind: CampaignKind;
  name: string;
  channels: MessageChannel[];
  status: CampaignStatus;
  scheduledAt: string | null;
  startedAt: string | null;
  finishedAt: string | null;
  createdAt: string;
  /** Chosen: every recipient row. */
  recipients: number;
  /** Sent or delivered. */
  sent: number;
  failed: number;
  skipped: number;
}

export interface CampaignListFilter {
  kind?: CampaignKind;
  status?: CampaignStatus;
  page?: number;
  pageSize?: number;
}

export interface CampaignListPage {
  rows: CampaignSummary[];
  total: number;
  page: number;
  pageSize: number;
  /** How many campaigns of the kind are in each state, for the filter's chips. */
  byStatus: Partial<Record<CampaignStatus, number>>;
}

/**
 * `campaigns.channels` as the list it is. The schema types the text[] column one
 * level too deep (`$type<MessageChannel[]>()` on `.array()`); read here as
 * what the database holds, a list of channel names.
 */
function channelsOf(value: unknown): MessageChannel[] {
  return (Array.isArray(value) ? value : []).filter(isMessageChannel);
}

function iso(value: Date | string | null | undefined): string | null {
  if (value === null || value === undefined) return null;
  return new Date(value).toISOString();
}

/** One row's figures by state, from `campaign_recipients` (the list shows them beside each campaign). */
function recipientTallies(campaignIds: readonly string[]) {
  return getDb()
    .select({
      campaignId: campaignRecipients.campaignId,
      recipients: count().as("recipients"),
      sent: sql<number>`count(*) filter (where ${campaignRecipients.status} in ('sent', 'delivered'))`.mapWith(Number).as("sent"),
      failed: sql<number>`count(*) filter (where ${campaignRecipients.status} = 'failed')`.mapWith(Number).as("failed"),
      skipped: sql<number>`count(*) filter (where ${campaignRecipients.status} = 'skipped')`.mapWith(Number).as("skipped"),
    })
    .from(campaignRecipients)
    .where(inArray(campaignRecipients.campaignId, [...campaignIds]))
    .groupBy(campaignRecipients.campaignId);
}

/** The Campaigns list: newest first, of one kind (one-off by default), optionally of one state. */
export async function listCampaignSummaries(filter: CampaignListFilter = {}): Promise<CampaignListPage> {
  const kind = filter.kind ?? "one_off";
  const pageSize = Math.min(Math.max(Math.trunc(filter.pageSize ?? 25), 1), 100);
  const page = Math.max(Math.trunc(filter.page ?? 1), 1);
  const ofKind = eq(campaigns.kind, kind);
  const where = filter.status ? and(ofKind, eq(campaigns.status, filter.status)) : ofKind;
  const db = getDb();

  const [found, [{ total }], states] = await Promise.all([
    db
      .select()
      .from(campaigns)
      .where(where)
      .orderBy(desc(campaigns.createdAt), desc(campaigns._id))
      .limit(pageSize)
      .offset((page - 1) * pageSize),
    db.select({ total: count() }).from(campaigns).where(where),
    db.select({ status: campaigns.status, n: count() }).from(campaigns).where(ofKind).groupBy(campaigns.status),
  ]);

  const tallies = found.length > 0 ? new Map((await recipientTallies(found.map((row) => row._id))).map((row) => [row.campaignId, row])) : new Map();
  return {
    rows: found.map((row) => {
      const tally = tallies.get(row._id);
      return {
        id: row._id,
        kind: row.kind,
        name: row.name,
        channels: channelsOf(row.channels),
        status: row.status,
        scheduledAt: iso(row.scheduledAt),
        startedAt: iso(row.startedAt),
        finishedAt: iso(row.finishedAt),
        createdAt: iso(row.createdAt)!,
        recipients: Number(tally?.recipients ?? 0),
        sent: Number(tally?.sent ?? 0),
        failed: Number(tally?.failed ?? 0),
        skipped: Number(tally?.skipped ?? 0),
      };
    }),
    total: Number(total),
    page,
    pageSize,
    byStatus: Object.fromEntries(states.map((row) => [row.status, Number(row.n)])),
  };
}

// ---------------------------------------------------------------------------
// The results page

/** One channel's (or all channels') figures. */
export interface CampaignCounts {
  /** Every recipient row: everyone the audience held on this channel. */
  chosen: number;
  /** `pending` (not reached yet) or `queued` (in the outbox). */
  waiting: number;
  /** Sent or delivered: the provider took it. */
  sent: number;
  /** The carrier says it arrived (SMS only). */
  delivered: number;
  failed: number;
  skipped: number;
  skipReasons: Record<CampaignSkipReason, number>;
}

export interface CampaignSmsParts {
  /** Texts that went (queued, sent or delivered) whose history row still says what they were billed as. */
  texts: number;
  /** The parts those texts were billed as. */
  parts: number;
  /** Texts that went whose history row is gone (housekeeping, P19) or never said: not in `parts`. */
  unknown: number;
}

export interface CampaignCameBack {
  /** N: the days after a customer's first message a sale counts in. */
  days: number;
  /** The customers reached: handed to the outbox and not failed. */
  reached: number;
  /** Of them, those with a sale (not voided) within the window. */
  customers: number;
  /** Those sales. */
  sales: number;
  /** What they came to (each sale's total). */
  total: number;
  /** The window of the last one reached has not closed yet: the figures may still grow. */
  open: boolean;
}

export interface CampaignResults {
  campaign: {
    id: string;
    kind: CampaignKind;
    name: string;
    channels: MessageChannel[];
    status: CampaignStatus;
    templateId: string | null;
    templateName: string | null;
    scheduledAt: string | null;
    startedAt: string | null;
    finishedAt: string | null;
    pausedReason: string | null;
    createdAt: string;
    createdByName: string | null;
  };
  total: CampaignCounts;
  byChannel: Partial<Record<MessageChannel, CampaignCounts>>;
  /** Different customers in the audience, and how many of them at least one message went to. */
  people: { chosen: number; reached: number };
  /** Null when the campaign sends no SMS. */
  sms: CampaignSmsParts | null;
  /** Null when the viewer may not read sales (P11). */
  cameBack: CampaignCameBack | null;
  /** The coupon its words carry (W4-A); null: none. */
  coupon: CampaignCouponResult | null;
}

/** "Used the code" (§4.10 "ফলাফল"): who of those reached used the campaign's coupon. */
export interface CampaignCouponResult {
  couponId: string;
  /** Null: the coupon was deleted since. */
  name: string | null;
  /** The shared code; null: per-person codes only. */
  code: string | null;
  perPerson: boolean;
  /** Per-person codes made for its recipients. */
  codesMade: number;
  /**
   * Uses still standing (a void or a full return gives one back): of a code
   * made for this campaign, or of the shared code by someone it reached, after
   * their message. Null when the viewer may not read sales (P11); for someone
   * limited to some branches, their branches' sales only (P20).
   */
  used: { customers: number; uses: number; discount: number; salesTotal: number } | null;
}

function emptyCounts(): CampaignCounts {
  return {
    chosen: 0,
    waiting: 0,
    sent: 0,
    delivered: 0,
    failed: 0,
    skipped: 0,
    skipReasons: Object.fromEntries(CAMPAIGN_SKIP_REASONS.map((reason) => [reason, 0])) as Record<CampaignSkipReason, number>,
  };
}

function addTo(counts: CampaignCounts, status: CampaignRecipientStatus, skipReason: CampaignSkipReason | null, n: number): void {
  counts.chosen += n;
  if (status === "pending" || status === "queued") counts.waiting += n;
  if (status === "sent" || status === "delivered") counts.sent += n;
  if (status === "delivered") counts.delivered += n;
  if (status === "failed") counts.failed += n;
  if (status === "skipped") {
    counts.skipped += n;
    if (skipReason) counts.skipReasons[skipReason] += n;
  }
}

/** The days a "came back" window may be: the settings' bounds. */
export function returnWindowDaysOf(requested: unknown, fallback: number): number {
  const value = typeof requested === "string" && requested.trim() !== "" ? Number(requested) : requested;
  if (typeof value !== "number" || !Number.isInteger(value)) return fallback;
  const { min, max } = MARKETING_BOUNDS.returnWindowDays;
  return Math.min(Math.max(value, min), max);
}

async function campaignOf(campaignId: string) {
  if (!isValidId(campaignId)) throw new NotFoundError("Campaign");
  const [row] = await getDb()
    .select({ campaign: campaigns, templateName: messageTemplates.name, createdByName: users.name })
    .from(campaigns)
    .leftJoin(messageTemplates, eq(messageTemplates._id, campaigns.templateId))
    .leftJoin(users, eq(users.id, campaigns.createdBy))
    .where(eq(campaigns._id, campaignId.toLowerCase()))
    .limit(1);
  if (!row) throw new NotFoundError("Campaign");
  return row;
}

/**
 * The customers reached and how they came back, in one pass: each reached
 * customer's first message (`min(queued_at)` over their channels), then
 * their sales after it and no later than N days on, at the viewer's branches.
 * A sale counts once, however many channels reached its customer.
 */
async function cameBackOf(campaignId: string, days: number, viewer: SegmentViewer, now: Date): Promise<CampaignCameBack> {
  const window = sql`(${days} * interval '1 day')`;
  const branches = inBranches({ locationIds: viewer.locationIds, registerIds: null }, sales.locationId);
  const reached = getDb()
    .select({
      customerId: campaignRecipients.customerId,
      firstAt: sql<Date>`min(${campaignRecipients.queuedAt})`.as("first_at"),
    })
    .from(campaignRecipients)
    .where(
      and(
        eq(campaignRecipients.campaignId, campaignId),
        inArray(campaignRecipients.status, [...REACHED]),
        isNotNull(campaignRecipients.queuedAt),
      ),
    )
    .groupBy(campaignRecipients.customerId)
    .as("reached");

  const [row] = await getDb()
    .select({
      reached: sql<number>`count(distinct ${reached.customerId})`.mapWith(Number),
      customers: sql<number>`count(distinct ${sales.customerId})`.mapWith(Number),
      sales: sql<number>`count(${sales._id})`.mapWith(Number),
      total: sql<number>`coalesce(sum(${sales.total}), 0)`.mapWith(Number),
      lastFirstAt: sql<Date | null>`max(${reached.firstAt})`,
    })
    .from(reached)
    .leftJoin(
      sales,
      and(
        eq(sales.customerId, reached.customerId),
        sql`${sales.status} <> 'voided'`,
        sql`${sales.soldAt} >= ${reached.firstAt}`,
        sql`${sales.soldAt} < ${reached.firstAt} + ${window}`,
        branches,
      ),
    );

  const last = row?.lastFirstAt ? new Date(row.lastFirstAt) : null;
  return {
    days,
    reached: Number(row?.reached ?? 0),
    customers: Number(row?.customers ?? 0),
    sales: Number(row?.sales ?? 0),
    total: Number(row?.total ?? 0),
    open: last !== null && last.getTime() + days * DAY_MS > now.getTime(),
  };
}

/**
 * The campaign's coupon and its uses: a redemption counts when its code was
 * made for this campaign, or when it is the shared code used by a customer
 * the campaign reached, at or after their first message.
 */
async function couponResultOf(campaignId: string, choice: CampaignCoupon, viewer: SegmentViewer): Promise<CampaignCouponResult> {
  const db = getDb();
  const [[coupon], [made]] = await Promise.all([
    db.select({ name: coupons.name, code: coupons.code }).from(coupons).where(eq(coupons._id, choice.couponId)).limit(1),
    db.select({ n: count() }).from(couponCodes).where(eq(couponCodes.campaignId, campaignId)),
  ]);
  let used: CampaignCouponResult["used"] = null;
  if (viewer.sales) {
    const branches = inBranches({ locationIds: viewer.locationIds, registerIds: null }, couponRedemptions.locationId);
    const [row] = await db
      .select({
        customers: sql<number>`count(distinct ${couponRedemptions.customerId})`.mapWith(Number),
        uses: count(),
        discount: sql<number>`coalesce(sum(${couponRedemptions.amount}), 0)`.mapWith(Number),
        salesTotal: sql<number>`coalesce(sum(${sales.total}), 0)`.mapWith(Number),
      })
      .from(couponRedemptions)
      .innerJoin(sales, eq(sales._id, couponRedemptions.saleId))
      .where(
        and(
          isNull(couponRedemptions.releasedAt),
          branches,
          or(
            sql`${couponRedemptions.code} in (select ${couponCodes.code} from ${couponCodes} where ${couponCodes.campaignId} = ${campaignId})`,
            and(
              eq(couponRedemptions.couponId, choice.couponId),
              sql`exists (select 1 from ${campaignRecipients} where ${campaignRecipients.campaignId} = ${campaignId} and ${campaignRecipients.customerId} = ${couponRedemptions.customerId} and ${inArray(campaignRecipients.status, [...REACHED])} and ${campaignRecipients.queuedAt} <= ${couponRedemptions.at})`,
            ),
          ),
        ),
      );
    used = {
      customers: Number(row?.customers ?? 0),
      uses: Number(row?.uses ?? 0),
      discount: Number(row?.discount ?? 0),
      salesTotal: Number(row?.salesTotal ?? 0),
    };
  }
  return {
    couponId: choice.couponId,
    name: coupon?.name ?? null,
    code: coupon?.code ?? null,
    perPerson: choice.perPerson,
    codesMade: Number(made?.n ?? 0),
    used,
  };
}

/** What one campaign came to, for `viewer`; `days` overrides `marketing.returnWindowDays`. */
export async function campaignResults(
  campaignId: string,
  viewer: SegmentViewer,
  options: { days?: number; now?: Date } = {},
): Promise<CampaignResults> {
  const { campaign, templateName, createdByName } = await campaignOf(campaignId);
  const id = campaign._id;
  const db = getDb();

  const [tallies, people, smsRows] = await Promise.all([
    db
      .select({
        channel: campaignRecipients.channel,
        status: campaignRecipients.status,
        skipReason: campaignRecipients.skipReason,
        n: count(),
      })
      .from(campaignRecipients)
      .where(eq(campaignRecipients.campaignId, id))
      .groupBy(campaignRecipients.channel, campaignRecipients.status, campaignRecipients.skipReason),
    db
      .select({
        chosen: sql<number>`count(distinct ${campaignRecipients.customerId})`.mapWith(Number),
        reached: sql<number>`count(distinct ${campaignRecipients.customerId}) filter (where ${inArray(campaignRecipients.status, [...REACHED])})`.mapWith(
          Number,
        ),
      })
      .from(campaignRecipients)
      .where(eq(campaignRecipients.campaignId, id)),
    db
      .select({
        texts: sql<number>`count(*) filter (where ${customerMessages.segments} is not null)`.mapWith(Number),
        parts: sql<number>`coalesce(sum(${customerMessages.segments}), 0)`.mapWith(Number),
        unknown: sql<number>`count(*) filter (where ${customerMessages.segments} is null)`.mapWith(Number),
      })
      .from(campaignRecipients)
      .leftJoin(customerMessages, eq(customerMessages._id, campaignRecipients.customerMessageId))
      .where(and(eq(campaignRecipients.campaignId, id), eq(campaignRecipients.channel, "sms"), inArray(campaignRecipients.status, [...REACHED]))),
  ]);

  const total = emptyCounts();
  const byChannel: Partial<Record<MessageChannel, CampaignCounts>> = {};
  const channels = channelsOf(campaign.channels);
  for (const channel of MESSAGE_CHANNELS) if (channels.includes(channel)) byChannel[channel] = emptyCounts();
  for (const row of tallies) {
    const n = Number(row.n);
    addTo(total, row.status, row.skipReason, n);
    addTo((byChannel[row.channel] ??= emptyCounts()), row.status, row.skipReason, n);
  }

  let cameBack: CampaignCameBack | null = null;
  if (viewer.sales) {
    const settings = await getSettingsLean();
    const fallback = normalizeMarketingSettings((settings as { marketing?: unknown }).marketing).returnWindowDays;
    cameBack = await cameBackOf(id, returnWindowDaysOf(options.days, fallback), viewer, options.now ?? new Date());
  }

  const sendsSms = channels.includes("sms") || byChannel.sms !== undefined;
  const couponChoice = campaignCouponOf(campaign.audience);
  return {
    campaign: {
      id,
      kind: campaign.kind,
      name: campaign.name,
      channels,
      status: campaign.status,
      templateId: campaign.templateId,
      templateName: templateName ?? null,
      scheduledAt: iso(campaign.scheduledAt),
      startedAt: iso(campaign.startedAt),
      finishedAt: iso(campaign.finishedAt),
      pausedReason: campaign.pausedReason,
      createdAt: iso(campaign.createdAt)!,
      createdByName: createdByName ?? null,
    },
    total,
    byChannel,
    people: { chosen: Number(people[0]?.chosen ?? 0), reached: Number(people[0]?.reached ?? 0) },
    sms: sendsSms
      ? { texts: Number(smsRows[0]?.texts ?? 0), parts: Number(smsRows[0]?.parts ?? 0), unknown: Number(smsRows[0]?.unknown ?? 0) }
      : null,
    cameBack,
    coupon: couponChoice ? await couponResultOf(id, couponChoice, viewer) : null,
  };
}

// ---------------------------------------------------------------------------
// The recipient list and its CSV

export interface CampaignRecipientRow {
  customerId: string;
  customerName: string;
  channel: MessageChannel;
  /** The number or address when the audience was fixed; null: they had none. */
  to: string | null;
  status: CampaignRecipientStatus;
  skipReason: CampaignSkipReason | null;
  queuedAt: string | null;
  updatedAt: string;
  /** What the outbox said when it failed, from the message history. */
  error: string | null;
}

export interface CampaignRecipientFilter {
  status?: CampaignRecipientStatus;
  channel?: MessageChannel;
}

export interface CampaignRecipientPage {
  rows: CampaignRecipientRow[];
  total: number;
  page: number;
  pageSize: number;
}

export const RECIPIENT_PAGE_SIZE = 50;
/** The most rows one CSV holds. */
export const RECIPIENT_EXPORT_MAX = 100_000;

export function isRecipientStatus(value: unknown): value is CampaignRecipientStatus {
  return typeof value === "string" && (CAMPAIGN_RECIPIENT_STATUSES as readonly string[]).includes(value);
}

export function isMessageChannel(value: unknown): value is MessageChannel {
  return typeof value === "string" && (MESSAGE_CHANNELS as readonly string[]).includes(value);
}

function recipientWhere(campaignId: string, filter: CampaignRecipientFilter): SQL {
  return and(
    eq(campaignRecipients.campaignId, campaignId),
    filter.status ? eq(campaignRecipients.status, filter.status) : undefined,
    filter.channel ? eq(campaignRecipients.channel, filter.channel) : undefined,
  )!;
}

function recipientRows(campaignId: string, filter: CampaignRecipientFilter) {
  return getDb()
    .select({
      customerId: campaignRecipients.customerId,
      customerName: customers.name,
      channel: campaignRecipients.channel,
      to: campaignRecipients.to,
      status: campaignRecipients.status,
      skipReason: campaignRecipients.skipReason,
      queuedAt: campaignRecipients.queuedAt,
      updatedAt: campaignRecipients.updatedAt,
      error: customerMessages.error,
    })
    .from(campaignRecipients)
    .innerJoin(customers, eq(customers._id, campaignRecipients.customerId))
    .leftJoin(customerMessages, eq(customerMessages._id, campaignRecipients.customerMessageId))
    .where(recipientWhere(campaignId, filter))
    .orderBy(asc(customers.name), asc(campaignRecipients.customerId), asc(campaignRecipients.channel));
}

function toRow(row: Awaited<ReturnType<typeof recipientRows>>[number]): CampaignRecipientRow {
  return {
    customerId: row.customerId,
    customerName: row.customerName,
    channel: row.channel,
    to: row.to,
    status: row.status,
    skipReason: row.skipReason,
    queuedAt: iso(row.queuedAt),
    updatedAt: iso(row.updatedAt)!,
    error: row.status === "failed" ? (row.error ?? null) : null,
  };
}

/** One page of who a campaign went to, by name, optionally of one state or channel. */
export async function campaignRecipientPage(campaignId: string, filter: CampaignRecipientFilter & { page?: number } = {}): Promise<CampaignRecipientPage> {
  const { campaign } = await campaignOf(campaignId);
  const page = Math.max(Math.trunc(filter.page ?? 1), 1);
  const [found, [{ total }]] = await Promise.all([
    recipientRows(campaign._id, filter)
      .limit(RECIPIENT_PAGE_SIZE)
      .offset((page - 1) * RECIPIENT_PAGE_SIZE),
    getDb().select({ total: count() }).from(campaignRecipients).where(recipientWhere(campaign._id, filter)),
  ]);
  return { rows: found.map(toRow), total: Number(total), page, pageSize: RECIPIENT_PAGE_SIZE };
}

const CSV_HEADERS = ["Customer", "Channel", "Phone or email", "Status", "Skip reason", "Queued at", "Last change", "Error"];

/** The recipient list as CSV lines (header first), the filter the page shows; at most `RECIPIENT_EXPORT_MAX` rows. */
export async function campaignRecipientCsv(
  campaignId: string,
  filter: CampaignRecipientFilter = {},
): Promise<{ name: string; header: string[]; rows: unknown[][]; count: number; truncated: boolean }> {
  const { campaign } = await campaignOf(campaignId);
  const found = await recipientRows(campaign._id, filter).limit(RECIPIENT_EXPORT_MAX + 1);
  const truncated = found.length > RECIPIENT_EXPORT_MAX;
  const rows = found.slice(0, RECIPIENT_EXPORT_MAX).map(toRow);
  return {
    name: campaign.name,
    header: CSV_HEADERS,
    rows: rows.map((row) => [row.customerName, row.channel, row.to ?? "", row.status, row.skipReason ?? "", row.queuedAt ?? "", row.updatedAt, row.error ?? ""]),
    count: rows.length,
    truncated,
  };
}

// ---------------------------------------------------------------------------
// The due reminders' results (CRM 2 P27)
// ---------------------------------------------------------------------------

/** CRM 2 P27: the days after a due reminder a payment counts in. */
export const DUE_REMINDER_PAID_WINDOW_DAYS = 7;

export interface DueReminderResults {
  /** The period read, as business days; "" for an open end. */
  from: string;
  to: string;
  days: number;
  currency: string;
  /** Different customers posify reminded in the period (handed to the outbox, not failed). */
  reached: number;
  /** The same, by the step's words; someone moved up a step in the period counts under each. */
  byStep: Record<DueStepTemplateEvent, number>;
  /** Null when the viewer may not read customers' dues. */
  paid: {
    /** Of those reminded, those who paid within `days` after a reminder. */
    customers: number;
    /** Those payments: receipts still standing, at the viewer's branches. */
    receipts: number;
    total: number;
    /** The window of the last reminder has not closed yet: the figures may still grow. */
    open: boolean;
  } | null;
}

/**
 * What the automatic due reminders came to (P27), for the "Due reminders" row
 * of Campaigns → Automatic: the customers they reached in the period (the
 * message history, `customer_messages`, of posify's own reminders; one sent by
 * hand from Receivables is a `service` message and is not counted), and of
 * them who paid within `DUE_REMINDER_PAID_WINDOW_DAYS` after a reminder, and
 * how much (customer receipts not reversed, at the viewer's branches, P20).
 * Like "came back" (P23), it does not prove the reminder brought the money.
 * History older than `historyMonths` is gone (P19), so are its reminders here.
 */
export async function dueReminderResults(
  viewer: SegmentViewer,
  period: { from?: string; to?: string } = {},
  options: { now?: Date } = {},
): Promise<DueReminderResults> {
  const now = options.now ?? new Date();
  const settings = await getSettingsLean();
  const timezone = resolveTimeZone(settings.general?.timezone);
  const currency = String(settings.general?.defaultCurrency || "USD").toUpperCase();
  const from = period.from ?? "";
  const to = period.to ?? "";
  const days = DUE_REMINDER_PAID_WINDOW_DAYS;
  const db = getDb();

  const reminders = and(
    eq(customerMessages.kind, "automatic"),
    inArray(customerMessages.event, [...DUE_STEP_TEMPLATE_EVENTS]),
    inArray(customerMessages.status, ["queued", "sent", "delivered"]),
    from ? sql`${customerMessages.createdAt} >= ${dayStart(from, timezone)}` : undefined,
    to ? sql`${customerMessages.createdAt} < ${dayStart(addDays(to, 1), timezone)}` : undefined,
  );
  const byEvent = await db
    .select({ event: customerMessages.event, customers: sql<number>`count(distinct ${customerMessages.customerId})`.mapWith(Number) })
    .from(customerMessages)
    .where(reminders)
    .groupBy(customerMessages.event);
  const [all] = await db
    .select({
      customers: sql<number>`count(distinct ${customerMessages.customerId})`.mapWith(Number),
      lastAt: sql<Date | null>`max(${customerMessages.createdAt})`,
    })
    .from(customerMessages)
    .where(reminders);
  const byStep = Object.fromEntries(DUE_STEP_TEMPLATE_EVENTS.map((event) => [event, 0])) as Record<DueStepTemplateEvent, number>;
  for (const row of byEvent) if (row.event && row.event in byStep) byStep[row.event as DueStepTemplateEvent] = row.customers;

  let paid: DueReminderResults["paid"] = null;
  if (viewer.dues) {
    const window = sql`(${days} * interval '1 day')`;
    // A receipt counts once, however many reminders came before it.
    const [row] = await db
      .select({
        customers: sql<number>`count(distinct ${customerReceipts.customerId})`.mapWith(Number),
        receipts: sql<number>`count(*)`.mapWith(Number),
        total: sql<number>`coalesce(sum(${customerReceipts.amount}), 0)`.mapWith(Number),
      })
      .from(customerReceipts)
      .where(
        and(
          eq(customerReceipts.status, "posted"),
          inBranches({ locationIds: viewer.locationIds, registerIds: null }, customerReceipts.locationId),
          sql`exists (select 1 from ${customerMessages} where ${and(
            reminders,
            sql`${customerMessages.customerId} = ${customerReceipts.customerId}`,
            sql`${customerReceipts.receivedAt} >= ${customerMessages.createdAt}`,
            sql`${customerReceipts.receivedAt} < ${customerMessages.createdAt} + ${window}`,
          )})`,
        ),
      );
    const last = all?.lastAt ? new Date(all.lastAt) : null;
    paid = {
      customers: Number(row?.customers ?? 0),
      receipts: Number(row?.receipts ?? 0),
      total: Number(row?.total ?? 0),
      open: last !== null && last.getTime() + days * DAY_MS > now.getTime(),
    };
  }
  return { from, to, days, currency, reached: Number(all?.customers ?? 0), byStep, paid };
}
