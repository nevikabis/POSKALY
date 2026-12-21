import { LOYALTY_BOUNDS, pointsPerUnitFor, type LoyaltySettings } from "@/lib/settings/sections/loyalty";

/**
 * Which share of a product's price comes back as loyalty points (owner,
 * 2026-10-19): the product's own %, else its category's, then the nearest
 * parent category's that sets one, else Settings → Loyalty's "all products"
 * (`earnPercent`). The same walk as a product's tax group
 * (lib/tax/tax-resolution.ts).
 *
 * - Blank (null) takes it from above; 0 means "no points here".
 * - A gift card never earns, whatever it says.
 * - A service with no % of its own or in its categories earns the
 *   all-products % only while "Services earn points" is on.
 *
 * Pure and client-safe: the server works out each sale line's rate with it
 * (lib/loyalty/loyalty.ts), and the product and category forms show what a
 * blank takes.
 */

/** How far up the category tree a % is looked for; guards a cycle (as the tax walk). */
const MAX_CATEGORY_WALK = 5;

export type EarnRateCategory = { id: string; parentId: string | null; name?: string; loyaltyEarnPercent: number | null };
export type EarnRateCategories = ReadonlyMap<string, EarnRateCategory>;

export type EarnRateSource =
  | { from: "product" }
  | { from: "category"; categoryId: string; name?: string }
  | { from: "all" }
  | { from: "services_off" }
  | { from: "gift_card" };

export interface EarnRate {
  /** The share of the price that comes back as points, in % of its value. */
  percent: number;
  source: EarnRateSource;
}

/** A % a product, a category or Settings → Loyalty may hold (0–100). */
export function isEarnPercent(value: unknown): value is number {
  const { min, max } = LOYALTY_BOUNDS.earnPercent;
  return typeof value === "number" && Number.isFinite(value) && value >= min && value <= max;
}

const idOf = (value: unknown): string | null => {
  if (value === null || value === undefined || value === "") return null;
  const id = String((value as { _id?: unknown })._id ?? value);
  return /^[a-f0-9]{24}$/i.test(id) ? id : null;
};

/** The % a category sets, or the nearest parent's that sets one; null when none up the tree does. */
export function categoryEarnPercent(categoryId: unknown, categories: EarnRateCategories): EarnRate | null {
  let id = idOf(categoryId);
  const seen = new Set<string>();
  for (let depth = 0; id && depth < MAX_CATEGORY_WALK && !seen.has(id); depth += 1) {
    seen.add(id);
    const node = categories.get(id);
    if (!node) return null;
    if (isEarnPercent(node.loyaltyEarnPercent)) {
      return { percent: node.loyaltyEarnPercent, source: { from: "category", categoryId: node.id, ...(node.name ? { name: node.name } : {}) } };
    }
    id = node.parentId;
  }
  return null;
}

/** The % a product earns at: its own, its categories', or all products'. */
export function resolveEarnPercent(
  product: { kind?: string | null; loyaltyEarnPercent?: number | null; categoryId?: unknown },
  categories: EarnRateCategories,
  settings: Pick<LoyaltySettings, "earnPercent" | "earnOnServices">,
): EarnRate {
  if (product.kind === "gift_card") return { percent: 0, source: { from: "gift_card" } };
  if (isEarnPercent(product.loyaltyEarnPercent)) return { percent: product.loyaltyEarnPercent, source: { from: "product" } };
  const fromCategory = categoryEarnPercent(product.categoryId, categories);
  if (fromCategory) return fromCategory;
  if (product.kind === "service" && !settings.earnOnServices) return { percent: 0, source: { from: "services_off" } };
  return { percent: settings.earnPercent, source: { from: "all" } };
}

/** What a category with no % of its own takes: its parents', else all products'. */
export function inheritedCategoryEarnPercent(
  parentId: unknown,
  categories: EarnRateCategories,
  settings: Pick<LoyaltySettings, "earnPercent">,
): EarnRate {
  return categoryEarnPercent(parentId, categories) ?? { percent: settings.earnPercent, source: { from: "all" } };
}

/** Categories as stored (lean rows or form options) → the map the walk reads. */
export function earnRateCategories(
  rows: ReadonlyArray<{ _id: unknown; parentId?: unknown; name?: unknown; loyaltyEarnPercent?: unknown }>,
): Map<string, EarnRateCategory> {
  const map = new Map<string, EarnRateCategory>();
  for (const row of rows) {
    const id = idOf(row._id);
    if (!id) continue;
    map.set(id, {
      id,
      parentId: idOf(row.parentId),
      ...(typeof row.name === "string" ? { name: row.name } : {}),
      loyaltyEarnPercent: isEarnPercent(row.loyaltyEarnPercent) ? row.loyaltyEarnPercent : null,
    });
  }
  return map;
}

/** A line's rate as the earning rule reads it: the % and the points for each 1 of the currency it gives. */
export interface LineEarnRate {
  percent: number;
  pointsPerUnit: number;
}

export function lineEarnRate(percent: number, valuePerPoint: number): LineEarnRate {
  return { percent, pointsPerUnit: pointsPerUnitFor(percent, valuePerPoint) };
}
