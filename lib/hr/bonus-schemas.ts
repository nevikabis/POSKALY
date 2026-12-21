import * as z from "zod";
import { BULK_LINE_BASES } from "@/lib/hr/bonus-rules";
import { BONUS_BASES, EMPLOYMENT_TYPES, PAY_ITEM_SECTIONS, PAY_RUN_ITEM_KINDS } from "@/lib/hr/hr-values";

/**
 * Request shapes of festival bonuses (docs/HRM2_PLAN.md §4.5): the templates,
 * a bonus run's preview and its making, a person's bonus changed on its
 * draft, and one line given to several people of a monthly draft
 * (lib/hr/bonus.ts, lib/hr/pay-runs.ts `addPayRunItems`). Client-safe.
 */

const recordId = z.string().regex(/^[0-9a-f]{24}$/i, "Not a valid id");
const day = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, "Choose a date");
const text = (max: number) => z.string().trim().max(max);
const money = z.number().finite("Must be a number").min(0).max(1e12);
const version = z.number().int().min(0).optional();

export const BonusAppliesToSchema = z.object({
  everyone: z.boolean(),
  departmentIds: z.array(recordId).max(200).optional(),
  jobTitles: z.array(text(120)).max(200).optional(),
  roleIds: z.array(recordId).max(200).optional(),
  employeeIds: z.array(recordId).max(2000).optional(),
});

/** What decides who gets how much: a template's rules, or a bonus run's own. */
export const BonusRulesSchema = z.object({
  basis: z.enum(BONUS_BASES),
  /** A percent (up to 1000) or, for `fixed`, money. */
  value: money,
  minServiceMonths: z.number().int().min(0).max(600),
  prorateByService: z.boolean(),
  includeProbation: z.boolean(),
  employmentTypes: z.array(z.enum(EMPLOYMENT_TYPES)).max(EMPLOYMENT_TYPES.length),
  appliesTo: BonusAppliesToSchema,
});

export const BonusTemplateSchema = BonusRulesSchema.extend({
  name: text(80).pipe(z.string().min(1, "Name the template")),
  recoverAdvances: z.boolean(),
  /** The expense account the bonus is booked to; none is Settings → HR's. */
  accountId: recordId.nullish(),
  taxable: z.boolean(),
  isActive: z.boolean().optional(),
});

export const BonusPreviewSchema = z.object({
  templateId: recordId.nullish(),
  title: text(120).pipe(z.string().min(1, "Name the bonus")),
  rules: BonusRulesSchema,
  payDay: day,
  /** One branch; none is every branch. */
  locationId: recordId.nullish(),
});

export const BonusRunCreateSchema = BonusPreviewSchema.extend({
  /** A person's bonus changed by hand, or someone left out. */
  overrides: z
    .array(z.object({ employeeId: recordId, amount: money.nullish(), excluded: z.boolean().optional() }))
    .max(5000)
    .optional(),
});

export const BonusLineSchema = z.object({ amount: money.pipe(z.number().positive("Enter the bonus")), version });

export const PayRunItemsSchema = z.object({
  lineIds: z.array(recordId).min(1, "Choose the people").max(2000),
  section: z.enum(PAY_ITEM_SECTIONS),
  kind: z.enum(PAY_RUN_ITEM_KINDS),
  name: text(120).pipe(z.string().min(1, "Name the line")),
  basis: z.enum(BULK_LINE_BASES),
  value: z.number().finite("Must be a number").min(-1e12).max(1e12),
  version,
});
