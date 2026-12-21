import * as z from "zod";
import { HR_COLOURS, LEAVE_ACCRUALS, LEAVE_REQUEST_STATUSES } from "@/lib/hr/hr-values";

/**
 * Request shapes of leave and holidays (docs/HRM_PLAN.md §4.6): leave types,
 * holidays and their import, requests and their decisions, balance
 * adjustments. Client-safe, so the dialogs check what the routes check.
 */

const recordId = z.string().regex(/^[0-9a-f]{24}$/i, "Not a valid id");
const day = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, "Choose a date");
const text = (max: number) => z.string().trim().max(max);
/** Days in half-day steps. */
const halfDays = (min: number, max: number) =>
  z
    .number()
    .finite("Must be a number")
    .min(min)
    .max(max)
    .refine((value) => Math.round(value * 2) === value * 2, "Use whole or half days");

export const LEAVE_BOUNDS = { yearlyDays: 366, carryOver: 366, documentAfterDays: 366, adjust: 366, name: 60, note: 500, holidayName: 80 } as const;

export const LeaveTypeSchema = z.object({
  name: text(LEAVE_BOUNDS.name).pipe(z.string().min(1, "Name the leave type")),
  paid: z.boolean(),
  /** 0: no allowance kept (unpaid or compassionate leave). */
  yearlyDays: halfDays(0, LEAVE_BOUNDS.yearlyDays),
  accrual: z.enum(LEAVE_ACCRUALS),
  /** Null: every day left carries over. */
  carryOverMaxDays: halfDays(0, LEAVE_BOUNDS.carryOver).nullable(),
  allowNegative: z.boolean(),
  /** Null: never asks for one. */
  documentAfterDays: z.number().int().min(0).max(LEAVE_BOUNDS.documentAfterDays).nullable(),
  colour: z.enum(HR_COLOURS),
});
export type LeaveTypeInput = z.infer<typeof LeaveTypeSchema>;

export const LeaveTypeUpdateSchema = LeaveTypeSchema.partial().extend({
  isActive: z.boolean().optional(),
  position: z.number().int().min(0).max(10_000).optional(),
});
export type LeaveTypeUpdate = z.infer<typeof LeaveTypeUpdateSchema>;

export const HolidaySchema = z.object({
  day,
  name: text(LEAVE_BOUNDS.holidayName).pipe(z.string().min(1, "Name the holiday")),
  /** Null: every branch. */
  locationId: recordId.nullable(),
  paid: z.boolean(),
});
export type HolidayInput = z.infer<typeof HolidaySchema>;

export const HolidayUpdateSchema = HolidaySchema.partial();

export const HolidayListQuerySchema = z.object({
  year: z.coerce.number().int().min(1900).max(9999).optional(),
  location: recordId.optional(),
});

/** Holidays brought in: a CSV file's text, or the rows a copy from last year proposed. */
export const HolidayImportSchema = z.object({
  csv: z.string().max(200_000).optional(),
  rows: z.array(HolidaySchema).max(500).optional(),
  dryRun: z.boolean().optional(),
});

export const LeaveRequestSchema = z.object({
  employeeId: recordId,
  leaveTypeId: recordId,
  fromDay: day,
  toDay: day,
  startsHalf: z.boolean().default(false),
  endsHalf: z.boolean().default(false),
  reason: text(LEAVE_BOUNDS.note).nullish(),
  /** Entered and approved in one step, by someone who may approve. */
  approve: z.boolean().optional(),
  /** Shifts in the leave to cancel with the approval (P21). */
  cancelShiftIds: z.array(recordId).max(100).optional(),
});
export type LeaveRequestInput = z.infer<typeof LeaveRequestSchema>;

export const LeavePreviewQuerySchema = z.object({
  employeeId: recordId,
  leaveTypeId: recordId,
  fromDay: day,
  toDay: day,
  startsHalf: z.enum(["0", "1"]).optional(),
  endsHalf: z.enum(["0", "1"]).optional(),
  /** A request being looked at again: leave it out of the overlap check. */
  requestId: recordId.optional(),
});

export const LeaveDecisionSchema = z.object({
  version: z.number().int().min(0),
  note: text(LEAVE_BOUNDS.note).nullish(),
  cancelShiftIds: z.array(recordId).max(100).optional(),
});
export type LeaveDecisionInput = z.infer<typeof LeaveDecisionSchema>;

export const LeaveRequestListQuerySchema = z.object({
  status: z.enum(LEAVE_REQUEST_STATUSES).optional(),
  type: recordId.optional(),
  location: recordId.optional(),
  employee: recordId.optional(),
  /** The date filter's value: a named period or two days joined by "_". */
  date: z.string().max(40).optional(),
  search: text(100).optional(),
});

export const LeaveBalanceQuerySchema = z.object({
  location: recordId.optional(),
  employee: recordId.optional(),
  /** A day in the leave year to show; today when left out. */
  day: day.optional(),
});

export const LeaveAdjustSchema = z.object({
  employeeId: recordId,
  leaveTypeId: recordId,
  /** Plus adds days, minus takes them away. */
  days: halfDays(-LEAVE_BOUNDS.adjust, LEAVE_BOUNDS.adjust).refine((value) => value !== 0, "Enter the days to add or take away"),
  /** A day in the leave year to change; today's year when left out. */
  day: day.optional(),
  reason: text(LEAVE_BOUNDS.note).pipe(z.string().min(1, "Say why")),
});
export type LeaveAdjustInput = z.infer<typeof LeaveAdjustSchema>;

export const LeaveCalendarQuerySchema = z.object({
  month: z.string().regex(/^\d{4}-(0[1-9]|1[0-2])$/, "Choose a month"),
  location: recordId.optional(),
});
