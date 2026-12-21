import * as z from "zod";
import { locales } from "@/config/i18n.config";
import { CONSENT_STATES, type ConsentState } from "@/lib/marketing/marketing-values";

/**
 * A segment's rules (docs/CRM_PLAN.md §4.7): what a customer must match to be
 * in it. Every rule present must hold (AND; no OR in the first version);
 * a list rule matches any one of its values. A rule left out does not narrow.
 *
 * Client-safe: the builder validates with the same schema the API refuses
 * with, and `lib/marketing/segments.ts` turns the rules into SQL.
 */

/** The longest look back or ahead a day rule takes: ten years. */
export const MAX_SEGMENT_DAYS = 3650;
/** The most values one list rule holds. */
export const MAX_SEGMENT_VALUES = 50;
export const SEGMENT_NAME_MAX = 80;

/** "Last bought more than N days ago" (asleep) or "within the last N days" (active). */
export const LAST_PURCHASE_WHEN = ["more_than", "within"] as const;
export type LastPurchaseWhen = (typeof LAST_PURCHASE_WHEN)[number];

export interface SegmentRange {
  min?: number;
  max?: number;
}

export interface SegmentRules {
  /** Tier names, from Settings → Loyalty; matched on lifetime points (P9). */
  tiers?: string[];
  groupIds?: string[];
  /** Any one of these tags. */
  tags?: string[];
  /** The branch they were first added at. */
  createdLocationIds?: string[];
  /** A branch they bought at. */
  boughtAtLocationIds?: string[];
  /** What they spent, from–to. */
  spent?: SegmentRange;
  /** How many times they bought, from–to. */
  purchases?: SegmentRange;
  lastPurchase?: { when: LastPurchaseWhen; days: number };
  /** Their first purchase was within the last N days. */
  firstPurchaseWithinDays?: number;
  /** 1–12. */
  birthdayMonths?: number[];
  /** true: they owe something; false: they owe nothing. */
  hasDue?: boolean;
  /** true: they have store credit; false: none. */
  hasStoreCredit?: boolean;
  /** Points they hold now, at least. */
  minPoints?: number;
  smsConsent?: ConsentState[];
  emailConsent?: ConsentState[];
  /** The language their messages go in (locale codes). */
  languages?: string[];
}

export type SegmentRuleKey = keyof SegmentRules;

/** The rules that read what a customer bought: only for someone who may read sales (P11). */
export const PURCHASE_RULES = ["boughtAtLocationIds", "spent", "purchases", "lastPurchase", "firstPurchaseWithinDays"] as const satisfies readonly SegmentRuleKey[];
/** The rules that read what a customer owes: only for the finance readers (`customerDuesReadable`). */
export const DUES_RULES = ["hasDue"] as const satisfies readonly SegmentRuleKey[];

const recordId = z
  .string()
  .regex(/^[0-9a-f]{24}$/i, "Not a valid id")
  .transform((value) => value.toLowerCase());

/** A list rule: trimmed, without repeats; empty is the same as left out. */
function list<T extends z.ZodType>(item: T) {
  return z
    .array(item)
    .max(MAX_SEGMENT_VALUES, `At most ${MAX_SEGMENT_VALUES} values`)
    .transform((values) => [...new Set(values as unknown[])] as z.output<T>[]);
}

const days = z.number().int("Whole days").min(1, "At least 1 day").max(MAX_SEGMENT_DAYS, `At most ${MAX_SEGMENT_DAYS} days`);

function range(options: { integer: boolean }) {
  const bound = options.integer ? z.number().int().min(0).max(1_000_000) : z.number().finite().min(0).max(1_000_000_000_000);
  return z
    .object({ min: bound.optional(), max: bound.optional() })
    .strict()
    .refine((value) => value.min === undefined || value.max === undefined || value.min <= value.max, {
      message: "The lower figure is above the upper one",
      path: ["max"],
    });
}

export const SegmentRulesSchema = z
  .object({
    tiers: list(z.string().trim().min(1).max(60)).optional(),
    groupIds: list(recordId).optional(),
    tags: list(z.string().trim().min(1).max(60)).optional(),
    createdLocationIds: list(recordId).optional(),
    boughtAtLocationIds: list(recordId).optional(),
    spent: range({ integer: false }).optional(),
    purchases: range({ integer: true }).optional(),
    lastPurchase: z.object({ when: z.enum(LAST_PURCHASE_WHEN), days }).strict().optional(),
    firstPurchaseWithinDays: days.optional(),
    birthdayMonths: list(z.number().int().min(1).max(12)).optional(),
    hasDue: z.boolean().optional(),
    hasStoreCredit: z.boolean().optional(),
    minPoints: z.number().int("Whole points").min(0).max(1_000_000_000).optional(),
    smsConsent: list(z.enum(CONSENT_STATES)).optional(),
    emailConsent: list(z.enum(CONSENT_STATES)).optional(),
    languages: list(z.enum(locales)).optional(),
  })
  .strict()
  .transform((rules) => compactRules(rules as SegmentRules))
  .refine((rules) => !isEmptyRules(rules), { message: "Add at least one rule", path: ["_root"] });

export const SegmentBodySchema = z.object({
  name: z.string().trim().min(1, "Name the segment").max(SEGMENT_NAME_MAX),
  rules: SegmentRulesSchema,
});
export type SegmentBody = z.infer<typeof SegmentBodySchema>;

export const SegmentPatchSchema = SegmentBodySchema.partial();
export type SegmentPatch = z.infer<typeof SegmentPatchSchema>;

/** The builder's live count: rules not saved yet. */
export const SegmentCountBodySchema = z.object({ rules: SegmentRulesSchema });

/** The rules without the ones that say nothing: an empty list, an open range. */
export function compactRules(rules: SegmentRules): SegmentRules {
  const out: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(rules)) {
    if (value === undefined || value === null) continue;
    if (Array.isArray(value) && value.length === 0) continue;
    if ((key === "spent" || key === "purchases") && (value as SegmentRange).min === undefined && (value as SegmentRange).max === undefined) continue;
    out[key] = value;
  }
  return out as SegmentRules;
}

export function isEmptyRules(rules: SegmentRules): boolean {
  return Object.keys(compactRules(rules)).length === 0;
}

/**
 * Stored rules, as they are read back: what passes the schema, else null (a
 * row nobody could have saved through the API). A null segment matches nobody.
 */
export function parseSegmentRules(raw: unknown): SegmentRules | null {
  const parsed = SegmentRulesSchema.safeParse(raw);
  return parsed.success ? parsed.data : null;
}

export function usesPurchaseRules(rules: SegmentRules): boolean {
  return PURCHASE_RULES.some((key) => rules[key] !== undefined);
}

export function usesDuesRules(rules: SegmentRules): boolean {
  return DUES_RULES.some((key) => rules[key] !== undefined);
}
