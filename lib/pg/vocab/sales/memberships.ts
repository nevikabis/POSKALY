/**
 * CG3 W3-T6 (G8.4, G13.1; D-526): packages and memberships, the column vocabulary and the JSON a holding keeps, here so
 * the browser reads it too (core's pure `memberships/membership-rules.ts` is the till's as well); the schema re-exports it
 * (packages/db/src/schema/memberships.ts).
 */

export const PLAN_KINDS = ["package", "membership"] as const;
export type PlanKind = (typeof PLAN_KINDS)[number];

export const MEMBERSHIP_STATUSES = ["active", "paused", "expired", "cancelled"] as const;
export type MembershipStatus = (typeof MEMBERSHIP_STATUSES)[number];

export const PACKAGE_STATUSES = ["active", "used_up", "expired", "cancelled"] as const;
export type PackageStatus = (typeof PACKAGE_STATUSES)[number];

export const MEMBER_BENEFIT_KINDS = ["none", "price_list", "discount"] as const;
export type MemberBenefitKind = (typeof MEMBER_BENEFIT_KINDS)[number];

export const MEMBER_DISCOUNT_SCOPES = ["services", "categories", "everything"] as const;
export type MemberDiscountScope = (typeof MEMBER_DISCOUNT_SCOPES)[number];

export const REDEMPTION_KINDS = ["use", "give_back"] as const;
export type RedemptionKind = (typeof REDEMPTION_KINDS)[number];

export const HOLDING_KINDS = ["package", "membership"] as const;
export type HoldingKind = (typeof HOLDING_KINDS)[number];

export const HOLDING_EVENT_KINDS = ["bought", "used", "given_back", "extended", "paused", "resumed", "cancelled", "expired", "reminded"] as const;
export type HoldingEventKind = (typeof HOLDING_EVENT_KINDS)[number];

export const PLAN_NAME_MAX = 120;
export const PLAN_DESCRIPTION_MAX = 500;
/** The most items one package plan covers, and the most uses one item holds. */
export const MAX_PACKAGE_PLAN_ITEMS = 30;
export const MAX_PACKAGE_ITEM_USES = 1000;
/** A membership's longest period and a package's longest life, in months. */
export const MAX_PLAN_MONTHS = 120;

/** What a held package covers: one item, its uses bought and used (a copy of the plan's rows at the sale). */
export interface HeldPackageItemJson {
  productId: string;
  variantId: string | null;
  name: string;
  uses: number;
  used: number;
}

/** What a membership gives, as it stood at the sale. */
export interface MemberBenefitsJson {
  benefitKind: MemberBenefitKind;
  priceListId: string | null;
  discountPercent: number | null;
  discountScope: MemberDiscountScope | null;
  discountCategoryIds: string[];
  pointsMultiplier: number;
}

/** An item a membership includes each period. */
export interface IncludedItemJson {
  productId: string;
  variantId: string | null;
  uses: number;
}
