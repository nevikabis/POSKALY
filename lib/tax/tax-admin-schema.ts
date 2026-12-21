import * as z from "zod";
import { MAX_TAX_PERCENT, TAX_RATE_KINDS, TAX_TREATMENTS } from "@/lib/tax/tax-constants";

/** What a tax rate or group create/update may carry; lib/tax/tax-admin.ts owns the rules. */

const day = z
  .string()
  .regex(/^\d{4}-\d{2}-\d{2}$/, "Choose a day")
  .nullable()
  .optional();

export const TaxRateInputSchema = z.object({
  name: z.string().trim().min(1, "Tax rate name is required").max(60),
  code: z.string().trim().max(20).nullable().optional(),
  /** G4/G16: a percent (the default), a fixed amount per unit, or a withholding rate. */
  kind: z.enum(TAX_RATE_KINDS).optional(),
  /** Percent; 0–MAX_TAX_PERCENT (G3). Ignored for a fixed rate. */
  rate: z.number().finite().min(0).max(MAX_TAX_PERCENT).optional(),
  /** A fixed rate's amount per unit (G4). */
  amount: z.number().finite().min(0).nullable().optional(),
  /** A change set ahead (G5): the new percent (or amount) and the business day it starts; all null drop it. */
  scheduledRate: z.number().finite().min(0).max(MAX_TAX_PERCENT).nullable().optional(),
  scheduledAmount: z.number().finite().min(0).nullable().optional(),
  scheduledFrom: day,
  /** G20: the last business day the change lasts; null: it stays. */
  scheduledUntil: day,
  description: z.string().max(300).nullable().optional(),
  isActive: z.boolean().optional(),
  /** G9: switching the rate off also takes it out of every group that charges it. */
  detachFromGroups: z.boolean().optional(),
});

export const UpdateTaxRateSchema = TaxRateInputSchema.partial();

export const TaxGroupInputSchema = z.object({
  name: z.string().trim().min(1, "Tax group name is required").max(60),
  code: z.string().trim().max(20).nullable().optional(),
  description: z.string().max(300).nullable().optional(),
  /** G8: how its sales are reported. */
  treatment: z.enum(TAX_TREATMENTS).optional(),
  isActive: z.boolean().optional(),
  components: z
    .array(z.object({ rateId: z.string().regex(/^[a-f0-9]{24}$/i), compound: z.boolean().optional() }))
    .max(5)
    .default([]),
});

export const UpdateTaxGroupSchema = TaxGroupInputSchema.partial();

/** G14: a branch's overrides, the whole list at once (what the card saves). */
export const TaxBranchOverridesSchema = z.object({
  overrides: z
    .array(
      z.object({
        fromGroupId: z.string().regex(/^[a-f0-9]{24}$/i),
        /** Null: tax-free at this branch. */
        toGroupId: z.string().regex(/^[a-f0-9]{24}$/i).nullable(),
      }),
    )
    .max(100),
});
