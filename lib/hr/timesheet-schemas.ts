import * as z from "zod";
import { REASON_MAX } from "@/lib/hr/attendance-rules";

/**
 * The timesheets' request shapes (docs/HRM_PLAN.md §4.4, P16), client-safe:
 * the screens send these, the routes validate them.
 */

const id = z.string().regex(/^[0-9a-f]{24}$/i, "Not a valid id");
const day = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, "Choose a date");
const instant = z.iso.datetime({ offset: true });
/** Every change by hand says why (P16). */
const reason = z.string().trim().min(1, "Say why").max(REASON_MAX);

const breakSpan = z.object({ startsAt: instant, endsAt: instant.nullable() });

export const PeriodQuery = z.object({
  from: day.optional(),
  to: day.optional(),
});

export const TimesheetListQuery = PeriodQuery.extend({
  locationId: id.optional(),
  search: z.string().trim().max(100).optional(),
});

export const TimesheetExportQuery = TimesheetListQuery.extend({
  employeeId: id.optional(),
  format: z.enum(["csv", "pdf"]),
  locale: z.string().max(10).optional(),
});

export const TodayQuery = z.object({ locationId: id.optional() });

export const TimeEntryCreateSchema = z.object({
  employeeId: id,
  locationId: id,
  clockInAt: instant,
  clockOutAt: instant,
  breaks: z.array(breakSpan).max(10).default([]),
  reason,
});
export type TimeEntryCreateInput = z.infer<typeof TimeEntryCreateSchema>;

export const TimeEntryUpdateSchema = z.object({
  version: z.number().int().min(0),
  locationId: id.optional(),
  clockInAt: instant.optional(),
  /** Null keeps an entry still open at the till open. */
  clockOutAt: instant.nullable().optional(),
  breaks: z.array(breakSpan).max(10).optional(),
  reason,
});
export type TimeEntryUpdateInput = z.infer<typeof TimeEntryUpdateSchema>;

export const TimeEntryDeleteQuery = z.object({
  version: z.coerce.number().int().min(0),
  reason,
});

export const ConfirmEntriesSchema = z.object({ entryIds: z.array(id).min(1).max(200) });

export const ApproveTimesheetsSchema = z
  .object({
    from: day,
    to: day,
    /** None: everyone the viewer may see (at the branch, when one is given). */
    employeeIds: z.array(id).min(1).max(500).optional(),
    locationId: id.optional(),
  })
  .refine((body) => body.to >= body.from, { message: "The period ends before it starts", path: ["to"] });
