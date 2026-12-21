import "server-only";

import { and, eq, gte, inArray, ne, notInArray, or, isNull, sql, type SQL } from "drizzle-orm";
import { alias } from "drizzle-orm/pg-core";
import * as z from "zod";
import { NotFoundError, ValidationError } from "@/lib/api/errors";
import type { CampaignSkipReason, ConsentState, MessageChannel } from "@/lib/marketing/marketing-values";
import { SegmentRulesSchema, isEmptyRules, parseSegmentRules, type SegmentRules } from "@/lib/marketing/segment-rules";
import { buildSegmentWhere, segmentRulesOf, type SegmentViewer } from "@/lib/marketing/segments";
import { partyDefaultsFrom, type PartySettingsSource } from "@/lib/parties/party-settings";
import { getDb } from "@/lib/pg/client";
import { customerMessages } from "@/lib/pg/schema/marketing";
import { customers } from "@/lib/pg/schema/parties";
import { normalizeMarketingSettings, type MarketingSettings } from "@/lib/settings/sections/marketing";
import { normalizePhoneNumber } from "@/lib/sms/phone";

/**
 * A campaign's audience (docs/CRM_PLAN.md §4.6 step 1, P20): who an offer is
 * for, before consent. Its parts are ANDed: the wizard's filters (tier,
 * group, tag, branch, consent: the segment rules' own shape), a saved
 * segment, and customers picked from the list. `everyone` alone is the whole
 * customer list. Archived customers are never in it, and someone limited to
 * some branches reaches only the customers who bought at one of theirs
 * (both from `buildSegmentWhere`).
 *
 * Then, per channel, why someone is left out (`recipientsFor`): no phone
 * number or address, a number marked not working, said no, never asked, or
 * the frequency cap (P16b). What is left is who the offer goes to.
 */

/** The most customers one campaign may pick by hand from the list. */
export const MAX_PICKED_CUSTOMERS = 5000;

const recordId = z
  .string()
  .regex(/^[0-9a-f]{24}$/i, "Not a valid id")
  .transform((value) => value.toLowerCase());

export interface CampaignAudience {
  /** The whole customer list: must be said, never assumed from nothing. */
  everyone?: boolean;
  /** The wizard's filters, in the segment rules' shape. */
  rules?: SegmentRules;
  segmentId?: string;
  /** Picked from the list (its bulk "Send message"). */
  customerIds?: string[];
}

export const CampaignAudienceSchema = z
  .object({
    everyone: z.boolean().optional(),
    // Empty filters say nothing: the segment schema refuses them, so they are dropped first.
    rules: z
      .unknown()
      .optional()
      .transform((value, context) => {
        if (value === undefined || value === null) return undefined;
        if (typeof value === "object" && !Array.isArray(value) && Object.keys(value).length === 0) return undefined;
        const parsed = SegmentRulesSchema.safeParse(value);
        if (!parsed.success) {
          for (const issue of parsed.error.issues) context.addIssue({ ...issue, code: "custom", path: ["rules", ...issue.path] } as never);
          return z.NEVER;
        }
        return isEmptyRules(parsed.data) ? undefined : parsed.data;
      }),
    segmentId: recordId.optional(),
    customerIds: z
      .array(recordId)
      .max(MAX_PICKED_CUSTOMERS, `At most ${MAX_PICKED_CUSTOMERS} customers`)
      .transform((ids) => [...new Set(ids)])
      .optional(),
  })
  .strict()
  .transform((audience): CampaignAudience => {
    const out: CampaignAudience = {};
    if (audience.rules) out.rules = audience.rules;
    if (audience.segmentId) out.segmentId = audience.segmentId;
    if (audience.customerIds && audience.customerIds.length > 0) out.customerIds = audience.customerIds;
    if (Object.keys(out).length === 0 && audience.everyone) out.everyone = true;
    return out;
  })
  .refine((audience) => Object.keys(audience).length > 0, {
    message: "Choose who it goes to: filters, a segment, picked customers, or everyone",
    path: ["_root"],
  });

/** An audience as stored on a campaign row, read back; null when it no longer passes (a row not saved through the API). */
export function parseCampaignAudience(raw: unknown): CampaignAudience | null {
  const parsed = CampaignAudienceSchema.safeParse(raw);
  return parsed.success ? parsed.data : null;
}

/** The SQL condition on `customers` for an audience, seen by `viewer` (P20). Throws for a segment that is gone. */
export async function audienceWhere(
  audience: CampaignAudience,
  viewer: SegmentViewer,
  context: { loyalty: unknown; now?: Date },
): Promise<SQL> {
  const conditions: SQL[] = [buildSegmentWhere(audience.rules ?? {}, viewer, context)];
  if (audience.segmentId) {
    const rules = await segmentRulesOf(audience.segmentId);
    if (rules === undefined) throw new NotFoundError("Segment");
    // A segment whose rules no longer read matches nobody (lib/marketing/segments.ts).
    conditions.push(buildSegmentWhere(rules ?? parseSegmentRules(null), viewer, context));
  }
  if (audience.customerIds) conditions.push(inArray(customers._id, audience.customerIds));
  return and(...conditions)!;
}

/** What the fixing and the counting read of each customer in an audience. */
interface AudienceRow {
  id: string;
  phone: string | null;
  email: string | null;
  smsConsent: ConsentState;
  emailConsent: ConsentState;
  recentOffers: number;
}

/** One customer and channel, and why they are left out (null: the offer goes to `to`). */
export interface AudienceRecipient {
  customerId: string;
  channel: MessageChannel;
  to: string | null;
  skipReason: CampaignSkipReason | null;
}

/**
 * The offers a customer received in the last `days` days, counted once per
 * campaign (an offer by SMS and email is one offer), failed ones left out.
 * `exceptCampaignId`: the campaign being sent does not count against itself.
 */
export function recentOffersSql(since: Date, exceptCampaignId?: string | null): SQL<number> {
  const m = alias(customerMessages, "recent_offers");
  const table = sql`${customerMessages} as ${sql.identifier("recent_offers")}`;
  const where = and(
    eq(m.customerId, customers._id),
    eq(m.kind, "promotional"),
    notInArray(m.status, ["failed", "cancelled"]),
    gte(m.createdAt, since),
    exceptCampaignId ? or(isNull(m.campaignId), ne(m.campaignId, exceptCampaignId)) : undefined,
  );
  return sql<number>`(select count(distinct coalesce(${m.campaignId}, ${m._id}))::int from ${table} where ${where})`;
}

/** Why someone is left out on one channel, or null (`subscribed`, reachable, under the cap). */
export function skipReasonFor(params: {
  to: string | null;
  consent: ConsentState;
  recentOffers: number;
  frequencyCap: MarketingSettings["frequencyCap"];
}): CampaignSkipReason | null {
  if (params.consent === "invalid") return "invalid";
  if (!params.to) return "no_address";
  if (params.consent === "unsubscribed") return "unsubscribed";
  if (params.consent !== "subscribed") return "no_consent";
  if (params.frequencyCap.count > 0 && params.recentOffers >= params.frequencyCap.count) return "frequency";
  return null;
}

/** A customer's address on a channel, as the outbox wants it: an E.164 number, a lower-cased email. */
export function channelAddress(channel: MessageChannel, row: { phone: string | null; email: string | null }, defaultCountry: string | null): string | null {
  if (channel === "sms") return row.phone ? normalizePhoneNumber(row.phone, { defaultCountry }) || null : null;
  const email = row.email?.trim().toLowerCase();
  return email && email.includes("@") ? email : null;
}

/**
 * Every customer of an audience on each channel, with why they are left out.
 * One row per customer and channel, as `campaign_recipients` holds them.
 */
export async function recipientsFor(params: {
  audience: CampaignAudience;
  channels: readonly MessageChannel[];
  viewer: SegmentViewer;
  settings: PartySettingsSource & { loyalty?: unknown; marketing?: unknown };
  now?: Date;
  /** The campaign being fixed: its own messages never count against it. */
  campaignId?: string | null;
}): Promise<AudienceRecipient[]> {
  const now = params.now ?? new Date();
  const marketing = normalizeMarketingSettings(params.settings.marketing);
  if (params.channels.length === 0) throw new ValidationError({ channels: ["Choose SMS, email or both"] });
  const where = await audienceWhere(params.audience, params.viewer, { loyalty: params.settings.loyalty, now });
  const since = new Date(now.getTime() - marketing.frequencyCap.days * 86_400_000);
  const rows: AudienceRow[] = await getDb()
    .select({
      id: customers._id,
      phone: customers.phone,
      email: customers.email,
      smsConsent: customers.smsConsent,
      emailConsent: customers.emailConsent,
      recentOffers: recentOffersSql(since, params.campaignId),
    })
    .from(customers)
    .where(where)
    .orderBy(customers._id);
  const { defaultCountry } = partyDefaultsFrom(params.settings);
  const out: AudienceRecipient[] = [];
  for (const row of rows) {
    for (const channel of params.channels) {
      const to = channelAddress(channel, row, defaultCountry);
      out.push({
        customerId: row.id,
        channel,
        to,
        skipReason: skipReasonFor({
          to,
          consent: channel === "sms" ? row.smsConsent : row.emailConsent,
          recentOffers: Number(row.recentOffers) || 0,
          frequencyCap: marketing.frequencyCap,
        }),
      });
    }
  }
  return out;
}

export interface ChannelCount {
  /** Who it goes to on this channel. */
  send: number;
  skipped: Partial<Record<CampaignSkipReason, number>>;
}

export interface AudienceCount {
  /** The customers matched, before consent. */
  customers: number;
  /** Customers reached on at least one channel. */
  reached: number;
  channels: Partial<Record<MessageChannel, ChannelCount>>;
}

/** The wizard's live count (§4.6 step 4): matched, then per channel sent and left out by reason. */
export function countRecipients(recipients: readonly AudienceRecipient[], channels: readonly MessageChannel[]): AudienceCount {
  const customersSeen = new Set<string>();
  const reached = new Set<string>();
  const byChannel: Partial<Record<MessageChannel, ChannelCount>> = {};
  for (const channel of channels) byChannel[channel] = { send: 0, skipped: {} };
  for (const row of recipients) {
    customersSeen.add(row.customerId);
    const count = byChannel[row.channel]!;
    if (row.skipReason) count.skipped[row.skipReason] = (count.skipped[row.skipReason] ?? 0) + 1;
    else {
      count.send += 1;
      reached.add(row.customerId);
    }
  }
  return { customers: customersSeen.size, reached: reached.size, channels: byChannel };
}
