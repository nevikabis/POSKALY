import "server-only";

import { and, arrayOverlaps, count, desc, eq, gt, gte, inArray, lt, or, sql, type SQL } from "drizzle-orm";
import { alias } from "drizzle-orm/pg-core";
import { hasPermission } from "@/lib/access/permissions";
import { scopeOf } from "@/lib/access/scope";
import { inBranches } from "@/lib/accounting/books-db";
import { AuthorizationError, ConflictError, NotFoundError } from "@/lib/api/errors";
import { customerDuesReadable } from "@/lib/customers/customer-actor";
import { isValidId } from "@/lib/ids";
import { tierRange } from "@/lib/loyalty/tier-view";
import {
  parseSegmentRules,
  usesDuesRules,
  usesPurchaseRules,
  type SegmentBody,
  type SegmentPatch,
  type SegmentRange,
  type SegmentRules,
} from "@/lib/marketing/segment-rules";
import { getDb } from "@/lib/pg/client";
import { customerBranchStats, customers, customerSegments } from "@/lib/pg/schema";
import { normalizeLoyaltySettings } from "@/lib/settings/sections/loyalty";
import { getSettingsLean } from "@/lib/settings/settings-store";

/**
 * Segments (docs/CRM_PLAN.md §4.7, Phase 4A): a list of customers by rules,
 * worked out each time it is read, so it keeps itself up to date. Unlike a
 * group (set by hand, and a price), a segment is only for lists and messages.
 *
 * `segmentWhere(rules, viewer)` is the one place rules become SQL: a
 * condition on `customers`, with what they bought summed from
 * `customer_branch_stats` at the viewer's branches. The Segments page counts
 * with it; the customer list's segment filter and campaign audiences (W2-A)
 * and coupon eligibility (W2-B) take the same helper.
 *
 * The rules every segment keeps, whatever it says:
 * - Archived customers are never in one (no offer goes to them, §7.1 rule 7).
 * - Someone limited to some branches (P20) sees only the customers who bought
 *   at one of their branches, and every purchase figure (spent, how often,
 *   first and last purchase, where) counts their branches only.
 * - Purchase rules read sales (P11: `sales.view`), the dues rule reads every
 *   customer's dues (`customerDuesReadable`): a viewer without them is refused,
 *   rather than shown a count their own screens would hide.
 * - A tier rule matches nobody while loyalty is off (P7: a tier means nothing
 *   then); a tier the settings no longer have matches nobody either.
 */

/** Whose eyes a segment is worked out for. */
export interface SegmentViewer {
  /** Null: every branch (the owner, or someone not limited to some). */
  locationIds: readonly string[] | null;
  /** May read sales: the purchase rules (P11). */
  sales: boolean;
  /** May read every customer's dues: the dues rule. */
  dues: boolean;
}

export function segmentViewerOf(user: {
  permissions: readonly string[];
  isOwner: boolean;
  locationIds: readonly string[];
  registerIds: readonly string[];
}): SegmentViewer {
  return {
    locationIds: scopeOf(user).locationIds,
    sales: hasPermission(user.permissions, "sales.view"),
    dues: customerDuesReadable(user.permissions),
  };
}

/** What the rules read besides the customer: the tiers, and the day the day rules count back from. */
export interface SegmentContext {
  /** `settings.loyalty`, raw or normalized. */
  loyalty: unknown;
  now?: Date;
}

/** Refuses rules the viewer may not read with (a 403). */
export function assertSegmentReadable(rules: SegmentRules, viewer: SegmentViewer): void {
  if (usesPurchaseRules(rules) && !viewer.sales) {
    throw new AuthorizationError("Rules on what customers bought need the permission to view sales");
  }
  if (usesDuesRules(rules) && !viewer.dues) {
    throw new AuthorizationError("A rule on what customers owe needs the permission to read every customer's dues");
  }
}

const DAY_MS = 86_400_000;

/** `now` less `days`, as a timestamptz the day rules compare with. */
function daysAgo(now: Date, days: number): SQL {
  return sql`${new Date(now.getTime() - days * DAY_MS).toISOString()}::timestamptz`;
}

function between(value: SQL, range: SegmentRange): SQL[] {
  const out: SQL[] = [];
  if (range.min !== undefined) out.push(sql`${value} >= ${range.min}`);
  if (range.max !== undefined) out.push(sql`${value} <= ${range.max}`);
  return out;
}

/**
 * The SQL condition on `customers` for `rules`, seen by `viewer`. Pure: the
 * settings come in `context` (`segmentWhere` reads them).
 */
export function buildSegmentWhere(rules: SegmentRules | null, viewer: SegmentViewer, context: SegmentContext): SQL {
  if (!rules) return sql`false`;
  assertSegmentReadable(rules, viewer);
  const now = context.now ?? new Date();
  const conditions: SQL[] = [eq(customers.isActive, true)];

  // What the customer bought, at the viewer's branches: one correlated look-up
  // of their stats rows per figure (the primary key starts with customer_id).
  const stats = alias(customerBranchStats, "segment_stats");
  // In a raw FROM an alias renders as its name only: the table goes in by hand.
  const statsTable = sql`${customerBranchStats} as ${sql.identifier("segment_stats")}`;
  const mine = inBranches({ locationIds: viewer.locationIds, registerIds: null }, stats.locationId);
  const figure = (expression: SQL) =>
    sql`(select ${expression} from ${statsTable} where ${and(eq(stats.customerId, customers._id), mine)})`;

  // P20: someone limited to some branches works with their branches' customers only.
  if (viewer.locationIds !== null) conditions.push(sql`${figure(sql`coalesce(sum(${stats.salesCount}), 0)`)} > 0`);

  if (rules.tiers) {
    const loyalty = normalizeLoyaltySettings(context.loyalty);
    const ranges = loyalty.enabled
      ? rules.tiers.flatMap((name) => {
          const range = tierRange(name, loyalty);
          if (!range) return [];
          const from = gte(customers.loyaltyLifetimePoints, range.from);
          return [range.to === null ? from : and(from, lt(customers.loyaltyLifetimePoints, range.to))!];
        })
      : [];
    conditions.push(ranges.length > 0 ? or(...ranges)! : sql`false`);
  }
  if (rules.groupIds) conditions.push(inArray(customers.groupId, rules.groupIds));
  if (rules.tags) conditions.push(arrayOverlaps(customers.tags, rules.tags));
  if (rules.createdLocationIds) conditions.push(inArray(customers.createdLocationId, rules.createdLocationIds));
  if (rules.boughtAtLocationIds) {
    const wanted = viewer.locationIds === null ? rules.boughtAtLocationIds : rules.boughtAtLocationIds.filter((id) => viewer.locationIds!.includes(id));
    conditions.push(
      wanted.length > 0
        ? sql`exists (select 1 from ${statsTable} where ${and(eq(stats.customerId, customers._id), inArray(stats.locationId, wanted), gt(stats.salesCount, 0))})`
        : sql`false`,
    );
  }
  if (rules.spent) conditions.push(...between(figure(sql`coalesce(sum(${stats.salesTotal}), 0)`), rules.spent));
  if (rules.purchases) conditions.push(...between(figure(sql`coalesce(sum(${stats.salesCount}), 0)`), rules.purchases));
  if (rules.lastPurchase) {
    // Someone who never bought has no last purchase: in neither "asleep" nor "active".
    const last = figure(sql`max(${stats.lastSaleAt})`);
    const cutoff = daysAgo(now, rules.lastPurchase.days);
    conditions.push(rules.lastPurchase.when === "more_than" ? sql`${last} < ${cutoff}` : sql`${last} >= ${cutoff}`);
  }
  if (rules.firstPurchaseWithinDays !== undefined) {
    conditions.push(sql`${figure(sql`min(${stats.firstSaleAt})`)} >= ${daysAgo(now, rules.firstPurchaseWithinDays)}`);
  }
  if (rules.birthdayMonths) conditions.push(inArray(customers.birthdayMonth, rules.birthdayMonths));
  if (rules.hasDue !== undefined) conditions.push(rules.hasDue ? gt(customers.balanceDue, 0) : sql`${customers.balanceDue} <= 0`);
  if (rules.hasStoreCredit !== undefined) {
    conditions.push(rules.hasStoreCredit ? gt(customers.balanceStoreCredit, 0) : eq(customers.balanceStoreCredit, 0));
  }
  if (rules.minPoints !== undefined) conditions.push(gte(customers.balanceLoyaltyPoints, rules.minPoints));
  if (rules.smsConsent) conditions.push(inArray(customers.smsConsent, rules.smsConsent));
  if (rules.emailConsent) conditions.push(inArray(customers.emailConsent, rules.emailConsent));
  if (rules.languages) conditions.push(inArray(customers.language, rules.languages));

  return and(...conditions)!;
}

/** The SQL condition on `customers` for `rules`, seen by `viewer`, with the business's tiers. */
export async function segmentWhere(rules: SegmentRules | null, viewer: SegmentViewer, options: { now?: Date } = {}): Promise<SQL> {
  const settings = await getSettingsLean();
  return buildSegmentWhere(rules, viewer, { loyalty: (settings as { loyalty?: unknown }).loyalty, now: options.now });
}

/** How many customers `rules` match, for `viewer`. */
export async function countSegment(rules: SegmentRules | null, viewer: SegmentViewer, options: { now?: Date } = {}): Promise<number> {
  const where = await segmentWhere(rules, viewer, options);
  const [row] = await getDb().select({ n: count() }).from(customers).where(where);
  return Number(row?.n ?? 0);
}

// ---------------------------------------------------------------------------
// The segments themselves

export interface SegmentRow {
  id: string;
  name: string;
  rules: SegmentRules;
  /** Rules no longer readable (a row not saved through the API): matches nobody. */
  broken: boolean;
  /** Who it matches today, for the viewer; null when its rules need what they may not read. */
  count: number | null;
  createdAt: string;
  updatedAt: string;
}

type SegmentRecord = typeof customerSegments.$inferSelect;

/** The most segments the page lists: far above a shop's. */
const MAX_SEGMENTS = 200;

function toRow(segment: SegmentRecord, counted: number | null): SegmentRow {
  const rules = parseSegmentRules(segment.rules);
  return {
    id: segment._id,
    name: segment.name,
    rules: rules ?? {},
    broken: rules === null,
    count: counted,
    createdAt: new Date(segment.createdAt ?? 0).toISOString(),
    updatedAt: new Date(segment.updatedAt ?? 0).toISOString(),
  };
}

async function countFor(segment: SegmentRecord, viewer: SegmentViewer, loyalty: unknown): Promise<number | null> {
  const rules = parseSegmentRules(segment.rules);
  let where: SQL;
  try {
    where = buildSegmentWhere(rules, viewer, { loyalty });
  } catch (error) {
    if (error instanceof AuthorizationError) return null;
    throw error;
  }
  const [row] = await getDb().select({ n: count() }).from(customers).where(where);
  return Number(row?.n ?? 0);
}

/** Every segment, newest first, each with who it matches today for `viewer`. */
export async function listSegments(viewer: SegmentViewer): Promise<SegmentRow[]> {
  const [segments, settings] = await Promise.all([
    getDb().select().from(customerSegments).orderBy(desc(customerSegments.createdAt)).limit(MAX_SEGMENTS),
    getSettingsLean(),
  ]);
  const loyalty = (settings as { loyalty?: unknown }).loyalty;
  const counts = await Promise.all(segments.map((segment) => countFor(segment, viewer, loyalty)));
  return segments.map((segment, index) => toRow(segment, counts[index] ?? null));
}

async function findSegment(id: string): Promise<SegmentRecord | null> {
  if (!isValidId(id)) return null;
  const [segment] = await getDb().select().from(customerSegments).where(eq(customerSegments._id, id.toLowerCase())).limit(1);
  return segment ?? null;
}

/** One segment, with who it matches today for `viewer`. */
export async function getSegment(id: string, viewer: SegmentViewer): Promise<SegmentRow> {
  const segment = await findSegment(id);
  if (!segment) throw new NotFoundError("Segment");
  const settings = await getSettingsLean();
  return toRow(segment, await countFor(segment, viewer, (settings as { loyalty?: unknown }).loyalty));
}

/**
 * The rules one segment holds, for the helpers that use a segment by its id
 * (the list filter, an audience, a coupon). Null: no such segment.
 */
export async function segmentRulesOf(id: string): Promise<SegmentRules | null | undefined> {
  const segment = await findSegment(id);
  return segment ? parseSegmentRules(segment.rules) : undefined;
}

/**
 * Who saves a segment: its rules must be ones they may read, and a branch
 * they bought at must be one of the saver's (P20).
 */
function assertSavable(rules: SegmentRules, viewer: SegmentViewer): void {
  assertSegmentReadable(rules, viewer);
  const foreign = viewer.locationIds === null ? [] : (rules.boughtAtLocationIds ?? []).filter((id) => !viewer.locationIds!.includes(id));
  if (foreign.length > 0) throw new AuthorizationError("You do not work at this branch");
}

/** Names are not unique in the table; two segments of one name, whatever its case, are refused here. */
async function assertNameFree(name: string, exceptId?: string): Promise<void> {
  const rows = await getDb()
    .select({ id: customerSegments._id })
    .from(customerSegments)
    .where(sql`lower(${customerSegments.name}) = lower(${name})`)
    .limit(2);
  if (rows.some((row) => row.id !== exceptId)) throw new ConflictError("Another segment already has this name");
}

export async function createSegment(input: SegmentBody, actor: { userId: string | null }, viewer: SegmentViewer): Promise<SegmentRow> {
  assertSavable(input.rules, viewer);
  await assertNameFree(input.name);
  const now = new Date();
  const [segment] = await getDb()
    .insert(customerSegments)
    .values({
      name: input.name,
      rules: input.rules as Record<string, unknown>,
      createdBy: actor.userId && isValidId(actor.userId) ? actor.userId.toLowerCase() : null,
      createdAt: now,
      updatedAt: now,
    })
    .returning();
  return getSegment(segment!._id, viewer);
}

export async function updateSegment(id: string, patch: SegmentPatch, viewer: SegmentViewer): Promise<{ before: SegmentRow; after: SegmentRow }> {
  const before = await getSegment(id, viewer);
  if (patch.rules) assertSavable(patch.rules, viewer);
  if (patch.name !== undefined && patch.name.toLowerCase() !== before.name.toLowerCase()) await assertNameFree(patch.name, before.id);
  await getDb()
    .update(customerSegments)
    .set({
      ...(patch.name !== undefined ? { name: patch.name } : {}),
      ...(patch.rules ? { rules: patch.rules as Record<string, unknown> } : {}),
      updatedAt: new Date(),
    })
    .where(eq(customerSegments._id, before.id));
  return { before, after: await getSegment(before.id, viewer) };
}

/**
 * Deletes a segment. An automation that used it keeps running for everyone
 * with consent (its `segment_id` is set null by the foreign key).
 */
export async function deleteSegment(id: string): Promise<{ id: string; name: string }> {
  const segment = await findSegment(id);
  if (!segment) throw new NotFoundError("Segment");
  await getDb().delete(customerSegments).where(eq(customerSegments._id, segment._id));
  return { id: segment._id, name: segment.name };
}
