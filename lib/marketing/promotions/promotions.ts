import "server-only";

import { and, count, desc, eq, gt, ilike, inArray, isNull, lte, or, sql, type SQL } from "drizzle-orm";
import { NotFoundError } from "@/lib/api/errors";
import { isValidId } from "@/lib/ids";
import { db } from "@/lib/pg/client";
import { categories, products, promotions } from "@/lib/pg/schema";
import type { PromotionItemFacts } from "@/lib/pos/offline-catalog";
import { runTransaction, type Executor } from "@/lib/pg/transaction";
import {
  checkedPromotion,
  promotionStatusOf,
  type PromotionDefinition,
  type PromotionInput,
  type PromotionPatch,
  type PromotionStatus,
} from "./promotion-rules";

/**
 * The offers on the server (docs/CRM_PLAN.md §13.4 E, X1-D): the records
 * behind Marketing → Promotions (the page is X2-A's), and the offers a sale,
 * a quote or the till's catalogue works out (`livePromotions`). An offer has
 * no use limits (P39), so nothing is written when one is used: what it took
 * off sits on the sale's lines (`line_discount.source` "promotion").
 */

type PromotionRow = typeof promotions.$inferSelect;

export interface PromotionView extends Omit<PromotionDefinition, "startsAt" | "endsAt"> {
  startsAt: string | null;
  endsAt: string | null;
  status: PromotionStatus;
  createdAt: string;
  updatedAt: string;
}

const iso = (value: Date | null) => (value ? value.toISOString() : null);

/** A row as `applyPromotions` reads it. */
export function promotionDefinitionOf(row: PromotionRow): PromotionDefinition {
  return {
    id: row._id,
    name: row.name,
    type: row.type,
    rules: row.rules,
    targets: row.targets ?? {},
    excludes: row.excludes ?? {},
    locationIds: row.locationIds && row.locationIds.length > 0 ? row.locationIds : null,
    eligibility: row.eligibility ?? { everyone: true },
    startsAt: row.startsAt,
    endsAt: row.endsAt,
    schedule: row.schedule ?? null,
    receiptLabel: row.receiptLabel,
    isActive: row.isActive,
  };
}

function viewOf(row: PromotionRow, now: Date = new Date()): PromotionView {
  const definition = promotionDefinitionOf(row);
  return {
    ...definition,
    startsAt: iso(row.startsAt),
    endsAt: iso(row.endsAt),
    status: promotionStatusOf(definition, now),
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
  };
}

/** "Offer not found" (`PROMOTION_ERRORS.notFound`). */
function requirePromotionId(id: string): string {
  if (!isValidId(id)) throw new NotFoundError("Offer");
  return id.toLowerCase();
}

function columnsOf(input: PromotionInput) {
  return {
    name: input.name,
    type: input.type,
    rules: input.rules,
    targets: input.targets,
    excludes: input.excludes,
    locationIds: input.locationIds,
    eligibility: input.eligibility,
    startsAt: input.startsAt,
    endsAt: input.endsAt,
    schedule: input.schedule,
    receiptLabel: input.receiptLabel?.trim() || input.name,
    isActive: input.isActive,
  };
}

/** One offer. */
export async function getPromotion(id: string): Promise<PromotionView> {
  const [row] = await db.select().from(promotions).where(eq(promotions._id, requirePromotionId(id))).limit(1);
  if (!row) throw new NotFoundError("Offer");
  return viewOf(row);
}

/** A new offer (`marketing.promotions`). */
export async function createPromotion(input: PromotionInput, actor: { userId: string | null }): Promise<PromotionView> {
  const values = columnsOf(checkedPromotion(input));
  const [row] = await db
    .insert(promotions)
    .values({ ...values, createdBy: actor.userId })
    .returning();
  return viewOf(row!);
}

/**
 * Changes an offer: the patch over what it is, checked as a whole. A sale
 * already taken keeps what it took off; switching it off (`isActive: false`)
 * is how an offer ends early (one is never deleted: its sales name it).
 */
export async function updatePromotion(id: string, patch: PromotionPatch): Promise<{ before: PromotionView; after: PromotionView }> {
  const promotionId = requirePromotionId(id);
  const { before, after } = await runTransaction("marketing.promotion.update", async (tx) => {
    const [current] = await tx.select().from(promotions).where(eq(promotions._id, promotionId)).limit(1).for("update");
    if (!current) throw new NotFoundError("Offer");
    // The patch is parsed already: its dates go back to text to be checked with the rest.
    const dates = Object.fromEntries(
      (["startsAt", "endsAt"] as const).filter((key) => key in patch).map((key) => [key, patch[key] ? patch[key]!.toISOString() : null]),
    );
    // A new type with no rules of its own keeps no rules of the old one.
    const rules = patch.type && patch.type !== current.type && !("rules" in patch) ? { rules: {} } : {};
    const merged = checkedPromotion({ ...viewOf(current), ...rules, ...patch, ...dates });
    const [updated] = await tx.update(promotions).set(columnsOf(merged)).where(eq(promotions._id, promotionId)).returning();
    return { before: current, after: updated! };
  });
  return { before: viewOf(before), after: viewOf(after) };
}

export interface PromotionListQuery {
  status?: "all" | PromotionStatus;
  search?: string;
  page?: number;
  limit?: number;
}

const likePattern = (words: string) => `%${words.replace(/[\\%_]/g, (char) => `\\${char}`)}%`;

/** The offers, newest first: by status (read with the dates) and by name or receipt label. */
export async function listPromotions(query: PromotionListQuery = {}): Promise<{ items: PromotionView[]; total: number; page: number; limit: number }> {
  const limit = Math.min(100, Math.max(1, Math.trunc(query.limit ?? 25)));
  const page = Math.max(1, Math.trunc(query.page ?? 1));
  const now = new Date();
  const words = query.search?.trim().slice(0, 60);
  const notEnded = or(isNull(promotions.endsAt), gt(promotions.endsAt, now));
  const byStatus: Record<PromotionStatus, SQL | undefined> = {
    inactive: eq(promotions.isActive, false),
    ended: and(eq(promotions.isActive, true), lte(promotions.endsAt, now)),
    scheduled: and(eq(promotions.isActive, true), notEnded, gt(promotions.startsAt, now)),
    active: and(eq(promotions.isActive, true), notEnded, or(isNull(promotions.startsAt), lte(promotions.startsAt, now))),
  };
  const conditions: SQL[] = [
    ...(query.status && query.status !== "all" ? [byStatus[query.status]!] : []),
    ...(words ? [or(ilike(promotions.name, likePattern(words)), ilike(promotions.receiptLabel, likePattern(words)))!] : []),
  ];
  const where = conditions.length > 0 ? and(...conditions) : undefined;
  const [rows, totals] = await Promise.all([
    db
      .select()
      .from(promotions)
      .where(where)
      .orderBy(desc(promotions.createdAt), desc(promotions._id))
      .offset((page - 1) * limit)
      .limit(limit),
    db.select({ total: count() }).from(promotions).where(where),
  ]);
  return { items: rows.map((row) => viewOf(row, now)), total: Number(totals[0]?.total ?? 0), page, limit };
}

/**
 * The categories (its own and those above it) and brand of products, as an
 * offer's `targets` and `excludes` read them: of the products `productIds`
 * names (a sale's), or, without it, of every product the offers' categories
 * and brands take in (the till's catalogue). Empty when no offer names a
 * category or a brand: no product is read.
 */
export async function promotionItemFacts(
  offers: readonly PromotionDefinition[],
  productIds?: readonly string[],
  executor: Executor = db,
): Promise<Record<string, PromotionItemFacts>> {
  const named = (key: "categoryIds" | "brandIds") => [...new Set(offers.flatMap((offer) => [...(offer.targets[key] ?? []), ...(offer.excludes[key] ?? [])]))];
  const categoryIds = named("categoryIds");
  const brandIds = named("brandIds");
  if ((categoryIds.length === 0 && brandIds.length === 0) || productIds?.length === 0) return {};
  const parentOf = new Map<string, string | null>();
  if (categoryIds.length > 0) {
    for (const row of await executor.select({ id: categories._id, parentId: categories.parentId }).from(categories)) parentOf.set(row.id, row.parentId);
  }
  const chainOf = (categoryId: string | null): string[] => {
    const chain: string[] = [];
    for (let id = categoryId; id && !chain.includes(id); id = parentOf.get(id) ?? null) chain.push(id);
    return chain;
  };
  // The categories an offer's category takes in: it and every one under it.
  const covered = [...parentOf.keys()].filter((id) => chainOf(id).some((entry) => categoryIds.includes(entry)));
  const rows = await executor
    .select({ id: products._id, categoryId: products.categoryId, brandId: products.brandId })
    .from(products)
    .where(
      productIds
        ? inArray(products._id, [...new Set(productIds)])
        : or(...(covered.length > 0 ? [inArray(products.categoryId, covered)] : []), ...(brandIds.length > 0 ? [inArray(products.brandId, brandIds)] : [])),
    );
  return Object.fromEntries(rows.map((row) => [row.id, { categoryIds: chainOf(row.categoryId), brandId: row.brandId }]));
}

/**
 * The offers that are on and have not ended by `at`, for a branch: what a
 * sale, a quote and the till's catalogue hand `applyPromotions`, which judges
 * the rest (the start, the days and hours, the customer).
 */
export async function livePromotions(params: { locationId: string; at: Date; executor?: Executor }): Promise<PromotionDefinition[]> {
  const rows = await (params.executor ?? db)
    .select()
    .from(promotions)
    .where(
      and(
        eq(promotions.isActive, true),
        or(isNull(promotions.endsAt), gt(promotions.endsAt, params.at)),
        or(isNull(promotions.locationIds), sql`cardinality(${promotions.locationIds}) = 0`, sql`${params.locationId} = any(${promotions.locationIds})`),
      ),
    )
    .orderBy(promotions._id)
    .limit(500);
  return rows.map(promotionDefinitionOf);
}
