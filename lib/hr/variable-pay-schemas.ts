import * as z from "zod";
import { ATTENDANCE_WAIVER_KINDS, VARIABLE_PAY_BASES, VARIABLE_PAY_ENTRY_STATUSES } from "@/lib/hr/hr-values";
import { VARIABLE_PAY_LIMITS as L } from "@/lib/hr/variable-pay-rules";

/**
 * Request shapes of forgiven days and variable pay (docs/HRM2_PLAN.md §4.4,
 * §4.6; lib/hr/attendance-waivers.ts, lib/hr/variable-pay.ts). Client-safe.
 */

const recordId = z.string().regex(/^[0-9a-f]{24}$/i, "Not a valid id");
const day = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, "Choose a date");
const text = (max: number) => z.string().trim().max(max);
const money = (max: number) => z.number().finite("Must be a number").min(0, "Cannot be negative").max(max);

export const WaiverSchema = z.object({
  employeeId: recordId,
  day,
  kind: z.enum(ATTENDANCE_WAIVER_KINDS),
  reason: text(500).pipe(z.string().min(1, "Say why")),
});

const AppliesToSchema = z.object({
  everyone: z.boolean(),
  departmentIds: z.array(recordId).max(200).optional(),
  jobTitles: z.array(text(120).pipe(z.string().min(1))).max(200).optional(),
  roleIds: z.array(recordId).max(200).optional(),
  employeeIds: z.array(recordId).max(2000).optional(),
});

const typeFields = {
  name: text(L.name).pipe(z.string().min(1, "Name it")),
  section: z.enum(["earning", "deduction"]),
  basis: z.enum(VARIABLE_PAY_BASES),
  rate: money(L.rate).nullish(),
  shiftLabel: text(L.shiftLabel).nullish(),
  accountId: recordId.nullish(),
  taxable: z.boolean().optional(),
  pfBase: z.boolean().optional(),
  appliesTo: AppliesToSchema.optional(),
  active: z.boolean().optional(),
};

export const VariablePayTypeSchema = z.object(typeFields);
export type VariablePayTypeInput = z.infer<typeof VariablePayTypeSchema>;
export const VariablePayTypePatchSchema = z.object(typeFields).partial();
export type VariablePayTypePatch = z.infer<typeof VariablePayTypePatchSchema>;

export const VariablePayEntrySchema = z.object({
  employeeId: recordId,
  typeId: recordId,
  day,
  quantity: money(L.quantity).nullish(),
  amount: money(L.amount).nullish(),
  note: text(L.note).nullish(),
});
export type VariablePayEntryInput = z.infer<typeof VariablePayEntrySchema>;

export const VariablePayEntryPatchSchema = VariablePayEntrySchema.pick({ day: true, quantity: true, amount: true, note: true }).partial();
export type VariablePayEntryPatch = z.infer<typeof VariablePayEntryPatchSchema>;

export const VariablePayEntryQuery = z.object({
  from: day.optional(),
  to: day.optional(),
  status: z.enum([...VARIABLE_PAY_ENTRY_STATUSES, "all"]).optional(),
  employeeId: recordId.optional(),
  typeId: recordId.optional(),
});
export type VariablePayEntryQueryInput = z.infer<typeof VariablePayEntryQuery>;

export const VariablePayGridQuery = z.object({ day: day.optional() });

export const VariablePayGridSchema = z.object({
  day,
  cells: z
    .array(
      z.object({
        employeeId: recordId,
        typeId: recordId,
        /** Empty (both null) cancels the cell's pending entry. */
        quantity: money(L.quantity).nullable(),
        amount: money(L.amount).nullable(),
      }),
    )
    .min(1)
    .max(L.gridCells),
});
export type VariablePayGridInput = z.infer<typeof VariablePayGridSchema>;

export const VariablePayImportSchema = z.object({
  csv: z.string().min(1, "Choose a file").max(2_000_000, "The file is too big"),
  /** True: only check it and show the rows. */
  dryRun: z.boolean().optional(),
});
