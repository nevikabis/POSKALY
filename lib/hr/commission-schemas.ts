import * as z from "zod";
import { COMMISSION_APPLIES_TO, COMMISSION_PERIODS, COMMISSION_RULE_KINDS, COMMISSION_SCOPES } from "@/lib/hr/hr-values";

/**
 * The bodies of the commission routes (docs/HRM_PLAN.md P28): a login's rate
 * from a day on (Team), and a commission rule (HR → Payroll → Commission
 * rules). The services check the rest: the rule's role, person and item
 * exist, a past day was confirmed, no approved pay run is in the way.
 */

const recordId = z.string().regex(/^[0-9a-f]{24}$/i, "Not a valid id").transform((id) => id.toLowerCase());
const day = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, "Pick a day");
const percent = z.number().min(0, "A percent cannot be negative").max(100, "A percent cannot exceed 100");
const amount = z.number().min(0, "An amount cannot be negative").max(1_000_000_000_000, "That amount is too large");

/** POST /api/staff/:id/commission */
export const CommissionRateSchema = z.object({
  rate: percent.nullable(),
  effectiveFrom: day.optional(),
  confirmBackdated: z.boolean().optional(),
});

export const CommissionRuleSchema = z
  .object({
    name: z.string().trim().min(1, "Name the rule").max(80),
    kind: z.enum(COMMISSION_RULE_KINDS),
    appliesTo: z.enum(COMMISSION_APPLIES_TO),
    roleId: recordId.nullable().optional(),
    userId: recordId.nullable().optional(),
    scope: z.enum(COMMISSION_SCOPES),
    scopeId: recordId.nullable().optional(),
    rate: percent.nullable().optional(),
    period: z.enum(COMMISSION_PERIODS).nullable().optional(),
    threshold: amount.nullable().optional(),
    bonusAmount: amount.nullable().optional(),
    bonusRate: percent.nullable().optional(),
    effectiveFrom: day,
    effectiveTo: day.nullable().optional(),
    isActive: z.boolean().optional(),
  })
  .superRefine((value, ctx) => {
    const need = (path: string, message: string) => ctx.addIssue({ code: "custom", path: [path], message });
    if (value.appliesTo === "role" && !value.roleId) need("roleId", "Pick the role");
    if (value.appliesTo === "person" && !value.userId) need("userId", "Pick the person");
    if (value.scope !== "all" && !value.scopeId) need("scopeId", "Pick what the rule covers");
    if (value.kind === "rate" && (value.rate === null || value.rate === undefined)) need("rate", "Give the percent");
    if (value.kind === "service" && (value.rate === null || value.rate === undefined) && !value.bonusAmount) need("rate", "Give a percent or an amount per service");
    if (value.kind === "target_bonus") {
      if (!value.period) need("period", "Pick a week or a month");
      if (!value.bonusAmount && !value.bonusRate) need("bonusAmount", "Give a bonus amount or a percent");
    }
    if (value.effectiveTo && value.effectiveTo < value.effectiveFrom) need("effectiveTo", "The last day cannot be before the first");
  });

export type CommissionRuleInput = z.infer<typeof CommissionRuleSchema>;
