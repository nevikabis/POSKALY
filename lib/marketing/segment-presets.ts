import "server-only";

import { and, eq, sql } from "drizzle-orm";
import { inBranches } from "@/lib/accounting/books-db";
import { AuthorizationError } from "@/lib/api/errors";
import type { SegmentRules } from "@/lib/marketing/segment-rules";
import type { SegmentViewer } from "@/lib/marketing/segments";
import { getDb } from "@/lib/pg/client";
import { parseNumericOrNull } from "@/lib/pg/numeric";
import { customerBranchStats, customers } from "@/lib/pg/schema";

/**
 * Ready-made groups (docs/CRM_PLAN.md §13.4 P28, P29): the segment builder's
 * "Start from a ready-made group". Picking one fills the builder with plain
 * `SegmentRules` (no rule of its own), and once saved it is an ordinary
 * segment the owner may change.
 *
 * "Spent a lot" and "comes often" are the shop's own figures, worked out when
 * the builder asks: the line above which the top 20% of buyers sit, and the
 * middle buyer's figure. Only customers who bought at least once count, and
 * only at the viewer's branches (P20), the same `customer_branch_stats` sums
 * the rules themselves compare with. Below 20 buyers the figures say little,
 * so fixed ones stand in.
 *
 * One limit: `spent` and `purchases` are lifetime figures, not "the last 12
 * months" (§13.10 #3).
 */

/** The ready-made groups, in the order the builder offers them. */
export const SEGMENT_PRESET_KEYS = ["champions", "loyal", "new", "oneTime", "atRisk", "asleep", "owingAway"] as const;
export type SegmentPresetKey = (typeof SEGMENT_PRESET_KEYS)[number];

/** Below this many buyers the shop's own figures give way to fixed ones. */
export const PRESET_MIN_BUYERS = 20;

/** The fixed figures for a shop with fewer than {@link PRESET_MIN_BUYERS} buyers. */
export const PRESET_DEFAULTS = { topSpent: 10_000, topPurchases: 5, medianSpent: 2_000, medianPurchases: 2 } as const;

/** "Comes often" means at least twice, whatever the figures say: one purchase is not a habit. */
const MIN_REPEAT_PURCHASES = 2;

/** What the shop's buyers look like, as read from the database. */
export interface PresetFigures {
  /** Customers who bought at least once at the viewer's branches. */
  buyers: number;
  /** The least any of the top 20% spent. */
  topSpent: number | null;
  /** The fewest purchases any of the top 20% made. */
  topPurchases: number | null;
  medianSpent: number | null;
  medianPurchases: number | null;
}

/** The figures the ready-made groups' rules use. */
export interface PresetThresholds {
  buyers: number;
  /** True: too few buyers, so these are {@link PRESET_DEFAULTS}. */
  fixed: boolean;
  topSpent: number;
  topPurchases: number;
  medianSpent: number;
  medianPurchases: number;
}

export interface SegmentPreset {
  key: SegmentPresetKey;
  rules: SegmentRules;
}

export interface SegmentPresetList {
  thresholds: PresetThresholds;
  presets: SegmentPreset[];
}

/**
 * The thresholds from the shop's figures: fixed ones below
 * {@link PRESET_MIN_BUYERS} buyers. Money is rounded down to a whole amount,
 * so the buyer on the line stays in.
 */
export function presetThresholds(figures: PresetFigures): PresetThresholds {
  if (figures.buyers < PRESET_MIN_BUYERS) return { buyers: figures.buyers, fixed: true, ...PRESET_DEFAULTS };
  return {
    buyers: figures.buyers,
    fixed: false,
    topSpent: Math.max(0, Math.floor(figures.topSpent ?? 0)),
    topPurchases: Math.max(MIN_REPEAT_PURCHASES, Math.floor(figures.topPurchases ?? 0)),
    medianSpent: Math.max(0, Math.floor(figures.medianSpent ?? 0)),
    medianPurchases: Math.max(MIN_REPEAT_PURCHASES, Math.floor(figures.medianPurchases ?? 0)),
  };
}

/** One ready-made group's rules (the table under P29). */
export function presetRules(key: SegmentPresetKey, thresholds: PresetThresholds): SegmentRules {
  switch (key) {
    case "champions":
      return {
        lastPurchase: { when: "within", days: 30 },
        purchases: { min: thresholds.topPurchases },
        spent: { min: thresholds.topSpent },
      };
    case "loyal":
      return { lastPurchase: { when: "within", days: 60 }, purchases: { min: thresholds.medianPurchases } };
    case "new":
      return { firstPurchaseWithinDays: 30 };
    case "oneTime":
      return { purchases: { min: 1, max: 1 }, lastPurchase: { when: "more_than", days: 60 } };
    case "atRisk":
      return { lastPurchase: { when: "more_than", days: 90 }, spent: { min: thresholds.medianSpent } };
    case "asleep":
      return { lastPurchase: { when: "more_than", days: 180 } };
    case "owingAway":
      return { hasDue: true, lastPurchase: { when: "more_than", days: 30 } };
  }
}

/** The ready-made groups `viewer` may use: the one on dues only for those who may read every customer's dues. */
export function presetsFor(viewer: SegmentViewer, thresholds: PresetThresholds): SegmentPreset[] {
  return SEGMENT_PRESET_KEYS.filter((key) => key !== "owingAway" || viewer.dues).map((key) => ({ key, rules: presetRules(key, thresholds) }));
}

/**
 * The shop's figures at the viewer's branches: one row per active customer
 * who bought there, summed across those branches, then the top-20% line and
 * the middle of each figure.
 */
async function readPresetFigures(viewer: SegmentViewer): Promise<PresetFigures> {
  const mine = inBranches({ locationIds: viewer.locationIds, registerIds: null }, customerBranchStats.locationId);
  const buyers = getDb()
    .select({
      spent: sql<number>`sum(${customerBranchStats.salesTotal})`.as("spent"),
      purchases: sql<number>`sum(${customerBranchStats.salesCount})`.as("purchases"),
    })
    .from(customerBranchStats)
    .innerJoin(customers, eq(customers._id, customerBranchStats.customerId))
    .where(and(eq(customers.isActive, true), mine))
    .groupBy(customerBranchStats.customerId)
    .having(sql`sum(${customerBranchStats.salesCount}) > 0`)
    .as("buyers");
  // percentile_disc(0.2) over the figures high to low: the lowest figure still in the top 20%.
  const [row] = await getDb()
    .select({
      buyers: sql<number>`count(*)`.mapWith(Number),
      topSpent: sql<string | null>`percentile_disc(0.2) within group (order by ${buyers.spent} desc)`,
      topPurchases: sql<string | null>`percentile_disc(0.2) within group (order by ${buyers.purchases} desc)`,
      medianSpent: sql<string | null>`percentile_disc(0.5) within group (order by ${buyers.spent})`,
      medianPurchases: sql<string | null>`percentile_disc(0.5) within group (order by ${buyers.purchases})`,
    })
    .from(buyers);
  return {
    buyers: row?.buyers ?? 0,
    topSpent: parseNumericOrNull(row?.topSpent),
    topPurchases: parseNumericOrNull(row?.topPurchases),
    medianSpent: parseNumericOrNull(row?.medianSpent),
    medianPurchases: parseNumericOrNull(row?.medianPurchases),
  };
}

/**
 * The ready-made groups for `viewer`, with the figures they were filled from.
 * Every one reads what customers bought, so it needs the permission to view
 * sales (P11), like the rules it fills.
 */
export async function segmentPresets(viewer: SegmentViewer): Promise<SegmentPresetList> {
  if (!viewer.sales) throw new AuthorizationError("Ready-made groups read what customers bought and need the permission to view sales");
  const thresholds = presetThresholds(await readPresetFigures(viewer));
  return { thresholds, presets: presetsFor(viewer, thresholds) };
}
