import "server-only";

import { and, count, desc, eq, ilike, inArray, isNull, or, sql, type SQL } from "drizzle-orm";
import { isDuplicateKeyError } from "@/lib/accounting/books-db";
import { ConflictError, NotFoundError, RateLimitError, ValidationError } from "@/lib/api/errors";
import { isValidId } from "@/lib/ids";
import { tierView } from "@/lib/loyalty/tier-view";
import type { CouponReleaseReason } from "@/lib/marketing/marketing-values";
import { parseSegmentRules } from "@/lib/marketing/segment-rules";
import { buildSegmentWhere, type SegmentViewer } from "@/lib/marketing/segments";
import { db } from "@/lib/pg/client";
import { campaignRecipients, couponCodes, couponRedemptions, coupons, customers, customerSegments } from "@/lib/pg/schema";
import { runTransaction, type Executor, type Tx } from "@/lib/pg/transaction";
import { checkRateLimit } from "@/lib/rate-limit";
import {
  checkedCoupon,
  couponRefusalOf,
  couponSaleDiscount,
  couponStatusOf,
  CouponRefusedError,
  normalizeCouponCode,
  SHARED_CODE_LENGTH,
  type CouponInput,
  type CouponPatch,
  type CouponShopper,
  type CouponStatus,
  type CouponTerms,
} from "./coupon-rules";

/**
 * Coupons on the server (docs/CRM_PLAN.md §4.10, W1-F): the coupon records,
 * a code checked against a sale, its use taken in the sale's transaction with
 * the coupon's row locked, and given back on a void or a full return.
 *
 * A coupon is a sale-level discount (`sales.discount_meta.source = "coupon"`),
 * shared over the lines and posted to the books as any sale discount is: the
 * journal and the returns never learn about coupons.
 *
 * Never offline: a till cannot know how often a code was used meanwhile, so
 * createSale refuses a replayed sale that carries one (as `tenders.ts` refuses
 * an online-only tender).
 */

type CouponRow = typeof coupons.$inferSelect;

/** How often codes may be tried, per person: every check, and every miss on its own, tighter (as gift cards'). */
export const COUPON_LOOKUP_LIMITS = { windowMs: 15 * 60 * 1000, lookups: 60, misses: 10 } as const;

/** A check refused for going over the limit: the route words it in the page's language. */
export class CouponLookupLimitedError extends RateLimitError {
  constructor(retryAfter: number) {
    super(`Too many coupon checks. Wait ${Math.max(1, Math.ceil(retryAfter / 60))} minutes, then try again.`, retryAfter);
  }
}

/** Counts one check (`lookups`) or one code that matched nothing (`misses`) against `actorId`'s limit. */
export async function countCouponLookup(actorId: string, bucket: "lookups" | "misses"): Promise<void> {
  const result = await checkRateLimit(`coupon:${bucket}:${actorId}`, { windowMs: COUPON_LOOKUP_LIMITS.windowMs, max: COUPON_LOOKUP_LIMITS[bucket] });
  if (!result.allowed) throw new CouponLookupLimitedError(result.resetIn);
}

function termsOf(row: CouponRow): CouponTerms {
  return {
    type: row.type,
    value: Number(row.value),
    minSpend: Number(row.minSpend ?? 0),
    maxDiscount: row.maxDiscount === null ? null : Number(row.maxDiscount),
    startsAt: row.startsAt,
    endsAt: row.endsAt,
    totalLimit: row.totalLimit,
    perCustomerLimit: row.perCustomerLimit,
    eligibility: row.eligibility,
    isActive: row.isActive,
  };
}

/** The coupon a typed code names: its shared code, else a per-person code (with whom it is for); null for neither. */
export async function loadCouponByCode(
  rawCode: unknown,
  executor: Executor = db,
): Promise<{ coupon: CouponRow; code: string; personalFor: string | null; campaignId: string | null } | null> {
  const code = normalizeCouponCode(rawCode);
  if (code.length < SHARED_CODE_LENGTH.min) return null;
  const [shared] = await executor.select().from(coupons).where(eq(coupons.code, code)).limit(1);
  if (shared) return { coupon: shared, code, personalFor: null, campaignId: null };
  const [personal] = await executor
    .select({ coupon: coupons, customerId: couponCodes.customerId, campaignId: couponCodes.campaignId })
    .from(couponCodes)
    .innerJoin(coupons, eq(coupons._id, couponCodes.couponId))
    .where(eq(couponCodes.code, code))
    .limit(1);
  return personal ? { coupon: personal.coupon, code, personalFor: personal.customerId, campaignId: personal.campaignId } : null;
}

/** The uses still standing: in all, and by one customer. */
async function usesOf(executor: Executor, couponId: string, customerId: string | null): Promise<{ inAll: number; byCustomer: number }> {
  const standing = and(eq(couponRedemptions.couponId, couponId), isNull(couponRedemptions.releasedAt));
  const [row] = await executor
    .select({
      inAll: count(),
      byCustomer: customerId ? sql<number>`count(*) filter (where ${couponRedemptions.customerId} = ${customerId})` : sql<number>`0`,
    })
    .from(couponRedemptions)
    .where(standing);
  return { inAll: Number(row?.inAll ?? 0), byCustomer: Number(row?.byCustomer ?? 0) };
}

/** The customer as eligibility reads them: their tier now, their group, whether the coupon's campaign went to them. */
async function shopperOf(executor: Executor, customerId: string | null, coupon: CouponRow, loyalty: unknown): Promise<CouponShopper | null> {
  if (!customerId) return null;
  const [row] = await executor
    .select({ groupId: customers.groupId, lifetime: customers.loyaltyLifetimePoints })
    .from(customers)
    .where(eq(customers._id, customerId))
    .limit(1);
  if (!row) return null;
  const eligibility = coupon.eligibility;
  let inCampaign = false;
  if ("campaignId" in eligibility) {
    const [sent] = await executor
      .select({ one: sql<number>`1` })
      .from(campaignRecipients)
      .where(
        and(
          eq(campaignRecipients.campaignId, eligibility.campaignId),
          eq(campaignRecipients.customerId, customerId),
          inArray(campaignRecipients.status, ["queued", "sent", "delivered"]),
        ),
      )
      .limit(1);
    const [code] = sent
      ? [sent]
      : await executor
          .select({ one: sql<number>`1` })
          .from(couponCodes)
          .where(and(eq(couponCodes.campaignId, eligibility.campaignId), eq(couponCodes.customerId, customerId)))
          .limit(1);
    inCampaign = Boolean(code);
  }
  const inSegment = "segmentId" in eligibility ? await inCouponSegment(executor, eligibility.segmentId, customerId, loyalty) : false;
  return { id: customerId, tierName: tierView(Number(row.lifetime ?? 0), loyalty)?.name ?? null, groupId: row.groupId, inCampaign, inSegment };
}

/**
 * A segment as a coupon reads it: the business's, not the cashier's. Who may
 * use a coupon is the owner's rule, so every branch's purchases count and no
 * rule is hidden from the till (W1-E's viewer limits are for screens).
 */
const COUPON_SEGMENT_VIEWER: SegmentViewer = { locationIds: null, sales: true, dues: true };

/** Whether the segment holds the customer today; a deleted segment, or rules no longer readable, holds nobody. */
async function inCouponSegment(executor: Executor, segmentId: string, customerId: string, loyalty: unknown): Promise<boolean> {
  const [segment] = await executor.select({ rules: customerSegments.rules }).from(customerSegments).where(eq(customerSegments._id, segmentId)).limit(1);
  const rules = segment ? parseSegmentRules(segment.rules) : null;
  if (!rules) return false;
  const [held] = await executor
    .select({ one: sql<number>`1` })
    .from(customers)
    .where(and(eq(customers._id, customerId), buildSegmentWhere(rules, COUPON_SEGMENT_VIEWER, { loyalty })))
    .limit(1);
  return Boolean(held);
}

/** A coupon checked against one sale: the discount it gives, as the sale and its `discount_meta` take it. */
export interface CouponForSale {
  couponId: string;
  name: string;
  /** The code typed, normalized. */
  code: string;
  discount: { type: "percent" | "amount"; value: number };
  /** CRM 2 D7: it comes off only the lines no automatic offer took (`coupons.exclude_promoted`). */
  excludePromoted: boolean;
  /** The row as read, so the sale's transaction can tell it changed meanwhile. */
  updatedAt: Date;
}

/**
 * Checks a code against a sale: `base` is what a sale discount comes off (the
 * lines after their own discounts), `customerId` who is buying. A coupon kept
 * off offers (D7) is judged on `unpromotedBase` instead, the lines no
 * automatic offer took (absent: no line took one, the same as `base`). Throws
 * `CouponRefusedError`; a code that matches nothing counts against
 * `lookupActorId`'s misses when one is given.
 */
export async function couponForSale(params: {
  code: unknown;
  customerId: string | null;
  base: number;
  unpromotedBase?: number;
  loyalty: unknown;
  now: Date;
  lookupActorId?: string | null;
  executor?: Executor;
}): Promise<CouponForSale> {
  const executor = params.executor ?? db;
  const found = await loadCouponByCode(params.code, executor);
  if (!found) {
    if (params.lookupActorId) await countCouponLookup(params.lookupActorId, "misses");
    throw new CouponRefusedError("NOT_FOUND");
  }
  return judge(executor, found, params);
}

async function judge(
  executor: Executor,
  found: NonNullable<Awaited<ReturnType<typeof loadCouponByCode>>>,
  params: { customerId: string | null; base: number; unpromotedBase?: number; loyalty: unknown; now: Date },
): Promise<CouponForSale> {
  const terms = termsOf(found.coupon);
  const excludePromoted = found.coupon.excludePromoted;
  const base = excludePromoted && params.unpromotedBase !== undefined ? params.unpromotedBase : params.base;
  // One after the other: inside the sale's transaction they share its one connection.
  const uses = await usesOf(executor, found.coupon._id, params.customerId);
  const shopper = await shopperOf(executor, params.customerId, found.coupon, params.loyalty);
  const refusal = couponRefusalOf(terms, {
    now: params.now,
    base,
    usesInAll: uses.inAll,
    usesByCustomer: uses.byCustomer,
    shopper,
    personalFor: found.personalFor,
  });
  if (refusal) throw new CouponRefusedError(refusal, refusal === "MINIMUM_NOT_MET" ? { minSpend: terms.minSpend } : {});
  return {
    couponId: found.coupon._id,
    name: found.coupon.name,
    code: found.code,
    discount: couponSaleDiscount(terms, base),
    excludePromoted,
    updatedAt: found.coupon.updatedAt,
  };
}

/**
 * Takes the coupon's use in the sale's transaction: the coupon's row is
 * locked by a write (at REPEATABLE READ a plain `FOR UPDATE` would let a
 * second sale count the uses on its older snapshot; a row another sale wrote
 * meanwhile fails it with a serialization error instead, and the retry reads
 * that sale's use). The rules are judged again on the locked row; a coupon
 * changed since the sale was priced is a conflict, never a different discount.
 */
export async function redeemCouponInSale(
  tx: Tx,
  params: {
    checked: CouponForSale;
    saleId: string;
    locationId: string;
    customerId: string | null;
    base: number;
    unpromotedBase?: number;
    /** What came off the sale (`computeSaleTotals`' `discountAmount`). */
    amount: number;
    loyalty: unknown;
    now: Date;
  },
): Promise<void> {
  const { checked } = params;
  const [locked] = await tx
    .update(coupons)
    .set({ updatedAt: sql`${coupons.updatedAt}` })
    .where(eq(coupons._id, checked.couponId))
    .returning();
  if (!locked || locked.updatedAt.getTime() !== checked.updatedAt.getTime()) {
    throw new ConflictError("The coupon was changed while the sale was being taken: apply it again");
  }
  const found = await loadCouponByCode(checked.code, tx);
  if (!found || found.coupon._id !== locked._id) throw new ConflictError("The coupon was changed while the sale was being taken: apply it again");
  const again = await judge(tx, found, params);
  if (again.discount.type !== checked.discount.type || again.discount.value !== checked.discount.value) {
    throw new ConflictError("The coupon was changed while the sale was being taken: apply it again");
  }
  await tx.insert(couponRedemptions).values({
    couponId: checked.couponId,
    code: checked.code,
    saleId: params.saleId,
    customerId: params.customerId,
    locationId: params.locationId,
    amount: params.amount,
    at: params.now,
  });
}

/**
 * Gives a sale's coupon use back (a void, a full return), in that
 * transaction. The money comes back through the return as any discount's;
 * only the use is released. Nothing for a sale with no coupon, or one already released.
 */
export async function releaseCouponUse(tx: Tx, saleId: string, reason: CouponReleaseReason, now: Date = new Date()): Promise<void> {
  await tx
    .update(couponRedemptions)
    .set({ releasedAt: now, releaseReason: reason })
    .where(and(eq(couponRedemptions.saleId, saleId), isNull(couponRedemptions.releasedAt)));
}

// ---------------------------------------------------------------------------
// The coupon records (Marketing → Coupons; the page is W2-B's)

export interface CouponView {
  id: string;
  code: string | null;
  name: string;
  type: CouponTerms["type"];
  value: number;
  minSpend: number;
  maxDiscount: number | null;
  startsAt: string | null;
  endsAt: string | null;
  totalLimit: number | null;
  perCustomerLimit: number | null;
  eligibility: CouponTerms["eligibility"];
  isActive: boolean;
  /** CRM 2 D7: not on items an automatic offer is on. */
  excludePromoted: boolean;
  status: CouponStatus;
  /** Uses still standing (released ones left out) and what they took off. */
  uses: number;
  discountGiven: number;
  createdAt: string;
  updatedAt: string;
}

const iso = (value: Date | null) => (value ? value.toISOString() : null);

function viewOf(row: CouponRow, usage: { uses: number; discountGiven: number }, now: Date = new Date()): CouponView {
  const terms = termsOf(row);
  return {
    id: row._id,
    code: row.code,
    name: row.name,
    type: terms.type,
    value: terms.value,
    minSpend: terms.minSpend,
    maxDiscount: terms.maxDiscount,
    startsAt: iso(row.startsAt),
    endsAt: iso(row.endsAt),
    totalLimit: row.totalLimit,
    perCustomerLimit: row.perCustomerLimit,
    eligibility: row.eligibility,
    isActive: row.isActive,
    excludePromoted: row.excludePromoted,
    status: couponStatusOf(terms, usage.uses, now),
    uses: usage.uses,
    discountGiven: usage.discountGiven,
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
  };
}

async function usageOf(ids: string[], executor: Executor = db): Promise<Map<string, { uses: number; discountGiven: number }>> {
  if (ids.length === 0) return new Map();
  const rows = await executor
    .select({ couponId: couponRedemptions.couponId, uses: count(), discountGiven: sql<string>`coalesce(sum(${couponRedemptions.amount}), 0)` })
    .from(couponRedemptions)
    .where(and(inArray(couponRedemptions.couponId, ids), isNull(couponRedemptions.releasedAt)))
    .groupBy(couponRedemptions.couponId);
  return new Map(rows.map((row) => [row.couponId, { uses: Number(row.uses), discountGiven: Number(row.discountGiven) }]));
}

function requireCouponId(id: string): string {
  if (!isValidId(id)) throw new NotFoundError("Coupon");
  return id.toLowerCase();
}

/** One coupon with its uses. */
export async function getCoupon(id: string): Promise<CouponView> {
  const [row] = await db.select().from(coupons).where(eq(coupons._id, requireCouponId(id))).limit(1);
  if (!row) throw new NotFoundError("Coupon");
  return viewOf(row, (await usageOf([row._id])).get(row._id) ?? { uses: 0, discountGiven: 0 });
}

/** A shared code must not be one of the per-person codes either: the two lists share one set of codes. */
async function assertCodeFree(tx: Tx, code: string | null): Promise<void> {
  if (!code) return;
  const [taken] = await tx.select({ code: couponCodes.code }).from(couponCodes).where(eq(couponCodes.code, code)).limit(1);
  if (taken) throw new ValidationError({ code: ["This code is already used by another coupon"] });
}

/** A coupon for a segment's customers names a segment that is there. */
async function assertSegmentThere(tx: Tx, eligibility: CouponInput["eligibility"]): Promise<void> {
  if (!("segmentId" in eligibility)) return;
  const [segment] = await tx.select({ id: customerSegments._id }).from(customerSegments).where(eq(customerSegments._id, eligibility.segmentId)).limit(1);
  if (!segment) throw new ValidationError({ eligibility: ["This segment no longer exists"] });
}

function columnsOf(input: CouponInput) {
  return {
    code: input.code,
    name: input.name,
    type: input.type,
    value: input.value,
    minSpend: input.minSpend,
    maxDiscount: input.type === "percent" ? input.maxDiscount : null,
    startsAt: input.startsAt,
    endsAt: input.endsAt,
    totalLimit: input.totalLimit,
    perCustomerLimit: input.perCustomerLimit,
    eligibility: input.eligibility,
    isActive: input.isActive,
    excludePromoted: input.excludePromoted,
  };
}

async function saving<T>(work: () => Promise<T>): Promise<T> {
  try {
    return await work();
  } catch (error) {
    if (isDuplicateKeyError(error)) throw new ValidationError({ code: ["This code is already used by another coupon"] });
    throw error;
  }
}

/** A new coupon (`marketing.coupons`). Its shared code is unique among every coupon's codes. */
export async function createCoupon(
  input: Omit<CouponInput, "excludePromoted"> & { excludePromoted?: boolean },
  actor: { userId: string | null },
): Promise<CouponView> {
  const values = columnsOf(checkedCoupon(input));
  const row = await saving(() =>
    runTransaction("marketing.coupon.create", async (tx) => {
      await assertCodeFree(tx, values.code);
      await assertSegmentThere(tx, values.eligibility);
      const [created] = await tx
        .insert(coupons)
        .values({ ...values, createdBy: actor.userId })
        .returning();
      return created!;
    }),
  );
  return viewOf(row, { uses: 0, discountGiven: 0 });
}

/**
 * Changes a coupon: the patch over what it is, checked as a whole. Its uses
 * stay as they were (each kept what it took off); a sale being taken while
 * it changes is refused and applies it again (`redeemCouponInSale`).
 */
export async function updateCoupon(id: string, patch: CouponPatch): Promise<{ before: CouponView; after: CouponView }> {
  const couponId = requireCouponId(id);
  const { before, after } = await saving(() =>
    runTransaction("marketing.coupon.update", async (tx) => {
      const [current] = await tx.select().from(coupons).where(eq(coupons._id, couponId)).limit(1).for("update");
      if (!current) throw new NotFoundError("Coupon");
      // The patch is parsed already: its dates go back to text to be checked with the rest.
      const dates = Object.fromEntries(
        (["startsAt", "endsAt"] as const).filter((key) => key in patch).map((key) => [key, patch[key] ? patch[key]!.toISOString() : null]),
      );
      // Turned into an amount coupon, its percent's most goes with the percent.
      const most = patch.type === "amount" && !("maxDiscount" in patch) ? { maxDiscount: null } : {};
      const merged = checkedCoupon({ ...viewOf(current, { uses: 0, discountGiven: 0 }), ...most, ...patch, ...dates });
      if (merged.code !== current.code) await assertCodeFree(tx, merged.code);
      if ("eligibility" in patch) await assertSegmentThere(tx, merged.eligibility);
      const [updated] = await tx.update(coupons).set(columnsOf(merged)).where(eq(coupons._id, couponId)).returning();
      return { before: current, after: updated! };
    }),
  );
  const usage = (await usageOf([couponId])).get(couponId) ?? { uses: 0, discountGiven: 0 };
  return { before: viewOf(before, usage), after: viewOf(after, usage) };
}

export interface CouponListQuery {
  status?: "all" | CouponStatus;
  search?: string;
  page?: number;
  limit?: number;
}

const likePattern = (words: string) => `%${words.replace(/[\\%_]/g, (char) => `\\${char}`)}%`;

/** The coupons, newest first: by status (read with the dates and the uses) and by name or code. */
export async function listCoupons(query: CouponListQuery = {}): Promise<{ items: CouponView[]; total: number; page: number; limit: number }> {
  const limit = Math.min(100, Math.max(1, Math.trunc(query.limit ?? 25)));
  const page = Math.max(1, Math.trunc(query.page ?? 1));
  const now = new Date();
  const words = query.search?.trim().slice(0, 60);
  const standing = sql`(select count(*) from ${couponRedemptions} where ${couponRedemptions.couponId} = ${coupons._id} and ${couponRedemptions.releasedAt} is null)`;
  const live = and(eq(coupons.isActive, true), or(isNull(coupons.endsAt), sql`${coupons.endsAt} > ${now}`));
  const usedUp = and(live, sql`${coupons.totalLimit} is not null and ${standing} >= ${coupons.totalLimit}`);
  const byStatus: Record<CouponStatus, SQL | undefined> = {
    inactive: eq(coupons.isActive, false),
    expired: and(eq(coupons.isActive, true), sql`${coupons.endsAt} <= ${now}`),
    used_up: usedUp,
    scheduled: and(live, sql`${coupons.startsAt} > ${now}`, sql`not (${coupons.totalLimit} is not null and ${standing} >= ${coupons.totalLimit})`),
    active: and(
      live,
      or(isNull(coupons.startsAt), sql`${coupons.startsAt} <= ${now}`),
      sql`not (${coupons.totalLimit} is not null and ${standing} >= ${coupons.totalLimit})`,
    ),
  };
  const conditions: SQL[] = [
    ...(query.status && query.status !== "all" ? [byStatus[query.status]!] : []),
    ...(words
      ? [
          or(
            ilike(coupons.name, likePattern(words)),
            ilike(coupons.code, likePattern(normalizeCouponCode(words) || words)),
            sql`exists (select 1 from ${couponCodes} where ${couponCodes.couponId} = ${coupons._id} and ${couponCodes.code} = ${normalizeCouponCode(words)})`,
          )!,
        ]
      : []),
  ];
  const where = conditions.length > 0 ? and(...conditions) : undefined;
  const [rows, totals] = await Promise.all([
    db
      .select()
      .from(coupons)
      .where(where)
      .orderBy(desc(coupons.createdAt), desc(coupons._id))
      .offset((page - 1) * limit)
      .limit(limit),
    db.select({ total: count() }).from(coupons).where(where),
  ]);
  const usage = await usageOf(rows.map((row) => row._id));
  return {
    items: rows.map((row) => viewOf(row, usage.get(row._id) ?? { uses: 0, discountGiven: 0 }, now)),
    total: Number(totals[0]?.total ?? 0),
    page,
    limit,
  };
}
