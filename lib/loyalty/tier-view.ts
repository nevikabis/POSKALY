import { tierFor } from "@/lib/loyalty/loyalty-rules";
import type { BadgeColour } from "@/lib/marketing/marketing-values";
import { DEFAULT_LOYALTY_TIERS, normalizeLoyaltySettings, type LoyaltyTier } from "@/lib/settings/sections/loyalty";

/**
 * A customer's tier as a badge shows it (docs/CRM_PLAN.md §4.3, D2, P6–P9):
 * worked out each time from their lifetime points
 * (`customers.loyalty_lifetime_points`) and today's tiers, never stored, so a
 * tier's threshold changed by the owner moves everyone at once.
 *
 * No tier while loyalty is switched off (P7): the badges show the group only.
 * (The customer's Loyalty tab still shows its tier then; that is not this.)
 *
 * Client-safe and pure: the APIs, the till and the badges read the same.
 */

export interface TierView {
  name: string;
  colour: BadgeColour;
}

/** The colour of a tier with none of its own. */
export const UNSET_TIER_COLOUR: BadgeColour = "slate";

/**
 * A tier's badge colour: its own, else the default tier's of the same name
 * (a business saved before tiers had colours keeps Bronze, Silver, Gold and
 * Platinum in theirs), else grey.
 */
export function tierColour(tier: Pick<LoyaltyTier, "name" | "colour">): BadgeColour {
  if (tier.colour) return tier.colour;
  const name = tier.name.trim().toLowerCase();
  return DEFAULT_LOYALTY_TIERS.find((entry) => entry.name.toLowerCase() === name)?.colour ?? UNSET_TIER_COLOUR;
}

/**
 * The tier a customer with `lifetime` points earned and kept is in, with its
 * colour, from the stored loyalty settings (`settings.loyalty`, raw or
 * normalized); null while loyalty is off or there are no tiers.
 */
export function tierView(lifetime: number, loyalty: unknown): TierView | null {
  const settings = normalizeLoyaltySettings(loyalty);
  if (!settings.enabled) return null;
  const tier = tierFor(Math.max(0, Number(lifetime) || 0), settings.tiers);
  return tier ? { name: tier.name, colour: tierColour(tier) } : null;
}

/**
 * The lifetime points a tier spans, `[from, to)` (`to` null at the top), for
 * the list's tier filter: one range query on the lifetime column (P9). Null
 * for a tier name the settings do not have, matched without regard to case.
 */
export function tierRange(name: string, loyalty: unknown): { from: number; to: number | null } | null {
  const tiers = [...normalizeLoyaltySettings(loyalty).tiers].sort((a, b) => a.threshold - b.threshold);
  const wanted = name.trim().toLowerCase();
  const index = tiers.findIndex((tier) => tier.name.toLowerCase() === wanted);
  if (index === -1) return null;
  return { from: tiers[index]!.threshold, to: tiers[index + 1]?.threshold ?? null };
}
