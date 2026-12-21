import { BADGE_COLOURS, type BadgeColour } from "@/lib/marketing/marketing-values";
import { isRecord } from "@/lib/utils";
import { addProblem, has, readBoolean, readInteger, requireBoolean, requireInteger, type SectionProblems } from "./shared";

/**
 * Settings → Loyalty (L1, D-E17: a real switch, not an env flag): how points
 * are earned on a sale, what they are worth when spent at the till, and the
 * tiers a customer climbs by the points they have earned. The default expiry
 * of store credit given on a till return lived here until G16 (loyalty audit,
 * 2026-10-19) moved it to Settings → Payments: `storeCreditExpiryDaysOf` in
 * ./tenders.ts still reads the old `loyalty.storeCreditExpiryDays`.
 *
 * - Earning: `earnPercent` of what is spent comes back as points (3% at a
 *   point worth 0.01 = 3 points for each 1 of the currency: `pointsPerUnit`,
 *   worked out from the two). A product or its category may set its own %
 *   (lib/loyalty/earn-rates.ts: product → category → parent → this one;
 *   2026-10-19). Counted on the lines that earn (stock always, services when
 *   `earnOnServices` or their own %, gift cards never), net of discounts and
 *   tax, and not on the part paid with points or gift cards. Whole points
 *   (`rounding`). A tier's `multiplier` scales what its members earn.
 *   A business saved before `earnPercent` keeps the share its points per
 *   unit gave back at its value per point.
 * - Spending: one point pays `valuePerPoint`; at least `minRedeemPoints` at a
 *   time; points pay at most `maxRedeemPercent` of a sale.
 * - Expiry (CRM 2, D6, P30–P33): a customer who neither earns nor spends
 *   points for `pointsExpireAfterMonths` months loses them all; null (the
 *   default) never. `pointsExpirySince` is the day it was switched on,
 *   written by the save (never by the form): nobody's clock starts before it,
 *   so switching it on takes no one's points that night. They are told
 *   `pointsExpiryNoticeDays` days before.
 *
 * Client-safe: the settings tab, the till's points dialog and the server read
 * the same shape; every reader falls back to the default on a bad value.
 */

export const LOYALTY_ROUNDING_MODES = ["floor", "nearest"] as const;
export type LoyaltyRounding = (typeof LOYALTY_ROUNDING_MODES)[number];

export interface LoyaltyTier {
  name: string;
  /** Lifetime points earned from which a customer is in this tier. */
  threshold: number;
  /** What members earn, as a multiple of the base rate (1 = the base rate). */
  multiplier: number;
  /**
   * The badge's colour (CRM P8), one of the fixed list; a tier saved before
   * it had one reads the default tier's of the same name, else grey
   * (lib/loyalty/tier-view.ts `tierColour`).
   */
  colour?: BadgeColour;
}

export interface LoyaltySettings {
  enabled: boolean;
  /** The share of what is spent that comes back as points, in % of its value (all products). */
  earnPercent: number;
  /** Points for each 1 of the currency at `earnPercent` and `valuePerPoint`: worked out, never typed. */
  pointsPerUnit: number;
  rounding: LoyaltyRounding;
  valuePerPoint: number;
  minRedeemPoints: number;
  maxRedeemPercent: number;
  earnOnServices: boolean;
  /** Lowest threshold first; the first is always 0. */
  tiers: LoyaltyTier[];
  /** CRM 2 P30: months with no earn or redeem after which a customer's points expire; null: never. */
  pointsExpireAfterMonths: number | null;
  /** CRM 2 P33: how many days before they expire the customer is told. */
  pointsExpiryNoticeDays: number;
  /** CRM 2 P31: when expiry was switched on (an ISO instant), the save's own; null while it is off. */
  pointsExpirySince: string | null;
}

export const LOYALTY_BOUNDS = {
  /** A product's and a category's own % take the same bounds. */
  earnPercent: { min: 0, max: 100 },
  pointsPerUnit: { min: 0.0001, max: 1000 },
  valuePerPoint: { min: 0.0001, max: 1_000_000 },
  minRedeemPoints: { min: 0, max: 10_000_000 },
  maxRedeemPercent: { min: 1, max: 100 },
  tierThreshold: { min: 0, max: 1_000_000_000 },
  tierMultiplier: { min: 0, max: 10 },
  tierName: 40,
  tiers: 10,
  // CRM 2 P30, P33.
  pointsExpireAfterMonths: { min: 1, max: 120 },
  pointsExpiryNoticeDays: { min: 1, max: 90, default: 14 },
} as const;

/** main-app's tier thresholds (lib/customers/loyalty.ts), with no multiplier until the owner sets one. */
export const DEFAULT_LOYALTY_TIERS: LoyaltyTier[] = [
  // CRM P8: bronze, grey-blue silver, gold, purple platinum, from the badge colours.
  { name: "Bronze", threshold: 0, multiplier: 1, colour: "red" },
  { name: "Silver", threshold: 500, multiplier: 1, colour: "slate" },
  { name: "Gold", threshold: 2000, multiplier: 1, colour: "amber" },
  { name: "Platinum", threshold: 5000, multiplier: 1, colour: "violet" },
];

export const DEFAULT_LOYALTY_SETTINGS: LoyaltySettings = {
  enabled: false,
  // 1 point for each 1 spent at 0.01 a point: 1% back.
  earnPercent: 1,
  pointsPerUnit: 1,
  rounding: "floor",
  valuePerPoint: 0.01,
  minRedeemPoints: 100,
  maxRedeemPercent: 50,
  earnOnServices: true,
  tiers: DEFAULT_LOYALTY_TIERS,
  // D6: off until the owner sets the months; 12 is what the page offers.
  pointsExpireAfterMonths: null,
  pointsExpiryNoticeDays: LOYALTY_BOUNDS.pointsExpiryNoticeDays.default,
  pointsExpirySince: null,
};

/** Points for each 1 of the currency that give back `percent` of it at `valuePerPoint` (3% at 0.01 = 3). */
export function pointsPerUnitFor(percent: number, valuePerPoint: number): number {
  if (!(percent > 0) || !(valuePerPoint > 0)) return 0;
  return Number((percent / 100 / valuePerPoint).toPrecision(12));
}

/** The share of value `pointsPerUnit` gives back at `valuePerPoint`, in % (3 at 0.01 = 3%). */
export function earnPercentFor(pointsPerUnit: number, valuePerPoint: number): number {
  if (!(pointsPerUnit > 0) || !(valuePerPoint > 0)) return 0;
  return Number((pointsPerUnit * valuePerPoint * 100).toPrecision(12));
}

function isRounding(value: unknown): value is LoyaltyRounding {
  return typeof value === "string" && (LOYALTY_ROUNDING_MODES as readonly string[]).includes(value);
}

function inRange(value: unknown, bounds: { min: number; max: number }): value is number {
  return typeof value === "number" && Number.isFinite(value) && value >= bounds.min && value <= bounds.max;
}

function isWhole(value: unknown, bounds: { min: number; max: number }): value is number {
  return inRange(value, bounds) && Number.isInteger(value);
}

/** One of the badge colours (CRM P8). */
export function isBadgeColour(value: unknown): value is BadgeColour {
  return typeof value === "string" && (BADGE_COLOURS as readonly string[]).includes(value);
}

function readTier(raw: unknown): LoyaltyTier | null {
  if (!isRecord(raw)) return null;
  const name = typeof raw.name === "string" ? raw.name.trim().slice(0, LOYALTY_BOUNDS.tierName) : "";
  if (!name || !isWhole(raw.threshold, LOYALTY_BOUNDS.tierThreshold)) return null;
  const multiplier = inRange(raw.multiplier, LOYALTY_BOUNDS.tierMultiplier) ? raw.multiplier : 1;
  // A colour that is not one of the list is dropped: the badge falls back (tier-view.ts).
  return { name, threshold: raw.threshold, multiplier, ...(isBadgeColour(raw.colour) ? { colour: raw.colour } : {}) };
}

/** Tiers as stored, cleaned: known shapes, unique thresholds, lowest first, starting at 0. */
export function normalizeLoyaltyTiers(raw: unknown): LoyaltyTier[] {
  if (!Array.isArray(raw)) return DEFAULT_LOYALTY_TIERS.map((tier) => ({ ...tier }));
  const seen = new Set<number>();
  const tiers = raw
    .map(readTier)
    .filter((tier): tier is LoyaltyTier => {
      if (!tier || seen.has(tier.threshold)) return false;
      seen.add(tier.threshold);
      return true;
    })
    .sort((a, b) => a.threshold - b.threshold)
    .slice(0, LOYALTY_BOUNDS.tiers);
  if (tiers.length === 0) return [];
  // Everyone is in some tier: the lowest one starts at no points.
  tiers[0] = { ...tiers[0]!, threshold: 0 };
  return tiers;
}

export function normalizeLoyaltySettings(raw: unknown): LoyaltySettings {
  const stored = isRecord(raw) ? raw : {};
  const d = DEFAULT_LOYALTY_SETTINGS;
  const valuePerPoint = inRange(stored.valuePerPoint, LOYALTY_BOUNDS.valuePerPoint) ? stored.valuePerPoint : d.valuePerPoint;
  // Saved before the rate was a share: what its points per unit gave back at its value per point.
  const earnPercent = inRange(stored.earnPercent, LOYALTY_BOUNDS.earnPercent)
    ? stored.earnPercent
    : inRange(stored.pointsPerUnit, LOYALTY_BOUNDS.pointsPerUnit)
      ? Math.min(LOYALTY_BOUNDS.earnPercent.max, earnPercentFor(stored.pointsPerUnit, valuePerPoint))
      : d.earnPercent;
  return {
    enabled: readBoolean(stored.enabled, d.enabled),
    earnPercent,
    pointsPerUnit: pointsPerUnitFor(earnPercent, valuePerPoint),
    rounding: isRounding(stored.rounding) ? stored.rounding : d.rounding,
    valuePerPoint,
    minRedeemPoints: isWhole(stored.minRedeemPoints, LOYALTY_BOUNDS.minRedeemPoints) ? stored.minRedeemPoints : d.minRedeemPoints,
    maxRedeemPercent: inRange(stored.maxRedeemPercent, LOYALTY_BOUNDS.maxRedeemPercent) ? stored.maxRedeemPercent : d.maxRedeemPercent,
    earnOnServices: readBoolean(stored.earnOnServices, d.earnOnServices),
    tiers: has(stored, "tiers") ? normalizeLoyaltyTiers(stored.tiers) : DEFAULT_LOYALTY_TIERS.map((tier) => ({ ...tier })),
    ...readPointsExpiry(stored),
  };
}

function readInstant(value: unknown): string | null {
  const at = value instanceof Date ? value : typeof value === "string" ? new Date(value) : null;
  return at && Number.isFinite(at.getTime()) ? at.toISOString() : null;
}

/** CRM 2 P30–P33: the expiry as stored; a bad months value reads as off, and off has no start day. */
function readPointsExpiry(stored: Record<string, unknown>): Pick<LoyaltySettings, "pointsExpireAfterMonths" | "pointsExpiryNoticeDays" | "pointsExpirySince"> {
  const months = isWhole(stored.pointsExpireAfterMonths, LOYALTY_BOUNDS.pointsExpireAfterMonths) ? stored.pointsExpireAfterMonths : null;
  return {
    pointsExpireAfterMonths: months,
    pointsExpiryNoticeDays: readInteger(stored.pointsExpiryNoticeDays, LOYALTY_BOUNDS.pointsExpiryNoticeDays),
    pointsExpirySince: months === null ? null : readInstant(stored.pointsExpirySince),
  };
}

/** CRM 2 P31: what a Settings → Loyalty save does to points expiry: switches it on, off, or neither. */
export function pointsExpirySwitchChange(before: unknown, after: unknown): "on" | "off" | null {
  const was = normalizeLoyaltySettings(before).pointsExpireAfterMonths !== null;
  const is = normalizeLoyaltySettings(after).pointsExpireAfterMonths !== null;
  if (was === is) return null;
  return is ? "on" : "off";
}

/** Validates a Settings → Loyalty save in place (tiers are cleaned and sorted). */
export function loyaltyProblems(data: Record<string, unknown>): SectionProblems {
  const problems: SectionProblems = {};
  requireBoolean(data, "enabled", problems, "loyalty.enabled");
  requireBoolean(data, "earnOnServices", problems, "loyalty.earnOnServices");
  const ranged: Array<[keyof typeof LOYALTY_BOUNDS, string, boolean]> = [
    ["earnPercent", "The share of what is spent that comes back as points", false],
    ["pointsPerUnit", "Points per currency unit", false],
    ["valuePerPoint", "The value of a point", false],
    ["minRedeemPoints", "The fewest points spent at once", true],
    ["maxRedeemPercent", "The largest share of a sale paid in points", false],
  ];
  for (const [key, label, whole] of ranged) {
    if (!has(data, key)) continue;
    const bounds = LOYALTY_BOUNDS[key] as { min: number; max: number };
    const ok = whole ? isWhole(data[key], bounds) : inRange(data[key], bounds);
    if (!ok) addProblem(problems, `loyalty.${key}`, `${label} must be ${whole ? "a whole number " : ""}between ${bounds.min} and ${bounds.max}`);
  }
  if (has(data, "rounding") && !isRounding(data.rounding)) {
    addProblem(problems, "loyalty.rounding", "Unknown rounding");
  }
  // CRM 2 P30: null (or nothing) switches expiry off.
  if (has(data, "pointsExpireAfterMonths") && data.pointsExpireAfterMonths !== null) {
    const bounds = LOYALTY_BOUNDS.pointsExpireAfterMonths;
    if (!isWhole(data.pointsExpireAfterMonths, bounds)) {
      addProblem(problems, "loyalty.pointsExpireAfterMonths", `The months before points expire must be a whole number between ${bounds.min} and ${bounds.max}, or empty`);
    }
  }
  requireInteger(data, "pointsExpiryNoticeDays", LOYALTY_BOUNDS.pointsExpiryNoticeDays, problems, "loyalty.pointsExpiryNoticeDays");
  if (has(data, "tiers")) {
    if (!Array.isArray(data.tiers) || data.tiers.length > LOYALTY_BOUNDS.tiers) {
      addProblem(problems, "loyalty.tiers", `At most ${LOYALTY_BOUNDS.tiers} tiers`);
    } else if (data.tiers.some((tier) => readTier(tier) === null)) {
      addProblem(problems, "loyalty.tiers", "Each tier needs a name and a whole number of points from which it starts");
    } else if (data.tiers.some((tier) => isRecord(tier) && tier.colour !== undefined && tier.colour !== null && !isBadgeColour(tier.colour))) {
      addProblem(problems, "loyalty.tiers", "A tier's colour must be one of the badge colours");
    } else {
      const thresholds = data.tiers.map((tier) => (tier as LoyaltyTier).threshold);
      if (new Set(thresholds).size !== thresholds.length) {
        addProblem(problems, "loyalty.tiers", "Two tiers cannot start at the same number of points");
      } else {
        data.tiers = normalizeLoyaltyTiers(data.tiers);
      }
    }
  }
  return problems;
}
