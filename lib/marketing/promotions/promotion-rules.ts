import * as z from "zod";
import { ValidationError } from "@/lib/api/errors";
import { PROMOTION_TYPES, type PromotionEligibility, type PromotionItems, type PromotionSchedule, type PromotionType } from "@/lib/marketing/marketing-values";

/**
 * An automatic offer's rules with no database in sight (docs/CRM_PLAN.md
 * §13.4 E, P38–P42): what each of the four types holds, and how an offer is
 * made and changed. Client-safe: the Promotions page (X2-A) and the till read
 * the same shapes; `applyPromotions` (./apply-promotions.ts) works them out.
 *
 * `rules` by type:
 * - `buy_x_get_y`: buy `buyQty`, get `getQty` more at `percentOff` off (100:
 *   free). "Buy 2 get 1 free" is 2, 1, 100; "the third at half price" 2, 1, 50.
 * - `quantity`: `minQty` or more of the offer's items, each `off` (a percent,
 *   or an amount off every unit).
 * - `spend`: the offer's items come to `minSpend` or more, `off` the lot (a
 *   percent of them, or an amount shared over them).
 * - `price`: for its dates, the items at `price` each, or `percentOff` off.
 */

/** Why an offer cannot be saved, as a stable word: the page words it from `marketing.promotions.errors.*`. */
export const PROMOTION_ERRORS = {
  nameRequired: "Name is required",
  buyQty: "Enter how many to buy: a whole number from 1 to 100",
  getQty: "Enter how many they get: a whole number from 1 to 100",
  percent: "A percentage is more than 0 and at most 100",
  minQty: "Enter how many must be bought",
  minSpend: "Enter what the items must come to",
  value: "Enter what comes off: more than zero",
  priceOrPercent: "Give a price or a percentage off, not both",
  price: "Enter a price of zero or more",
  endsBeforeStarts: "It must end after it starts",
  scheduleDays: "Choose the days of the week it holds",
  scheduleTime: "Give both times as HH:mm, and not the same time twice",
  rulesForType: "These rules do not fit the offer's type",
  tooMany: "Choose at most 500",
  notFound: "Offer not found",
} as const;
export type PromotionErrorCode = keyof typeof PROMOTION_ERRORS;

/**
 * The locale key a refusal's sentence is worded from, or null for one that is
 * not an offer's (the page then shows the sentence as it came).
 * i18n-prefix: marketing.promotions.errors.
 */
export function promotionErrorKey(message: string): string | null {
  const code = (Object.keys(PROMOTION_ERRORS) as PromotionErrorCode[]).find((key) => PROMOTION_ERRORS[key] === message);
  return code ? `marketing.promotions.errors.${code}` : null;
}

export interface BuyXGetYRules {
  buyQty: number;
  getQty: number;
  percentOff: number;
}

export interface PromotionOff {
  type: "percent" | "amount";
  value: number;
}

export interface QuantityRules {
  minQty: number;
  off: PromotionOff;
}

export interface SpendRules {
  minSpend: number;
  off: PromotionOff;
}

export type PriceRules = { price: number; percentOff?: undefined } | { percentOff: number; price?: undefined };

export type PromotionRulesOf<T extends PromotionType> = T extends "buy_x_get_y"
  ? BuyXGetYRules
  : T extends "quantity"
    ? QuantityRules
    : T extends "spend"
      ? SpendRules
      : PriceRules;

/**
 * One offer as `applyPromotions` reads it: a `promotions` row, its dates as
 * Dates or ISO strings (the till's catalogue holds strings).
 */
export interface PromotionDefinition {
  id: string;
  name: string;
  type: PromotionType;
  rules: Record<string, unknown>;
  targets: PromotionItems;
  excludes: PromotionItems;
  /** Null or empty: every branch. */
  locationIds: string[] | null;
  eligibility: PromotionEligibility;
  startsAt: Date | string | null;
  endsAt: Date | string | null;
  schedule: PromotionSchedule | null;
  receiptLabel: string;
  isActive: boolean;
}

// ---------------------------------------------------------------------------
// Making and changing an offer

const MONEY = z.number().finite().max(1_000_000_000);
const ID = z.string().regex(/^[0-9a-f]{24}$/i, "Not a valid id").transform((value) => value.toLowerCase());
const IDS = z.array(ID).max(500, PROMOTION_ERRORS.tooMany).transform((ids) => [...new Set(ids)]);
const PERCENT = z.number({ error: PROMOTION_ERRORS.percent }).finite().gt(0, PROMOTION_ERRORS.percent).max(100, PROMOTION_ERRORS.percent);
const TIME = z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/, PROMOTION_ERRORS.scheduleTime);
// A Date too: the route's body is parsed once, then the service checks the merged offer again (`checkedPromotion`).
const optionalDate = z
  .union([z.iso.datetime({ offset: true }).transform((value) => new Date(value)), z.date(), z.null()])
  .optional()
  .transform((value) => value ?? null);

const OffSchema = z
  .object({ type: z.enum(["percent", "amount"]), value: MONEY.gt(0, PROMOTION_ERRORS.value) })
  .strict()
  .superRefine((off, ctx) => {
    if (off.type === "percent" && off.value > 100) ctx.addIssue({ code: "custom", path: ["value"], message: PROMOTION_ERRORS.percent });
  });

const StoredBuyXGetYRules = z.strictObject({
  buyQty: z.number({ error: PROMOTION_ERRORS.buyQty }).int(PROMOTION_ERRORS.buyQty).min(1, PROMOTION_ERRORS.buyQty),
  getQty: z.number({ error: PROMOTION_ERRORS.getQty }).int(PROMOTION_ERRORS.getQty).min(1, PROMOTION_ERRORS.getQty),
  percentOff: PERCENT.default(100),
});

const RULE_SCHEMAS = {
  buy_x_get_y: StoredBuyXGetYRules.extend({
    buyQty: StoredBuyXGetYRules.shape.buyQty.max(100, PROMOTION_ERRORS.buyQty),
    getQty: StoredBuyXGetYRules.shape.getQty.max(100, PROMOTION_ERRORS.getQty),
  }),
  quantity: z.object({ minQty: z.number({ error: PROMOTION_ERRORS.minQty }).finite().gt(0, PROMOTION_ERRORS.minQty).max(1_000_000), off: OffSchema }).strict(),
  spend: z.object({ minSpend: MONEY.gt(0, PROMOTION_ERRORS.minSpend), off: OffSchema }).strict(),
  price: z
    .object({ price: MONEY.min(0, PROMOTION_ERRORS.price).optional(), percentOff: PERCENT.optional() })
    .strict()
    .refine((rules) => (rules.price === undefined) !== (rules.percentOff === undefined), { message: PROMOTION_ERRORS.priceOrPercent }),
} satisfies Record<PromotionType, z.ZodType>;

/** The rules of `type`, checked; throws `ValidationError` on the `rules` field. */
export function parsePromotionRules<T extends PromotionType>(type: T, rules: unknown): PromotionRulesOf<T> {
  const parsed = RULE_SCHEMAS[type].safeParse(rules);
  if (parsed.success) return parsed.data as PromotionRulesOf<T>;
  throw new ValidationError(issuesOf(parsed.error, "rules"));
}

/** The rules of a stored offer, or null when they no longer read as its type's (it then takes nothing off). */
export function readPromotionRules<T extends PromotionType>(type: T, rules: unknown): PromotionRulesOf<T> | null {
  // Supplier schemes are stored in stock units, so a case offer can exceed the manual form's limits.
  const schema = type === "buy_x_get_y" ? StoredBuyXGetYRules : RULE_SCHEMAS[type];
  const parsed = schema?.safeParse(rules);
  return parsed?.success ? (parsed.data as PromotionRulesOf<T>) : null;
}

const ItemsSchema = z
  .object({ productIds: IDS.optional(), categoryIds: IDS.optional(), brandIds: IDS.optional() })
  .strict()
  .transform((items) => Object.fromEntries(Object.entries(items).filter(([, ids]) => ids && ids.length > 0)) as PromotionItems);

export const PromotionEligibilitySchema = z.union([
  z.object({ everyone: z.literal(true) }).strict(),
  z.object({ tiers: z.array(z.string().trim().min(1).max(60)).min(1, "Choose at least one tier").max(20) }).strict(),
  z.object({ groups: z.array(ID).min(1, "Choose at least one group").max(50) }).strict(),
]);

const ScheduleSchema = z
  .object({
    days: z.array(z.number().int().min(0).max(6)).max(7).optional(),
    from: TIME.optional(),
    to: TIME.optional(),
  })
  .strict()
  .superRefine((schedule, ctx) => {
    if (schedule.days && schedule.days.length === 0) ctx.addIssue({ code: "custom", path: ["days"], message: PROMOTION_ERRORS.scheduleDays });
    if ((schedule.from === undefined) !== (schedule.to === undefined) || (schedule.from !== undefined && schedule.from === schedule.to)) {
      ctx.addIssue({ code: "custom", path: ["to"], message: PROMOTION_ERRORS.scheduleTime });
    }
  })
  .transform((schedule): PromotionSchedule | null => {
    const days = schedule.days ? [...new Set(schedule.days)].sort((a, b) => a - b) : undefined;
    const out: PromotionSchedule = {
      ...(days && days.length < 7 ? { days } : {}),
      ...(schedule.from && schedule.to ? { from: schedule.from, to: schedule.to } : {}),
    };
    return Object.keys(out).length > 0 ? out : null;
  });

/** Every field as a patch may send it: no defaults, so a patch never resets what it left out. */
const PromotionFields = z.object({
  name: z.string().trim().min(1, PROMOTION_ERRORS.nameRequired).max(120),
  type: z.enum(PROMOTION_TYPES),
  rules: z.record(z.string(), z.unknown()),
  targets: ItemsSchema,
  excludes: ItemsSchema,
  /** Null or empty: every branch. */
  locationIds: z
    .array(ID)
    .max(500, PROMOTION_ERRORS.tooMany)
    .nullable()
    .transform((ids) => (ids && ids.length > 0 ? [...new Set(ids)] : null)),
  eligibility: PromotionEligibilitySchema,
  startsAt: optionalDate,
  endsAt: optionalDate,
  schedule: ScheduleSchema.nullable().transform((schedule) => schedule ?? null),
  /** What the receipt calls it; empty: its name. */
  receiptLabel: z.string().trim().max(60).nullable(),
  isActive: z.boolean(),
});

type PromotionFieldsOut = z.infer<typeof PromotionFields>;

function checkPromotion(input: Partial<PromotionFieldsOut>, ctx: z.RefinementCtx): void {
  if (input.startsAt && input.endsAt && input.endsAt <= input.startsAt) {
    ctx.addIssue({ code: "custom", path: ["endsAt"], message: PROMOTION_ERRORS.endsBeforeStarts });
  }
  if (input.type && input.rules) {
    const parsed = RULE_SCHEMAS[input.type].safeParse(input.rules);
    if (!parsed.success) {
      for (const issue of parsed.error.issues) {
        ctx.addIssue({ code: "custom", path: ["rules", ...issue.path.map(String)], message: issue.code === "unrecognized_keys" ? PROMOTION_ERRORS.rulesForType : issue.message });
      }
    }
  }
}

/** POST /api/marketing/promotions: what is left out takes its default. */
export const PromotionInputSchema = PromotionFields.extend({
  targets: PromotionFields.shape.targets.default({}),
  excludes: PromotionFields.shape.excludes.default({}),
  locationIds: PromotionFields.shape.locationIds.default(null),
  eligibility: PromotionEligibilitySchema.default({ everyone: true }),
  schedule: PromotionFields.shape.schedule.default(null),
  receiptLabel: PromotionFields.shape.receiptLabel.default(null),
  isActive: z.boolean().default(true),
}).superRefine(checkPromotion);
export type PromotionInput = z.infer<typeof PromotionInputSchema>;

/** PATCH /api/marketing/promotions/:id: any of the fields; the service checks the whole offer after it (`checkedPromotion`). */
export const PromotionPatchSchema = PromotionFields.partial();
export type PromotionPatch = z.infer<typeof PromotionPatchSchema>;

function issuesOf(error: z.ZodError, prefix?: string): Record<string, string[]> {
  const errors: Record<string, string[]> = {};
  for (const issue of error.issues) {
    const path = [...(prefix ? [prefix] : []), ...issue.path.map(String)].join(".") || "_error";
    (errors[path] ??= []).push(issue.message);
  }
  return errors;
}

/** The whole offer, checked as a new one is, its rules read as its type's. */
export function checkedPromotion(input: unknown): PromotionInput {
  const parsed = PromotionInputSchema.safeParse(input);
  if (!parsed.success) throw new ValidationError(issuesOf(parsed.error));
  return { ...parsed.data, rules: parsePromotionRules(parsed.data.type, parsed.data.rules) as unknown as Record<string, unknown> };
}

/** An offer's state as a list shows it: its switch, then its dates. */
export type PromotionStatus = "active" | "scheduled" | "ended" | "inactive";

export function promotionStatusOf(promotion: Pick<PromotionDefinition, "isActive" | "startsAt" | "endsAt">, now: Date = new Date()): PromotionStatus {
  if (!promotion.isActive) return "inactive";
  const endsAt = promotion.endsAt ? new Date(promotion.endsAt) : null;
  const startsAt = promotion.startsAt ? new Date(promotion.startsAt) : null;
  if (endsAt && endsAt <= now) return "ended";
  if (startsAt && startsAt > now) return "scheduled";
  return "active";
}
