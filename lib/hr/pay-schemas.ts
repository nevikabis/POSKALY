import * as z from "zod";
import { ADVANCE_RECOVERY_MODES, ADVANCE_STATUSES, PAY_ITEM_CALCS, PAY_ITEM_SECTIONS, PAY_TYPES } from "@/lib/hr/hr-values";
import { PAY_LIMITS } from "@/lib/hr/pay-rules";

/**
 * Request shapes of the pay structure and advances (docs/HRM_PLAN.md P23,
 * P27; lib/hr/pay-rates.ts, pay-items.ts, pay-templates.ts, advances.ts).
 * Client-safe.
 */

const recordId = z.string().regex(/^[0-9a-f]{24}$/i, "Not a valid id");
const day = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, "Choose a date");
const text = (max: number) => z.string().trim().max(max);
const amount = z.number().finite("Must be a number").min(0, "Cannot be negative").max(PAY_LIMITS.amount);
const positive = (message: string) => z.number().finite("Must be a number").positive(message).max(1e12);

export const PayRateSchema = z.object({
  effectiveFrom: day,
  payType: z.enum(PAY_TYPES),
  amount,
  /** One hour of overtime, multiplier included; empty works it out from the rate. */
  overtimeHourlyRate: amount.nullish(),
  note: text(PAY_LIMITS.note).nullish(),
});

export const PayItemSchema = z.object({
  section: z.enum(PAY_ITEM_SECTIONS),
  name: text(PAY_LIMITS.itemName).pipe(z.string().min(1, "Name the line")),
  calc: z.enum(PAY_ITEM_CALCS),
  value: amount,
  prorate: z.boolean().optional(),
  /** HRM2 Q18: counted as taxable income; on when not said. */
  taxable: z.boolean().optional(),
  accountId: recordId.nullish(),
  effectiveFrom: day,
  effectiveTo: day.nullish(),
});

export const PayItemPatchSchema = PayItemSchema.partial();

export const PayDetailsSchema = z.object({
  bankAccountName: text(120).nullish(),
  bankName: text(120).nullish(),
  bankAccountNumber: text(60).nullish(),
  bankRouting: text(60).nullish(),
  taxId: text(60).nullish(),
});

const TemplateItemSchema = z.object({
  section: z.enum(PAY_ITEM_SECTIONS),
  name: text(PAY_LIMITS.itemName).pipe(z.string().min(1, "Name the line")),
  calc: z.enum(PAY_ITEM_CALCS),
  value: amount,
  prorate: z.boolean(),
  accountId: recordId.nullish(),
});

export const PayTemplateSchema = z.object({
  name: text(PAY_LIMITS.templateName).pipe(z.string().min(1, "Name the template")),
  payType: z.enum(PAY_TYPES),
  amount,
  items: z.array(TemplateItemSchema).max(PAY_LIMITS.templateItems).default([]),
  isActive: z.boolean().optional(),
});

export const PayTemplatePatchSchema = PayTemplateSchema.partial();

export const ApplyPayTemplateSchema = z.object({
  templateId: recordId,
  /** The day the template's rate and lines start from. */
  effectiveFrom: day,
});

export const AdvanceSchema = z.object({
  employeeId: recordId,
  amount: positive("Enter the amount"),
  day: day.nullish(),
  /** Cash, bank, or Cash in transit (a till's cash out). */
  accountId: recordId,
  recovery: z.enum(ADVANCE_RECOVERY_MODES),
  perRunAmount: positive("Enter what each pay run takes back").nullish(),
  note: text(1000).nullish(),
  allowOverdraw: z.boolean().optional(),
});

export const AdvanceRepaySchema = z.object({
  amount: positive("Enter what was paid back"),
  day: day.nullish(),
  accountId: recordId,
});

export const AdvanceWriteOffSchema = z.object({
  /** Empty: all that is left. */
  amount: positive("Enter what is written off").nullish(),
  day: day.nullish(),
  reason: text(500).pipe(z.string().min(1, "Say why")),
});

export const AdvanceReverseSchema = z.object({
  reason: text(500).pipe(z.string().min(1, "Say why")),
});

export const AdvanceListQuerySchema = z.object({
  from: day.optional(),
  to: day.optional(),
  status: z.enum([...ADVANCE_STATUSES, "all"] as const).optional(),
  employeeId: recordId.optional(),
});
