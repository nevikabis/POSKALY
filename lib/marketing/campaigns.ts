import "server-only";

import { and, count, desc, eq, inArray } from "drizzle-orm";
import * as z from "zod";
import { ConflictError, NotFoundError, ValidationError } from "@/lib/api/errors";
import { audit, type AuditContext } from "@/lib/audit";
import { resolveTimeZone } from "@/lib/dates/business-time";
import { isEmailDeliveryConfigured } from "@/lib/email/email";
import { isValidId } from "@/lib/ids";
import {
  CampaignAudienceSchema,
  countRecipients,
  parseCampaignAudience,
  recipientsFor,
  type AudienceCount,
  type CampaignAudience,
} from "@/lib/marketing/audience";
import {
  assertMessageCoupon,
  campaignCouponOf,
  CampaignCouponSchema,
  withCampaignCoupon,
  type CampaignCoupon,
  type MessageCoupon,
} from "@/lib/marketing/campaign-coupons";
import {
  CAMPAIGN_STATUSES,
  MESSAGE_CHANNELS,
  type CampaignStatus,
  type MessageChannel,
} from "@/lib/marketing/marketing-values";
import type { SegmentViewer } from "@/lib/marketing/segments";
import { firstSendableAt, inQuietHours, smsOptOutLine, type SmsCarrier } from "@/lib/marketing/send-limits";
import { templateLocales } from "@/lib/marketing/templates";
import { notificationTranslator } from "@/lib/notifications/notification-text";
import { getDb } from "@/lib/pg/client";
import { users } from "@/lib/pg/schema/identity";
import { campaignRecipients, campaigns, messageTemplates, type MessageTemplateContent } from "@/lib/pg/schema/marketing";
import { runTransaction } from "@/lib/pg/transaction";
import { resolveSmsSender } from "@/lib/settings/credentials";
import { normalizeMarketingSettings } from "@/lib/settings/sections/marketing";
import { getSettingsLean } from "@/lib/settings/settings-store";
import type { ISettingsData } from "@/lib/settings/settings-types";
import { isSmsReady } from "@/lib/sms/sms-verification";

/**
 * One-off campaigns (docs/CRM_PLAN.md §4.6, Phase 3A): an offer written once
 * and sent to an audience. A campaign is made as a draft, then scheduled or
 * started. Starting fixes it (step 1): who it goes to on each channel, with
 * why anyone is left out, goes into `campaign_recipients`, and the words are
 * frozen in `content_snapshot`; someone who agrees to offers later is not
 * added. The engine (lib/marketing/campaign-send.ts) then sends a batch a
 * minute. Pausing stops the engine at the next batch; cancelling stops it for
 * good: what was sent stays sent, what was waiting stays `pending` under a
 * cancelled campaign and never goes.
 *
 * Someone limited to some branches (P20) reaches only their branches'
 * customers: the audience keeps the scope of whoever scheduled or started it,
 * and the engine fixes a scheduled one with that scope.
 */

export const CAMPAIGN_NAME_MAX = 120;

/** What may still change: a campaign that has not started. */
const EDITABLE: readonly CampaignStatus[] = ["draft", "scheduled"];
/** What may be cancelled: anything not finished. */
const CANCELLABLE: readonly CampaignStatus[] = ["draft", "scheduled", "sending", "paused"];

/** Why a campaign was paused: by a person, or by the daily SMS cap (it goes on by itself the next day). */
export type CampaignPauseReason = "manual" | "daily_cap";

const recordId = z
  .string()
  .regex(/^[0-9a-f]{24}$/i, "Not a valid id")
  .transform((value) => value.toLowerCase());

const channelsSchema = z
  .array(z.enum(MESSAGE_CHANNELS))
  .min(1, "Choose SMS, email or both")
  .transform((channels) => MESSAGE_CHANNELS.filter((channel) => channels.includes(channel)));

export const CampaignBodySchema = z.object({
  name: z.string().trim().min(1, "Name the campaign").max(CAMPAIGN_NAME_MAX),
  channels: channelsSchema,
  templateId: recordId,
  audience: CampaignAudienceSchema,
  /** The coupon its words carry (W4-A); null or absent: none. */
  coupon: CampaignCouponSchema.nullable().optional(),
});
export type CampaignBody = z.infer<typeof CampaignBodySchema>;

export const CampaignPatchSchema = CampaignBodySchema.partial();
export type CampaignPatch = z.infer<typeof CampaignPatchSchema>;

/** The wizard's live count: an audience not saved yet, on the channels chosen. */
export const CampaignCountBodySchema = z.object({ channels: channelsSchema, audience: CampaignAudienceSchema });

export const CampaignScheduleBodySchema = z.object({ scheduledAt: z.coerce.date() });

export const CampaignListQuerySchema = z.object({
  status: z.enum(CAMPAIGN_STATUSES).optional(),
  kind: z.enum(["one_off", "automation"]).optional(),
  page: z.coerce.number().int().min(1).optional(),
  limit: z.coerce.number().int().min(1).max(100).optional(),
});

export interface CampaignView {
  id: string;
  kind: "one_off" | "automation";
  name: string;
  channels: MessageChannel[];
  templateId: string | null;
  templateName: string | null;
  audience: CampaignAudience | null;
  coupon: CampaignCoupon | null;
  status: CampaignStatus;
  scheduledAt: string | null;
  startedAt: string | null;
  finishedAt: string | null;
  pausedReason: string | null;
  counts: Record<string, number>;
  createdBy: string | null;
  createdByName: string | null;
  createdAt: string;
  updatedAt: string;
}

type CampaignRecord = typeof campaigns.$inferSelect;

function conflict(message: string, code: string, details?: Record<string, unknown>): ConflictError {
  const error = new ConflictError(message, details);
  error.code = code;
  return error;
}

/**
 * The stored audience: the filters, the scope of whoever last scheduled or
 * started it (P20), and the coupon its words carry (lib/marketing/campaign-coupons.ts).
 */
interface StoredAudience extends CampaignAudience {
  viewer?: SegmentViewer;
  coupon?: unknown;
}

function storedAudience(audience: CampaignAudience, viewer: SegmentViewer | undefined, coupon: CampaignCoupon | null): Record<string, unknown> {
  return withCampaignCoupon({ ...audience, ...(viewer ? { viewer } : {}) }, coupon);
}

/** The audience a campaign row holds, without its scope or coupon; null when it no longer reads. */
export function audienceOf(raw: unknown): CampaignAudience | null {
  if (!raw || typeof raw !== "object") return null;
  const { viewer: _viewer, coupon: _coupon, ...audience } = raw as StoredAudience;
  return parseCampaignAudience(audience);
}

/** The scope a campaign is fixed with: the one stored by whoever scheduled or started it. */
export function audienceViewerOf(raw: unknown): SegmentViewer {
  const viewer = (raw as StoredAudience | null)?.viewer;
  if (viewer && typeof viewer === "object") {
    const locationIds = Array.isArray(viewer.locationIds) ? viewer.locationIds.filter((id) => typeof id === "string") : null;
    return { locationIds, sales: viewer.sales === true, dues: viewer.dues === true };
  }
  // Never stored (a row not made through the API): the narrowest reading, every branch.
  return { locationIds: null, sales: false, dues: false };
}

/** `campaigns.channels`, read as the list it is. */
function channelsOf(row: Pick<CampaignRecord, "channels">): MessageChannel[] {
  return (row.channels as unknown as string[]).filter((channel): channel is MessageChannel => (MESSAGE_CHANNELS as readonly string[]).includes(channel));
}

function iso(value: Date | null | undefined): string | null {
  return value ? new Date(value).toISOString() : null;
}

function toView(row: CampaignRecord, names: { template: string | null; creator: string | null }): CampaignView {
  return {
    id: row._id,
    kind: row.kind,
    name: row.name,
    channels: channelsOf(row),
    templateId: row.templateId,
    templateName: names.template,
    audience: audienceOf(row.audience),
    coupon: campaignCouponOf(row.audience),
    status: row.status,
    scheduledAt: iso(row.scheduledAt),
    startedAt: iso(row.startedAt),
    finishedAt: iso(row.finishedAt),
    pausedReason: row.pausedReason,
    counts: row.counts ?? {},
    createdBy: row.createdBy,
    createdByName: names.creator,
    createdAt: new Date(row.createdAt).toISOString(),
    updatedAt: new Date(row.updatedAt).toISOString(),
  };
}

async function findCampaign(id: string): Promise<CampaignRecord | null> {
  if (!isValidId(id)) return null;
  const [row] = await getDb().select().from(campaigns).where(eq(campaigns._id, id.toLowerCase())).limit(1);
  return row ?? null;
}

async function requireCampaign(id: string): Promise<CampaignRecord> {
  const row = await findCampaign(id);
  if (!row) throw new NotFoundError("Campaign");
  return row;
}

async function viewsOf(rows: CampaignRecord[]): Promise<CampaignView[]> {
  const templateIds = [...new Set(rows.map((row) => row.templateId).filter((id): id is string => Boolean(id)))];
  const creatorIds = [...new Set(rows.map((row) => row.createdBy).filter((id): id is string => Boolean(id)))];
  const [templates, creators] = await Promise.all([
    templateIds.length
      ? getDb().select({ id: messageTemplates._id, name: messageTemplates.name }).from(messageTemplates).where(inArray(messageTemplates._id, templateIds))
      : [],
    creatorIds.length ? getDb().select({ id: users.id, name: users.name }).from(users).where(inArray(users.id, creatorIds)) : [],
  ]);
  const templateName = new Map(templates.map((row) => [row.id, row.name ?? null]));
  const creatorName = new Map(creators.map((row) => [row.id, row.name ?? null]));
  return rows.map((row) =>
    toView(row, {
      template: row.templateId ? (templateName.get(row.templateId) ?? null) : null,
      creator: row.createdBy ? (creatorName.get(row.createdBy) ?? null) : null,
    }),
  );
}

export async function getCampaign(id: string): Promise<CampaignView> {
  const [view] = await viewsOf([await requireCampaign(id)]);
  return view!;
}

/** Campaigns, newest first, by status and kind. */
export async function listCampaigns(query: z.infer<typeof CampaignListQuerySchema>): Promise<{ items: CampaignView[]; total: number; page: number; limit: number }> {
  const page = query.page ?? 1;
  const limit = query.limit ?? 20;
  const where = and(query.status ? eq(campaigns.status, query.status) : undefined, query.kind ? eq(campaigns.kind, query.kind) : undefined);
  const [rows, [total]] = await Promise.all([
    getDb()
      .select()
      .from(campaigns)
      .where(where)
      .orderBy(desc(campaigns.createdAt), desc(campaigns._id))
      .offset((page - 1) * limit)
      .limit(limit),
    getDb().select({ n: count() }).from(campaigns).where(where),
  ]);
  return { items: await viewsOf(rows), total: Number(total?.n ?? 0), page, limit };
}

// ---------------------------------------------------------------------------
// Whether a campaign can go

type SendSettings = Pick<ISettingsData, "general" | "sms" | "email"> & { marketing?: unknown; loyalty?: unknown };

/** Who carries the business's texts, for the opt-out line (P17, P18). */
export function smsCarrierOf(settings: Pick<ISettingsData, "sms">): SmsCarrier {
  const sender = resolveSmsSender(settings);
  return sender ? (sender.provider === "http" ? "http" : "twilio") : null;
}

/** The default opt-out line, translated (P18). */
export function defaultOptOutLine(locale: string): string {
  return notificationTranslator(locale)("marketing.settings.optOutDefault", "Reply STOP to opt out");
}

/** An offer template's words, for a campaign: it must be an active offer with words for every channel chosen. */
async function sendableTemplate(templateId: string | null, channels: readonly MessageChannel[], settings: SendSettings): Promise<{ id: string; content: MessageTemplateContent }> {
  if (!templateId) throw new ValidationError({ templateId: ["Choose the offer's template"] });
  const [template] = await getDb().select().from(messageTemplates).where(eq(messageTemplates._id, templateId)).limit(1);
  if (!template || template.kind !== "promotional") throw new ValidationError({ templateId: ["Choose one of your offer templates"] });
  if (!template.isActive) throw new ValidationError({ templateId: ["This template is archived. Restore it or choose another"] });
  const defaultLocale = templateLocales(settings)[0]!;
  const words = template.content?.[defaultLocale] ?? {};
  if (channels.includes("sms") && !words.sms?.trim()) {
    throw new ValidationError({ templateId: [`The template has no SMS text in the business's default language (${defaultLocale})`] });
  }
  if (channels.includes("email") && !(words.emailSubject?.trim() && words.emailBody?.trim())) {
    throw new ValidationError({ templateId: [`The template has no email in the business's default language (${defaultLocale})`] });
  }
  return { id: template._id, content: template.content ?? {} };
}

/**
 * Refuses a campaign that cannot go out as it stands: its template, its
 * coupon (lib/marketing/campaign-coupons.ts), SMS not set up and verified, an
 * HTTP gateway with no opt-out line written (P17), email not set up. Checked
 * on schedule and on start. The coupon is the row's own (`audience.coupon`)
 * unless `coupon` says which.
 */
export async function assertCampaignSendable(
  campaign: Pick<CampaignRecord, "templateId" | "channels"> & Partial<Pick<CampaignRecord, "_id" | "audience">> & { coupon?: CampaignCoupon | null },
  settings: SendSettings,
): Promise<{ id: string; content: MessageTemplateContent; coupon: MessageCoupon | null }> {
  const channels = channelsOf(campaign);
  if (channels.length === 0) throw new ValidationError({ channels: ["Choose SMS, email or both"] });
  const words = await sendableTemplate(campaign.templateId, channels, settings);
  const coupon = await assertMessageCoupon({
    choice: campaign.coupon !== undefined ? campaign.coupon : campaignCouponOf(campaign.audience),
    content: words.content,
    channels,
    settings,
    campaignId: campaign._id ?? null,
  });
  const template = { ...words, coupon };
  if (channels.includes("sms")) {
    if (!isSmsReady(settings as Parameters<typeof isSmsReady>[0])) {
      throw conflict("Text messages are not set up: switch SMS on and send a test from Settings → SMS first.", "SMS_NOT_READY");
    }
    const defaultLocale = templateLocales(settings)[0]!;
    const line = smsOptOutLine({
      marketing: normalizeMarketingSettings(settings.marketing),
      locale: defaultLocale,
      defaultLocale,
      carrier: smsCarrierOf(settings),
      defaultLine: defaultOptOutLine(defaultLocale),
    });
    if (!line) {
      throw conflict(
        "Your SMS gateway cannot receive STOP replies: write the opt-out line in Settings → Marketing first.",
        "OPT_OUT_LINE_MISSING",
      );
    }
  }
  if (channels.includes("email") && !isEmailDeliveryConfigured(settings)) {
    throw conflict("Email is not set up: set it up in Settings → Email first.", "EMAIL_NOT_READY");
  }
  return template;
}

// ---------------------------------------------------------------------------
// Drafts

interface Actor {
  userId: string;
  audit: AuditContext;
  viewer: SegmentViewer;
}

/** The wizard's count (§4.6 step 4): how many an audience matches, and on each channel who it goes to and who is left out, why. */
export async function countCampaignAudience(input: z.infer<typeof CampaignCountBodySchema>, viewer: SegmentViewer): Promise<AudienceCount> {
  const settings = await getSettingsLean();
  const recipients = await recipientsFor({ audience: input.audience, channels: input.channels, viewer, settings });
  return countRecipients(recipients, input.channels);
}

export async function createCampaign(input: CampaignBody, actor: Actor): Promise<CampaignView> {
  // A draft may wait for email or SMS to be set up; its template must be an offer with words, and its coupon one they can carry.
  const settings = await getSettingsLean();
  const words = await sendableTemplate(input.templateId, input.channels, settings);
  const coupon = input.coupon ?? null;
  await assertMessageCoupon({ choice: coupon, content: words.content, channels: input.channels, settings });
  const [row] = await getDb()
    .insert(campaigns)
    .values({
      kind: "one_off",
      name: input.name,
      channels: input.channels as unknown as MessageChannel[][],
      templateId: input.templateId,
      audience: storedAudience(input.audience, actor.viewer, coupon),
      status: "draft",
      createdBy: isValidId(actor.userId) ? actor.userId.toLowerCase() : null,
    })
    .returning();
  await audit(actor.audit, {
    action: "CREATE",
    resource: "campaign",
    resourceId: row!._id,
    resourceName: row!.name,
    changes: { summary: `Made the campaign "${row!.name}" (${input.channels.join(" and ")})`, after: { name: row!.name, channels: input.channels, templateId: input.templateId, audience: input.audience, coupon } },
  });
  return getCampaign(row!._id);
}

export async function updateCampaign(id: string, patch: CampaignPatch, actor: Actor): Promise<CampaignView> {
  const before = await requireCampaign(id);
  if (before.kind !== "one_off" || !EDITABLE.includes(before.status)) {
    throw conflict("This campaign has started: it can no longer be changed.", "CAMPAIGN_STARTED");
  }
  const channels = patch.channels ?? channelsOf(before);
  const coupon = patch.coupon !== undefined ? patch.coupon : campaignCouponOf(before.audience);
  if (patch.templateId || patch.channels || patch.coupon !== undefined) {
    const settings = await getSettingsLean();
    const words = await sendableTemplate(patch.templateId ?? before.templateId, channels, settings);
    await assertMessageCoupon({ choice: coupon, content: words.content, channels, settings, campaignId: before._id });
  }
  const audience = patch.audience ?? audienceOf(before.audience);
  const [row] = await getDb()
    .update(campaigns)
    .set({
      ...(patch.name !== undefined ? { name: patch.name } : {}),
      ...(patch.channels ? { channels: patch.channels as unknown as MessageChannel[][] } : {}),
      ...(patch.templateId ? { templateId: patch.templateId } : {}),
      ...((patch.audience || patch.coupon !== undefined) && audience
        ? { audience: storedAudience(audience, patch.audience ? actor.viewer : audienceViewerOf(before.audience), coupon) }
        : {}),
      updatedAt: new Date(),
    })
    .where(and(eq(campaigns._id, before._id), inArray(campaigns.status, [...EDITABLE])))
    .returning();
  if (!row) throw conflict("This campaign has started: it can no longer be changed.", "CAMPAIGN_STARTED");
  await audit(actor.audit, {
    action: "UPDATE",
    resource: "campaign",
    resourceId: row._id,
    resourceName: row.name,
    changes: {
      summary: `Changed the campaign "${row.name}"`,
      before: { name: before.name, channels: channelsOf(before), templateId: before.templateId, audience: audienceOf(before.audience), coupon: campaignCouponOf(before.audience) },
      after: { name: row.name, channels: channelsOf(row), templateId: row.templateId, audience: audienceOf(row.audience), coupon: campaignCouponOf(row.audience) },
    },
  });
  return getCampaign(row._id);
}

/** Deletes a draft (anything that was scheduled or sent stays, cancelled at most). */
export async function deleteCampaign(id: string, actor: Pick<Actor, "audit">): Promise<void> {
  const before = await requireCampaign(id);
  const [gone] = await getDb()
    .delete(campaigns)
    .where(and(eq(campaigns._id, before._id), eq(campaigns.status, "draft")))
    .returning({ _id: campaigns._id });
  if (!gone) throw conflict("Only a draft can be deleted. Cancel it instead.", "CAMPAIGN_NOT_DRAFT");
  await audit(actor.audit, {
    action: "DELETE",
    resource: "campaign",
    resourceId: before._id,
    resourceName: before.name,
    changes: { summary: `Deleted the draft campaign "${before.name}"`, before: { name: before.name } },
  });
}

// ---------------------------------------------------------------------------
// Schedule, start, pause, resume, cancel

async function statusAudit(context: AuditContext, row: Pick<CampaignRecord, "_id" | "name">, summary: string, after: Record<string, unknown>) {
  await audit(context, {
    action: "STATUS_CHANGE",
    resource: "campaign",
    resourceId: row._id,
    resourceName: row.name,
    changes: { summary, after },
  });
}

function timeZoneOf(settings: Pick<ISettingsData, "general">): string {
  return resolveTimeZone(settings.general?.timezone);
}

/**
 * Schedules a campaign for `at`. One that falls in the quiet hours starts
 * when they end (P16a): `startsAt` says when.
 */
export async function scheduleCampaign(id: string, at: Date, actor: Actor): Promise<{ campaign: CampaignView; startsAt: string; quietHours: boolean }> {
  const before = await requireCampaign(id);
  if (before.kind !== "one_off" || !EDITABLE.includes(before.status)) {
    throw conflict("This campaign has started: it can no longer be scheduled.", "CAMPAIGN_STARTED");
  }
  if (at.getTime() < Date.now() - 60_000) throw new ValidationError({ scheduledAt: ["Choose a time that has not passed"] });
  const settings = await getSettingsLean();
  await assertCampaignSendable(before, settings);
  const audience = audienceOf(before.audience);
  if (!audience) throw new ValidationError({ audience: ["Choose who it goes to again"] });
  const [row] = await getDb()
    .update(campaigns)
    .set({ status: "scheduled", scheduledAt: at, audience: storedAudience(audience, actor.viewer, campaignCouponOf(before.audience)), updatedAt: new Date() })
    .where(and(eq(campaigns._id, before._id), inArray(campaigns.status, [...EDITABLE])))
    .returning();
  if (!row) throw conflict("This campaign has started: it can no longer be scheduled.", "CAMPAIGN_STARTED");
  const marketing = normalizeMarketingSettings(settings.marketing);
  const startsAt = firstSendableAt(at, timeZoneOf(settings), marketing.quietHours);
  await statusAudit(actor.audit, row, `Scheduled the campaign "${row.name}" for ${at.toISOString()}`, { status: "scheduled", scheduledAt: at.toISOString(), startsAt: startsAt.toISOString() });
  return { campaign: await getCampaign(row._id), startsAt: startsAt.toISOString(), quietHours: startsAt.getTime() !== at.getTime() };
}

/** The recipients of a campaign, written in pieces a statement can hold. */
const INSERT_CHUNK = 1000;

/**
 * Fixes a campaign's audience and starts it (§4.6 step 1): every customer
 * and channel goes into `campaign_recipients`, with why anyone is left out,
 * and the template's words are frozen. Only a draft or scheduled campaign
 * moves; a second caller (the cron and a person at once) finds it started and
 * gets null.
 */
export async function fixCampaignAudience(id: string, context: AuditContext, now: Date = new Date()): Promise<CampaignRecord | null> {
  const before = await findCampaign(id);
  if (!before || !EDITABLE.includes(before.status)) return null;
  const settings = await getSettingsLean();
  const template = await assertCampaignSendable(before, settings);
  const audience = audienceOf(before.audience);
  if (!audience) throw new ValidationError({ audience: ["Choose who it goes to again"] });
  const channels = channelsOf(before);
  const recipients = await recipientsFor({ audience, channels, viewer: audienceViewerOf(before.audience), settings, now, campaignId: before._id });
  const counted = countRecipients(recipients, channels);
  const counts: Record<string, number> = { customers: counted.customers, total: recipients.length, pending: 0, skipped: 0 };
  for (const row of recipients) {
    const state = row.skipReason ? "skipped" : "pending";
    counts[state] = (counts[state] ?? 0) + 1;
  }

  const started = await runTransaction("marketing.campaign.start", async (tx) => {
    const [row] = await tx
      .update(campaigns)
      .set({ status: "sending", startedAt: now, contentSnapshot: template.content, pausedReason: null, counts, updatedAt: now })
      .where(and(eq(campaigns._id, before._id), inArray(campaigns.status, [...EDITABLE])))
      .returning();
    if (!row) return null;
    for (let index = 0; index < recipients.length; index += INSERT_CHUNK) {
      await tx
        .insert(campaignRecipients)
        .values(
          recipients.slice(index, index + INSERT_CHUNK).map((recipient) => ({
            campaignId: row._id,
            customerId: recipient.customerId,
            channel: recipient.channel,
            to: recipient.to,
            status: recipient.skipReason ? ("skipped" as const) : ("pending" as const),
            skipReason: recipient.skipReason,
            updatedAt: now,
          })),
        )
        .onConflictDoNothing();
    }
    return row;
  });
  if (started) {
    await statusAudit(context, started, `Started the campaign "${started.name}": ${counts.pending} to send, ${counts.skipped} left out`, {
      status: "sending",
      counts,
      skipped: Object.fromEntries(channels.map((channel) => [channel, counted.channels[channel]?.skipped ?? {}])),
    });
  }
  return started;
}

/**
 * "Send now": fixes the audience at once, or, inside the quiet hours,
 * schedules it for when they end (P16a). `sending`: the first batch may go
 * now (the route runs it after answering).
 */
export async function startCampaign(id: string, actor: Actor): Promise<{ campaign: CampaignView; startsAt: string; sending: boolean }> {
  const before = await requireCampaign(id);
  if (before.kind !== "one_off" || !EDITABLE.includes(before.status)) {
    throw conflict("This campaign has already started.", "CAMPAIGN_STARTED");
  }
  const settings = await getSettingsLean();
  await assertCampaignSendable(before, settings);
  const audience = audienceOf(before.audience);
  if (!audience) throw new ValidationError({ audience: ["Choose who it goes to again"] });
  // The scope it is fixed with is the starter's (P20).
  await getDb()
    .update(campaigns)
    .set({ audience: storedAudience(audience, actor.viewer, campaignCouponOf(before.audience)), updatedAt: new Date() })
    .where(and(eq(campaigns._id, before._id), inArray(campaigns.status, [...EDITABLE])));
  const now = new Date();
  const marketing = normalizeMarketingSettings(settings.marketing);
  const timeZone = timeZoneOf(settings);
  if (inQuietHours(now, timeZone, marketing.quietHours)) {
    const at = firstSendableAt(now, timeZone, marketing.quietHours);
    const [row] = await getDb()
      .update(campaigns)
      .set({ status: "scheduled", scheduledAt: at, updatedAt: now })
      .where(and(eq(campaigns._id, before._id), inArray(campaigns.status, [...EDITABLE])))
      .returning();
    if (!row) throw conflict("This campaign has already started.", "CAMPAIGN_STARTED");
    await statusAudit(actor.audit, row, `Asked to send the campaign "${row.name}" now; inside the quiet hours, it starts at ${at.toISOString()}`, {
      status: "scheduled",
      scheduledAt: at.toISOString(),
    });
    return { campaign: await getCampaign(row._id), startsAt: at.toISOString(), sending: false };
  }
  const started = await fixCampaignAudience(before._id, actor.audit, now);
  if (!started) throw conflict("This campaign has already started.", "CAMPAIGN_STARTED");
  return { campaign: await getCampaign(started._id), startsAt: now.toISOString(), sending: true };
}

/**
 * An automation's campaign row (kind `automation`) follows its automation's
 * switch (lib/marketing/automations.ts): it is not paused, resumed or
 * cancelled by hand.
 */
function assertOneOff(campaign: Pick<CampaignRecord, "kind">): void {
  if (campaign.kind !== "one_off") {
    throw conflict("This is an automatic message: switch it on or off on the Automatic tab.", "AUTOMATION_CAMPAIGN");
  }
}

/** Pauses a sending campaign by hand; the engine sends nothing more until it is resumed. */
export async function pauseCampaign(id: string, actor: Pick<Actor, "audit">): Promise<CampaignView> {
  const before = await requireCampaign(id);
  assertOneOff(before);
  const [row] = await getDb()
    .update(campaigns)
    .set({ status: "paused", pausedReason: "manual", updatedAt: new Date() })
    .where(and(eq(campaigns._id, before._id), eq(campaigns.status, "sending")))
    .returning();
  if (!row) throw conflict("Only a campaign that is sending can be paused.", "CAMPAIGN_NOT_SENDING");
  await statusAudit(actor.audit, row, `Paused the campaign "${row.name}"`, { status: "paused", pausedReason: "manual" });
  return getCampaign(row._id);
}

/**
 * Resumes a paused campaign: by hand, or (`daily_cap`) by the engine the next
 * day. Inside the quiet hours it waits for their end, as the engine sends
 * nothing then anyway.
 */
export async function resumeCampaign(id: string, actor: Pick<Actor, "audit">): Promise<CampaignView> {
  const before = await requireCampaign(id);
  assertOneOff(before);
  const [row] = await getDb()
    .update(campaigns)
    .set({ status: "sending", pausedReason: null, updatedAt: new Date() })
    .where(and(eq(campaigns._id, before._id), eq(campaigns.status, "paused")))
    .returning();
  if (!row) throw conflict("Only a paused campaign can be resumed.", "CAMPAIGN_NOT_PAUSED");
  await statusAudit(actor.audit, row, `Resumed the campaign "${row.name}"`, { status: "sending" });
  return getCampaign(row._id);
}

/**
 * Cancels a campaign that has not finished (§4.6 step 7). What went stays
 * sent; the recipients still waiting stay `pending` under a cancelled
 * campaign, which the engine never picks up again.
 */
export async function cancelCampaign(id: string, actor: Pick<Actor, "audit">): Promise<CampaignView> {
  const before = await requireCampaign(id);
  assertOneOff(before);
  const now = new Date();
  const [row] = await getDb()
    .update(campaigns)
    .set({ status: "cancelled", finishedAt: now, updatedAt: now })
    .where(and(eq(campaigns._id, before._id), inArray(campaigns.status, [...CANCELLABLE])))
    .returning();
  if (!row) throw conflict("This campaign has already finished.", "CAMPAIGN_FINISHED");
  const [waiting] = await getDb()
    .select({ n: count() })
    .from(campaignRecipients)
    .where(and(eq(campaignRecipients.campaignId, row._id), eq(campaignRecipients.status, "pending")));
  const notSent = Number(waiting?.n ?? 0);
  await statusAudit(actor.audit, row, `Cancelled the campaign "${row.name}"${notSent ? `: ${notSent} messages not sent` : ""}`, {
    status: "cancelled",
    notSent,
    was: before.status,
  });
  return getCampaign(row._id);
}

/** Recipients of a campaign by state, from `campaign_recipients` itself. */
export async function recipientStateCounts(campaignId: string): Promise<Record<string, number>> {
  const rows = await getDb()
    .select({ status: campaignRecipients.status, n: count() })
    .from(campaignRecipients)
    .where(eq(campaignRecipients.campaignId, campaignId))
    .groupBy(campaignRecipients.status);
  const counts: Record<string, number> = {};
  for (const row of rows) counts[row.status] = Number(row.n);
  return counts;
}

/** Whether a campaign (by status) is still to go out: the list's "waiting" filter. */
export function isOpenCampaign(status: CampaignStatus): boolean {
  return CANCELLABLE.includes(status);
}

