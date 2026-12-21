import * as z from "zod";
import { PAY_FREQUENCIES, PAY_ITEM_SECTIONS, PAY_RUN_ITEM_KINDS, PAY_RUN_KINDS, PAY_RUN_STATUSES } from "@/lib/hr/hr-values";

/**
 * Request shapes of pay runs, their payments, payslips and files, and the
 * payments of payroll deductions (docs/HRM_PLAN.md P24–P30; lib/hr/pay-runs.ts,
 * pay-run-payments.ts, payslip.ts, payroll-exports.ts, payroll-liabilities.ts).
 * Client-safe.
 */

const recordId = z.string().regex(/^[0-9a-f]{24}$/i, "Not a valid id");
const day = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, "Choose a date");
const text = (max: number) => z.string().trim().max(max);
const positive = (message: string) => z.number().finite("Must be a number").positive(message).max(1e12);
const version = z.number().int().min(0).optional();
const reason = text(500).pipe(z.string().min(1, "Say why"));

export const PayRunListQuerySchema = z.object({
  status: z.enum([...PAY_RUN_STATUSES, "all"]).optional(),
  /** HRM2: monthly runs or bonus runs. */
  kind: z.enum([...PAY_RUN_KINDS, "all"]).optional(),
  from: day.optional(),
  to: day.optional(),
  search: text(60).optional(),
});

export const PayRunCreateSchema = z.object({
  frequency: z.enum(PAY_FREQUENCIES),
  /** Any day of the period to pay. */
  day,
  payDay: day.nullish(),
  /** One branch; none is every branch. */
  locationId: recordId.nullish(),
});

export const PayRunVersionSchema = z.object({ version });

export const PayRunItemSchema = z.object({
  section: z.enum(PAY_ITEM_SECTIONS),
  kind: z.enum(PAY_RUN_ITEM_KINDS),
  name: text(120).pipe(z.string().min(1, "Name the line")),
  /** A correction may be below zero; an absence is always taken off. */
  amount: z.number().finite("Must be a number").min(-1e12).max(1e12),
  quantity: z.number().finite().min(0).max(1e6).nullish(),
});

export const PayRunPaySchema = z.object({
  /** The lines to pay; none is everyone still owed. */
  lineIds: z.array(recordId).max(1000).nullish(),
  /** Part of one person's pay. */
  amount: positive("Enter the amount paid").nullish(),
  day: day.nullish(),
  accountId: recordId,
  reference: text(120).nullish(),
  allowOverdraw: z.boolean().optional(),
});

export const PayRunVoidSchema = z.object({ reason, version });

export const ReasonSchema = z.object({ reason });

export const PayslipQuerySchema = z.object({
  lineId: recordId.optional(),
  locale: z.string().max(10).optional(),
});

export const PayslipEmailSchema = z.object({
  lineIds: z.array(recordId).max(1000).nullish(),
});

export const PayRunFileQuerySchema = z.object({
  kind: z.enum(["bank", "lines"]),
});

export const EmployeePayslipsQuerySchema = z.object({
  employeeId: recordId,
});

export const LiabilityListQuerySchema = z.object({
  from: day.optional(),
  to: day.optional(),
});

export const LiabilityPaymentSchema = z.object({
  amount: positive("Enter the amount paid"),
  day: day.nullish(),
  accountId: recordId,
  liabilityAccountId: recordId.nullish(),
  reference: text(120).nullish(),
  note: text(1000).nullish(),
  allowOverdraw: z.boolean().optional(),
});
