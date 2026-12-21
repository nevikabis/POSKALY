import * as z from "zod";
import { ValidationError } from "@/lib/api/errors";
import { roundMoney } from "@/lib/intl/money";
import { COUPON_TYPES, type CouponEligibility, type CouponType } from "@/lib/marketing/marketing-values";

/**
 * A coupon's rules with no database in sight (docs/CRM_PLAN.md §4.10): how a
 * code is typed and stored, what a coupon may be made with, whether it is open
 * to this sale and customer, and what it takes off. Client-safe: the till's
 * coupon dialog (W2-B) reads the same refusals.
 *
 * Shopkori's engine (docs/shopkori/lib/marketing/coupons.ts, discounts.ts),
 * less what a till has no use for: tenants, the checkout hold (a till takes
 * the money and writes the sale in one transaction), free delivery, product
 * and collection scopes, stacking. A coupon is one sale-level discount, shared
 * over the lines as any sale discount is (`computeSaleTotals`' `sale_discount`),
 * so Shopkori's line split (coupon-line-split.ts) has no work here: the
 * returns read each line's share as they always did (`returnLineMoney`).
 */

/** A code as typed or scanned → as stored: upper case, letters and digits only (as a gift card's). */
export function normalizeCouponCode(input: unknown): string {
  return String(input ?? "")
    .toUpperCase()
    .replace(/[^A-Z0-9]/g, "")
    .slice(0, 40);
}

/** A shared code a person chooses (PLAT10): 4 to 20 letters and digits. */
export const SHARED_CODE_LENGTH = { min: 4, max: 20 } as const;

/**
 * Why a code does not apply, as a stable word: the sale's error carries it
 * (`details.couponRefusal`) and the till words it from `pos.coupon.refusal.*`.
 */
export const COUPON_REFUSALS = [
  "NOT_FOUND",
  "NOT_ACTIVE",
  "NOT_STARTED",
  "EXPIRED",
  "USAGE_LIMIT_REACHED",
  "CUSTOMER_REQUIRED",
  "NOT_ELIGIBLE",
  "ALREADY_USED",
  "MINIMUM_NOT_MET",
  "NOTHING_TO_DISCOUNT",
  "OFFLINE",
  "WITH_SALE_DISCOUNT",
  "WITH_GIFT_CARD",
] as const;
export type CouponRefusal = (typeof COUPON_REFUSALS)[number];

const REFUSAL_TEXT: Record<CouponRefusal, string> = {
  NOT_FOUND: "This coupon code is not valid",
  NOT_ACTIVE: "This coupon is switched off",
  NOT_STARTED: "This coupon has not started yet",
  EXPIRED: "This coupon has expired",
  USAGE_LIMIT_REACHED: "This coupon has been used up",
  CUSTOMER_REQUIRED: "Choose the customer first: this coupon is for certain customers",
  NOT_ELIGIBLE: "This customer cannot use this coupon",
  ALREADY_USED: "This customer has already used this coupon",
  MINIMUM_NOT_MET: "This sale is below the coupon's minimum",
  NOTHING_TO_DISCOUNT: "There is nothing in this sale for the coupon to come off",
  OFFLINE: "A coupon cannot be used while the register is offline",
  WITH_SALE_DISCOUNT: "A sale with a coupon cannot also take a sale discount",
  WITH_GIFT_CARD: "A sale with a gift card cannot take a coupon: sell the gift card on its own",
};

/**
 * A code refused. A `ValidationError` (400) with the English sentence every
 * other sale refusal has, on the `coupon` field; `refusal` (also
 * `details.couponRefusal`) says which rule, and a minimum not met says what it is.
 */
export class CouponRefusedError extends ValidationError {
  constructor(
    readonly refusal: CouponRefusal,
    readonly facts: { minSpend?: number } = {},
  ) {
    super({ coupon: [REFUSAL_TEXT[refusal]] });
    this.message = REFUSAL_TEXT[refusal];
    this.name = "CouponRefusedError";
    this.details = { couponRefusal: refusal, ...facts };
  }
}

/** What decides whether a coupon is open and what it takes off: a `coupons` row's terms. */
export interface CouponTerms {
  type: CouponType;
  value: number;
  minSpend: number;
  maxDiscount: number | null;
  startsAt: Date | null;
  endsAt: Date | null;
  totalLimit: number | null;
  perCustomerLimit: number | null;
  eligibility: CouponEligibility;
  isActive: boolean;
}

/** Who is buying, as eligibility reads them; null: no customer on the sale. */
export interface CouponShopper {
  id: string;
  /** Their tier now (`tierView`); null while loyalty is off or they have none. */
  tierName: string | null;
  groupId: string | null;
  /** Whether the coupon's campaign went to them (eligibility `campaignId`). */
  inCampaign: boolean;
  /** Whether the coupon's segment holds them today (eligibility `segmentId`). */
  inSegment?: boolean;
}

/** Whether a coupon's rules need a customer on the sale: a personal code, a per-customer limit, or eligibility. */
export function couponNeedsCustomer(terms: Pick<CouponTerms, "perCustomerLimit" | "eligibility">, personalFor: string | null = null): boolean {
  return Boolean(personalFor) || terms.perCustomerLimit !== null || !("everyone" in terms.eligibility);
}

function eligible(eligibility: CouponEligibility, shopper: CouponShopper): boolean {
  if ("everyone" in eligibility) return true;
  if ("tiers" in eligibility) {
    const tier = shopper.tierName?.trim().toLowerCase();
    return Boolean(tier) && eligibility.tiers.some((name) => name.trim().toLowerCase() === tier);
  }
  if ("groups" in eligibility) return Boolean(shopper.groupId) && eligibility.groups.includes(shopper.groupId!);
  if ("campaignId" in eligibility) return shopper.inCampaign;
  // A segment's customers as its rules read today (lib/marketing/segments.ts).
  return shopper.inSegment === true;
}

/**
 * The sale discount a coupon gives on `base` (what a sale discount comes off:
 * the lines after their own discounts), as `computeSaleTotals` and the stored
 * `discount_meta` take it: a percent stays a percent, unless its most cuts it,
 * when it is that most as an amount. Whoever recomputes the sale from its
 * `discount_meta` (the receipt) gets the same figure.
 */
export function couponSaleDiscount(terms: Pick<CouponTerms, "type" | "value" | "maxDiscount">, base: number): { type: "percent" | "amount"; value: number } {
  if (terms.type === "percent") {
    const value = Math.min(100, Math.max(0, terms.value));
    if (terms.maxDiscount !== null && roundMoney((base * value) / 100) > terms.maxDiscount) return { type: "amount", value: terms.maxDiscount };
    return { type: "percent", value };
  }
  return { type: "amount", value: Math.max(0, terms.value) };
}

/**
 * The first rule this sale breaks, or null when the coupon applies: on, begun,
 * not ended, uses left, a customer when it needs one, theirs to use, their
 * share not used up, the minimum met, something to come off. A code made for
 * one customer reads as no code at all to anyone else.
 */
export function couponRefusalOf(
  terms: CouponTerms,
  facts: {
    now: Date;
    base: number;
    usesInAll: number;
    usesByCustomer: number;
    shopper: CouponShopper | null;
    /** A personal code's customer (`coupon_codes.customer_id`). */
    personalFor?: string | null;
  },
): CouponRefusal | null {
  const personalFor = facts.personalFor ?? null;
  if (personalFor && facts.shopper && facts.shopper.id !== personalFor) return "NOT_FOUND";
  if (!terms.isActive) return "NOT_ACTIVE";
  if (terms.startsAt && terms.startsAt > facts.now) return "NOT_STARTED";
  if (terms.endsAt && terms.endsAt <= facts.now) return "EXPIRED";
  if (terms.totalLimit !== null && facts.usesInAll >= terms.totalLimit) return "USAGE_LIMIT_REACHED";
  if (couponNeedsCustomer(terms, personalFor) && !facts.shopper) return "CUSTOMER_REQUIRED";
  if (facts.shopper && !eligible(terms.eligibility, facts.shopper)) return "NOT_ELIGIBLE";
  if (terms.perCustomerLimit !== null && facts.usesByCustomer >= terms.perCustomerLimit) return "ALREADY_USED";
  if (facts.base <= 0) return "NOTHING_TO_DISCOUNT";
  if (facts.base < terms.minSpend) return "MINIMUM_NOT_MET";
  return null;
}

/** A coupon's state as a list shows it: its switch, then its dates, then its uses. */
export type CouponStatus = "active" | "scheduled" | "expired" | "used_up" | "inactive";

export function couponStatusOf(terms: Pick<CouponTerms, "isActive" | "startsAt" | "endsAt" | "totalLimit">, uses: number, now: Date = new Date()): CouponStatus {
  if (!terms.isActive) return "inactive";
  if (terms.endsAt && terms.endsAt <= now) return "expired";
  if (terms.totalLimit !== null && uses >= terms.totalLimit) return "used_up";
  if (terms.startsAt && terms.startsAt > now) return "scheduled";
  return "active";
}

// ---------------------------------------------------------------------------
// Making and changing a coupon

const MONEY = z.number().finite().max(1_000_000_000);
const ID = z.string().regex(/^[0-9a-f]{24}$/i, "Not a valid id").transform((value) => value.toLowerCase());
// A Date too: the route's body is parsed once, then `createCoupon` checks the parsed coupon again (`checkedCoupon`).
const optionalDate = z
  .union([z.iso.datetime({ offset: true }).transform((value) => new Date(value)), z.date(), z.null()])
  .optional()
  .transform((value) => value ?? null);

/** Who may use it: everyone, some tiers or groups, a segment's customers, or those a campaign went to. */
export const CouponEligibilitySchema = z.union([
  z.object({ everyone: z.literal(true) }).strict(),
  z.object({ tiers: z.array(z.string().trim().min(1).max(60)).min(1, "Choose at least one tier").max(20) }).strict(),
  z.object({ groups: z.array(ID).min(1, "Choose at least one group").max(50) }).strict(),
  z.object({ segmentId: ID }).strict(),
  z.object({ campaignId: ID }).strict(),
]);

/** Every field as a patch may send it: no defaults, so a patch never resets what it left out. */
const CouponFields = z.object({
  /** The shared code, normalized; null: only per-person codes (a campaign makes them). */
  code: z
    .string()
    .max(60)
    .nullable()
    .transform((value) => (value ? normalizeCouponCode(value) || null : null)),
  name: z.string().trim().min(1, "Name is required").max(120),
  type: z.enum(COUPON_TYPES),
  value: MONEY.positive("Value must be more than zero"),
  minSpend: MONEY.nonnegative(),
  maxDiscount: MONEY.positive().nullable(),
  startsAt: optionalDate,
  endsAt: optionalDate,
  totalLimit: z.number().int().min(1).max(10_000_000).nullable(),
  perCustomerLimit: z.number().int().min(1).max(10_000).nullable(),
  eligibility: CouponEligibilitySchema,
  isActive: z.boolean(),
  /** CRM 2 D7: "not on items an offer is on": the coupon comes off the lines no automatic offer took. */
  excludePromoted: z.boolean(),
});

type CouponFieldsOut = z.infer<typeof CouponFields>;

function checkCoupon(input: Partial<CouponFieldsOut>, ctx: z.RefinementCtx): void {
  if (input.code && (input.code.length < SHARED_CODE_LENGTH.min || input.code.length > SHARED_CODE_LENGTH.max)) {
    ctx.addIssue({ code: "custom", path: ["code"], message: `Use ${SHARED_CODE_LENGTH.min} to ${SHARED_CODE_LENGTH.max} letters and digits` });
  }
  if (input.type === "percent" && input.value !== undefined && input.value > 100) {
    ctx.addIssue({ code: "custom", path: ["value"], message: "A percentage is at most 100" });
  }
  if (input.type === "amount" && input.maxDiscount != null) {
    ctx.addIssue({ code: "custom", path: ["maxDiscount"], message: "Only a percentage coupon has a most off" });
  }
  if (input.startsAt && input.endsAt && input.endsAt <= input.startsAt) {
    ctx.addIssue({ code: "custom", path: ["endsAt"], message: "It must end after it starts" });
  }
}

/** POST /api/marketing/coupons: what is left out takes its default. */
export const CouponInputSchema = CouponFields.extend({
  code: CouponFields.shape.code.default(null),
  minSpend: CouponFields.shape.minSpend.default(0),
  maxDiscount: CouponFields.shape.maxDiscount.default(null),
  totalLimit: CouponFields.shape.totalLimit.default(null),
  perCustomerLimit: CouponFields.shape.perCustomerLimit.default(null),
  eligibility: CouponEligibilitySchema.default({ everyone: true }),
  isActive: z.boolean().default(true),
  excludePromoted: z.boolean().default(false),
}).superRefine(checkCoupon);
export type CouponInput = z.infer<typeof CouponInputSchema>;

/** PATCH /api/marketing/coupons/:id: any of the fields; the service checks the whole coupon after it (`checkedCoupon`). */
export const CouponPatchSchema = CouponFields.partial();
export type CouponPatch = z.infer<typeof CouponPatchSchema>;

/** The whole coupon after a patch, checked as a new one is. */
export function checkedCoupon(input: unknown): CouponInput {
  const parsed = CouponInputSchema.safeParse(input);
  if (parsed.success) return parsed.data;
  const errors: Record<string, string[]> = {};
  for (const issue of parsed.error.issues) (errors[issue.path.join(".") || "_error"] ??= []).push(issue.message);
  throw new ValidationError(errors);
}
