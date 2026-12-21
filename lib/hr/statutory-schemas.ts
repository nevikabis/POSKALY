import * as z from "zod";
import { isDay } from "@/lib/dates/business-time";

/** The provident fund and gratuity routes' bodies (docs/HRM2_PLAN.md §4.8, §4.9). */

export const StatutoryQuerySchema = z.object({
  /** With a day: what leaving on it would settle (the end-of-employment dialog). */
  endDate: z.string().refine(isDay, "Pick a date").optional(),
});

/** A member's first day set by hand; null goes back to the rule of Settings → HR. */
export const PfMemberFromSchema = z.object({
  memberFrom: z.string().refine(isDay, "Pick a date").nullable(),
});
export type PfMemberFromInput = z.infer<typeof PfMemberFromSchema>;

const openingAmount = z.number().min(0).max(1_000_000_000).nullable().optional();

/** One opening balance: an employee's code, the day it stood at, and any of the three figures. */
export const StatutoryOpeningRowSchema = z.object({
  code: z.string().trim().min(1).max(40),
  day: z.string().refine(isDay, "Pick a date"),
  pfEmployee: openingAmount,
  pfEmployer: openingAmount,
  gratuity: openingAmount,
});
export type StatutoryOpeningRowInput = z.infer<typeof StatutoryOpeningRowSchema>;

/** Opening balances from a CSV file (code, day, pf_employee, pf_employer, gratuity) or from rows; a dry run only reads and marks them. */
export const StatutoryOpeningImportSchema = z.object({
  csv: z.string().max(500_000).optional(),
  rows: z.array(StatutoryOpeningRowSchema).max(2000).optional(),
  dryRun: z.boolean().optional(),
});
export type StatutoryOpeningImportInput = z.infer<typeof StatutoryOpeningImportSchema>;
