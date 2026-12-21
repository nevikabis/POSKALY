import * as z from "zod";
import { PAY_CHANGE_BASES, PAY_CHANGE_STATUSES } from "@/lib/hr/hr-values";
import { PAY_CHANGE_LIMITS } from "@/lib/hr/pay-changes-rules";

/**
 * Request shapes of pay changes (docs/HRM2_PLAN.md §4.11, Q21;
 * lib/hr/pay-changes.ts): one person's proposal, a batch for many and its
 * lines, and a decision. Client-safe, so the dialogs check what the routes
 * check.
 */

const recordId = z.string().regex(/^[0-9a-f]{24}$/i, "Not a valid id");
const day = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, "Choose a date");
const text = (max: number) => z.string().trim().max(max);
const amount = z.number().finite("Must be a number").min(0, "Cannot be negative").max(PAY_CHANGE_LIMITS.amount);

/** The new rate: an amount, or a percent of the rate on its day (a cut is below zero); and why. */
const newRate = {
  toAmount: amount.nullish(),
  percent: z.number().finite("Must be a number").min(-100).max(PAY_CHANGE_LIMITS.percent).nullish(),
  reason: text(PAY_CHANGE_LIMITS.reason).nullish(),
};
const saysTheRate = (value: { toAmount?: number | null; percent?: number | null }) => (value.toAmount ?? null) !== null || (value.percent ?? null) !== null;
const RATE_NEEDED = { message: "Enter the new rate or a percent", path: ["toAmount"] };

export const PayChangeProposeSchema = z.object({ employeeId: recordId, effectiveFrom: day, ...newRate }).refine(saysTheRate, RATE_NEEDED);
export type PayChangeProposeInput = z.infer<typeof PayChangeProposeSchema>;

/** Probation's "Confirm" with a new rate from the day they are confirmed (§4.10). */
export const PayChangeOnConfirmSchema = z.object(newRate).refine(saysTheRate, RATE_NEEDED);
export type PayChangeOnConfirmInput = z.infer<typeof PayChangeOnConfirmSchema>;

/**
 * Who a batch is for: everyone paid from the day, or a branch, a department or
 * some people. From a closed appraisal round, each person shared a raise gets
 * the percent their band suggests instead of `value`.
 */
export const PayChangeBatchSchema = z
  .object({
    name: text(PAY_CHANGE_LIMITS.batchName).pipe(z.string().min(1, "Name the batch")),
    effectiveFrom: day,
    basis: z.enum(PAY_CHANGE_BASES),
    /** A percent, or an amount added to each rate. */
    value: z.number().finite("Must be a number").min(-PAY_CHANGE_LIMITS.amount).max(PAY_CHANGE_LIMITS.amount),
    reason: text(PAY_CHANGE_LIMITS.reason).nullish(),
    locationId: recordId.nullish(),
    departmentId: recordId.nullish(),
    employeeIds: z.array(recordId).max(PAY_CHANGE_LIMITS.batchPeople).optional(),
    appraisalCycleId: recordId.nullish(),
  })
  .refine((value) => !value.appraisalCycleId || value.basis === "percent", { message: "A round's raises are percents", path: ["basis"] });
export type PayChangeBatchInput = z.infer<typeof PayChangeBatchSchema>;

/** One line of a draft batch: its new rate changed, or taken out. */
export const PayChangeBatchLineSchema = z.object({
  toAmount: amount.optional(),
  remove: z.boolean().optional(),
});

export const PayChangeDecisionSchema = z.object({
  decision: z.enum(["approve", "reject"]),
  note: text(500).nullish(),
});
export type PayChangeDecisionInput = z.infer<typeof PayChangeDecisionSchema>;

export const PayChangeListQuerySchema = z.object({
  status: z.enum(PAY_CHANGE_STATUSES).optional(),
  employeeId: recordId.optional(),
  batchId: recordId.optional(),
});
