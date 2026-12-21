import "server-only";

import { randomInt } from "node:crypto";
import { and, count, desc, eq, isNull, sql } from "drizzle-orm";
import * as z from "zod";
import { ConflictError, ValidationError } from "@/lib/api/errors";
import { GIFT_CARD_ALPHABET } from "@/lib/gift-cards/gift-card-rules";
import { formatCurrency } from "@/lib/intl/money";
import { isValidId } from "@/lib/ids";
import { couponsSwitchedOn, COUPONS_OFF_MESSAGE } from "@/lib/marketing/coupon-switch";
import { couponStatusOf, type CouponStatus } from "@/lib/marketing/coupons/coupon-rules";
import type { MessageChannel } from "@/lib/marketing/marketing-values";
import { CHANNEL_FIELDS, couponFieldsIn, type CouponTemplateField } from "@/lib/marketing/template-catalog";
import { getDb } from "@/lib/pg/client";
import { couponCodes, couponRedemptions, coupons, type MessageTemplateContent } from "@/lib/pg/schema";

/**
 * Coupons in messages (docs/CRM_PLAN.md §4.10 "Campaign আর automation", W4-A):
 * an offer's `{coupon_code}`, `{coupon_value}` and `{coupon_ends}`, filled
 * from the coupon a campaign or an automation carries.
 *
 * A campaign's choice is kept in its `audience` (jsonb) under `coupon`, beside
 * the scope it is fixed with; an automation's in `marketing_automations.coupon_id`
 * and `options.perPersonCode`, copied onto its campaign row so the results page
 * reads both the same way. No column was added for it.
 *
 * "A separate code for each person": each recipient gets their own code
 * (`coupon_codes`, 10 letters and digits nobody misreads), made when their
 * message goes, never before: someone left out gets none. Their SMS and their
 * email carry the same code. A code is theirs alone (the sale refuses it for
 * anyone else, `couponRefusalOf`), and for an automation a code they already
 * used is not given again: the next birthday brings a new one.
 */

/** A campaign's or an automation's coupon: which, and whether each person gets a code of their own. */
export interface CampaignCoupon {
  couponId: string;
  perPerson: boolean;
}

const recordId = z
  .string()
  .regex(/^[0-9a-f]{24}$/i, "Not a valid id")
  .transform((value) => value.toLowerCase());

export const CampaignCouponSchema = z.object({ couponId: recordId, perPerson: z.boolean().default(false) }).strict();

/** The coupon a campaign row holds (`audience.coupon`); null: none, or no longer readable. */
export function campaignCouponOf(rawAudience: unknown): CampaignCoupon | null {
  const raw = rawAudience && typeof rawAudience === "object" ? (rawAudience as { coupon?: unknown }).coupon : undefined;
  if (!raw || typeof raw !== "object") return null;
  const { couponId, perPerson } = raw as { couponId?: unknown; perPerson?: unknown };
  return typeof couponId === "string" && isValidId(couponId) ? { couponId: couponId.toLowerCase(), perPerson: perPerson === true } : null;
}

/** A campaign row's `audience` with its coupon set (or taken out). */
export function withCampaignCoupon(audience: Record<string, unknown>, coupon: CampaignCoupon | null): Record<string, unknown> {
  const { coupon: _old, ...rest } = audience;
  return coupon ? { ...rest, coupon: { couponId: coupon.couponId, perPerson: coupon.perPerson } } : rest;
}

/** A coupon as a message carries it. */
export interface MessageCoupon {
  id: string;
  name: string;
  /** The shared code; null: only per-person codes. */
  code: string | null;
  perPerson: boolean;
  type: "percent" | "amount";
  value: number;
  /** The first instant it no longer works (its last day is the day before). */
  endsAt: Date | null;
  status: CouponStatus;
}

type CouponRow = typeof coupons.$inferSelect;

async function standingUses(couponId: string): Promise<number> {
  const [row] = await getDb()
    .select({ n: count() })
    .from(couponRedemptions)
    .where(and(eq(couponRedemptions.couponId, couponId), isNull(couponRedemptions.releasedAt)));
  return Number(row?.n ?? 0);
}

function messageCouponOf(row: CouponRow, perPerson: boolean, uses: number, now: Date): MessageCoupon {
  return {
    id: row._id,
    name: row.name,
    code: row.code,
    perPerson,
    type: row.type,
    value: Number(row.value),
    endsAt: row.endsAt,
    status: couponStatusOf(
      { isActive: row.isActive, startsAt: row.startsAt, endsAt: row.endsAt, totalLimit: row.totalLimit },
      uses,
      now,
    ),
  };
}

/** The coupon a choice names, as it stands now; null: no choice, or the coupon is gone. */
export async function loadMessageCoupon(choice: CampaignCoupon | null, now: Date = new Date()): Promise<MessageCoupon | null> {
  if (!choice) return null;
  const [row] = await getDb().select().from(coupons).where(eq(coupons._id, choice.couponId)).limit(1);
  if (!row) return null;
  // A coupon with no shared code has only per-person codes, whatever was chosen.
  return messageCouponOf(row, choice.perPerson || !row.code, await standingUses(row._id), now);
}

/** The coupon fields an offer's words use on the channels it goes on, in any language. */
export function couponFieldsUsed(content: MessageTemplateContent | null | undefined, channels: readonly MessageChannel[]): CouponTemplateField[] {
  const used = new Set<CouponTemplateField>();
  for (const text of Object.values(content ?? {})) {
    for (const channel of channels) for (const field of CHANNEL_FIELDS[channel]) for (const name of couponFieldsIn(text?.[field])) used.add(name);
  }
  return [...used];
}

/** The languages whose words, on a channel the offer goes on, leave out `{coupon_code}` (each person's code would not show). */
function languagesWithoutCode(content: MessageTemplateContent, channels: readonly MessageChannel[]): string[] {
  const out: string[] = [];
  for (const [locale, text] of Object.entries(content)) {
    for (const channel of channels) {
      const words = CHANNEL_FIELDS[channel].map((field) => text?.[field] ?? "").filter(Boolean);
      if (words.length > 0 && !words.some((value) => couponFieldsIn(value).includes("coupon_code"))) out.push(`${locale} ${channel}`);
    }
  }
  return out;
}

function conflict(message: string, code: string): ConflictError {
  const error = new ConflictError(message);
  error.code = code;
  return error;
}

/** Why a coupon cannot go in messages now; null when it can. */
export function messageCouponRefusal(coupon: MessageCoupon | null, couponsOn: boolean): { code: string; message: string } | null {
  if (!coupon) return { code: "COUPON_NOT_FOUND", message: "The campaign's coupon no longer exists: choose another" };
  if (!couponsOn) return { code: "COUPONS_OFF", message: COUPONS_OFF_MESSAGE };
  if (coupon.status === "inactive") return { code: "COUPON_NOT_USABLE", message: `The coupon "${coupon.name}" is switched off` };
  if (coupon.status === "expired") return { code: "COUPON_NOT_USABLE", message: `The coupon "${coupon.name}" has ended` };
  if (coupon.status === "used_up") return { code: "COUPON_NOT_USABLE", message: `The coupon "${coupon.name}" has been used up` };
  return null;
}

/**
 * Refuses an offer that cannot carry its coupon as it stands, and gives the
 * coupon it carries: words with coupon fields and no coupon chosen, coupons
 * switched off, a coupon gone, off, ended or used up, per-person codes (or a
 * coupon with no shared code) with words that never say `{coupon_code}`,
 * `{coupon_ends}` for a coupon with no end, and a coupon kept for another
 * campaign's customers.
 */
export async function assertMessageCoupon(params: {
  choice: CampaignCoupon | null | undefined;
  content: MessageTemplateContent;
  channels: readonly MessageChannel[];
  settings: { marketing?: unknown };
  /** The campaign it goes in; absent for a test. */
  campaignId?: string | null;
  now?: Date;
}): Promise<MessageCoupon | null> {
  const used = couponFieldsUsed(params.content, params.channels);
  if (!params.choice) {
    if (used.length > 0) {
      throw new ValidationError({
        coupon: [`The offer's words use ${used.map((name) => `{${name}}`).join(", ")}: choose the coupon it carries`],
      });
    }
    return null;
  }
  const now = params.now ?? new Date();
  const coupon = await loadMessageCoupon(params.choice, now);
  if (!coupon) throw new ValidationError({ "coupon.couponId": ["Choose one of your coupons"] });
  const refusal = messageCouponRefusal(coupon, await couponsSwitchedOn(params.settings));
  if (refusal) throw conflict(refusal.message, refusal.code);
  if (coupon.perPerson) {
    const missing = languagesWithoutCode(params.content, params.channels);
    if (missing.length > 0) {
      throw new ValidationError({ coupon: [`Put {coupon_code} in the offer's words (${missing.join(", ")}): each person's own code goes there`] });
    }
  }
  if (used.includes("coupon_ends") && !coupon.endsAt) {
    throw new ValidationError({ coupon: ["The offer's words say {coupon_ends}, but the coupon has no last day: give it one, or take {coupon_ends} out"] });
  }
  const [row] = await getDb().select({ eligibility: coupons.eligibility }).from(coupons).where(eq(coupons._id, coupon.id)).limit(1);
  const eligibility = row?.eligibility;
  if (eligibility && "campaignId" in eligibility && eligibility.campaignId !== (params.campaignId ?? null)) {
    throw new ValidationError({ "coupon.couponId": ["This coupon is only for another campaign's customers"] });
  }
  return coupon;
}

// ---------------------------------------------------------------------------
// The words

/** `{coupon_value}`: "10%" or the amount in the business's money. */
export function couponValueText(coupon: Pick<MessageCoupon, "type" | "value">, currency: string, locale: string): string {
  if (coupon.type === "percent") {
    try {
      return new Intl.NumberFormat(locale, { style: "percent", maximumFractionDigits: 2 }).format(coupon.value / 100);
    } catch {
      return `${coupon.value}%`;
    }
  }
  return formatCurrency(coupon.value, currency, locale);
}

/** `{coupon_ends}`: its last day on the business's clock; empty with no end. */
export function couponEndsText(endsAt: Date | null, locale: string, timeZone: string): string {
  if (!endsAt) return "";
  const lastDay = new Date(endsAt.getTime() - 1);
  try {
    return new Intl.DateTimeFormat(locale, { dateStyle: "medium", timeZone }).format(lastDay);
  } catch {
    return lastDay.toISOString().slice(0, 10);
  }
}

/** The three coupon fields for one message. */
export function couponTemplateValues(
  coupon: Pick<MessageCoupon, "type" | "value" | "endsAt">,
  code: string,
  context: { currency: string; locale: string; timeZone: string },
): Record<CouponTemplateField, string> {
  return {
    coupon_code: code,
    coupon_value: couponValueText(coupon, context.currency, context.locale),
    coupon_ends: couponEndsText(coupon.endsAt, context.locale, context.timeZone),
  };
}

// ---------------------------------------------------------------------------
// Each person's own code

/** A per-person code's length (§4.10). */
export const PERSONAL_CODE_LENGTH = 10;

/** A new per-person code: letters and digits nobody misreads (the gift cards' alphabet). */
export function newPersonalCode(): string {
  let code = "";
  for (let index = 0; index < PERSONAL_CODE_LENGTH; index += 1) code += GIFT_CARD_ALPHABET[randomInt(GIFT_CARD_ALPHABET.length)];
  return code;
}

/**
 * The code a recipient's message carries: their newest code from this
 * campaign they have not used, else a new one. One at a time per campaign
 * and customer (an advisory lock), so their SMS and email, sent by two runs at
 * once, still carry the same code.
 */
export async function personalCouponCode(params: { couponId: string; campaignId: string; customerId: string }): Promise<string> {
  // READ COMMITTED (the default): after the lock, the read sees a code the other run just made.
  return getDb().transaction(async (tx) => {
    await tx.execute(sql`select pg_advisory_xact_lock(hashtext(${`coupon-code:${params.campaignId}:${params.customerId}`}))`);
    const [kept] = await tx
      .select({ code: couponCodes.code })
      .from(couponCodes)
      .where(
        and(
          eq(couponCodes.couponId, params.couponId),
          eq(couponCodes.campaignId, params.campaignId),
          eq(couponCodes.customerId, params.customerId),
          sql`not exists (select 1 from ${couponRedemptions} where ${couponRedemptions.code} = ${couponCodes.code} and ${couponRedemptions.releasedAt} is null)`,
        ),
      )
      .orderBy(desc(couponCodes.createdAt))
      .limit(1);
    if (kept) return kept.code;
    for (let attempt = 0; attempt < 5; attempt += 1) {
      const code = newPersonalCode();
      // The shared codes and the per-person codes are one set of codes.
      const [taken] = await tx.select({ id: coupons._id }).from(coupons).where(eq(coupons.code, code)).limit(1);
      if (taken) continue;
      const [made] = await tx
        .insert(couponCodes)
        .values({ code, couponId: params.couponId, customerId: params.customerId, campaignId: params.campaignId })
        .onConflictDoNothing()
        .returning({ code: couponCodes.code });
      if (made) return made.code;
    }
    throw new Error("could not make a coupon code nobody has");
  });
}

/** The code one recipient's message carries: the shared one, or their own. */
export async function recipientCouponCode(coupon: MessageCoupon, campaignId: string, customerId: string): Promise<string> {
  if (!coupon.perPerson && coupon.code) return coupon.code;
  return personalCouponCode({ couponId: coupon.id, campaignId, customerId });
}

// ---------------------------------------------------------------------------
// What the wizard and the Automatic tab offer

export interface CouponChoice {
  id: string;
  name: string;
  /** The shared code; null: per-person codes only. */
  code: string | null;
  /** `{coupon_value}` and `{coupon_ends}` in the business's language. */
  value: string;
  ends: string;
  hasEnd: boolean;
  /** Kept for one campaign's customers: only that campaign may carry it. */
  forCampaignId: string | null;
}

/** The coupons a message may carry now: on, begun or about to, not ended, not used up. Empty while coupons are off. */
export async function couponChoices(params: { settings: { marketing?: unknown }; currency: string; locale: string; timeZone: string; now?: Date }): Promise<{
  enabled: boolean;
  coupons: CouponChoice[];
}> {
  if (!(await couponsSwitchedOn(params.settings))) return { enabled: false, coupons: [] };
  const now = params.now ?? new Date();
  const rows = await getDb()
    .select({
      coupon: coupons,
      uses: sql<number>`(select count(*) from ${couponRedemptions} where ${couponRedemptions.couponId} = ${coupons._id} and ${couponRedemptions.releasedAt} is null)`.mapWith(
        Number,
      ),
    })
    .from(coupons)
    .where(and(eq(coupons.isActive, true), sql`(${coupons.endsAt} is null or ${coupons.endsAt} > ${now.toISOString()}::timestamptz)`))
    .orderBy(coupons.name, coupons._id);
  return {
    enabled: true,
    coupons: rows
      .map((row) => ({ row: row.coupon, view: messageCouponOf(row.coupon, false, row.uses, now) }))
      .filter(({ view }) => view.status === "active" || view.status === "scheduled")
      .map(({ row, view }) => ({
        id: view.id,
        name: view.name,
        code: view.code,
        value: couponValueText(view, params.currency, params.locale),
        ends: couponEndsText(view.endsAt, params.locale, params.timeZone),
        hasEnd: view.endsAt !== null,
        forCampaignId: "campaignId" in row.eligibility ? row.eligibility.campaignId : null,
      })),
  };
}
