import * as z from "zod";
import { AVAILABILITY_KINDS } from "@/lib/hr/hr-values";
import { AVAILABILITY_NOTE_MAX } from "@/lib/hr/availability-rules";
import { OPEN_SHIFT_LABEL_MAX, OPEN_SHIFT_NEEDED_MAX, OPEN_SHIFT_NOTE_MAX } from "@/lib/hr/open-shifts-rules";
import { MAX_BREAK_MINUTES } from "@/lib/hr/roster-rules";

/**
 * What the routes of the roster's extras accept (docs/HRM2_PLAN.md §4.16,
 * §4.17): open shifts and their claims, availability, the people needed.
 */

const id = z.string().regex(/^[0-9a-f]{24}$/i);
const day = z.string().regex(/^\d{4}-\d{2}-\d{2}$/);
const minute = z.number().int().min(0).max(1439);
const optionalText = (max: number) => z.string().trim().max(max).nullable().optional();

export const RosterExtraWeekQuery = z.object({ locationId: id, week: day.optional() });

export const OpenShiftCreateSchema = z.object({
  locationId: id,
  day,
  startMinute: minute,
  endMinute: minute,
  breakMinutes: z.number().int().min(0).max(MAX_BREAK_MINUTES),
  templateId: id.nullable().optional(),
  label: optionalText(OPEN_SHIFT_LABEL_MAX),
  note: optionalText(OPEN_SHIFT_NOTE_MAX),
  needed: z.number().int().min(1).max(OPEN_SHIFT_NEEDED_MAX),
  /** Post it at once rather than keep it as a draft. */
  post: z.boolean().optional(),
});
export type OpenShiftInput = z.infer<typeof OpenShiftCreateSchema>;

export const OpenShiftVersionSchema = z.object({ version: z.number().int().min(0) });

export const AvailabilityWindowSchema = z.object({
  weekday: z.number().int().min(0).max(6).nullable().optional(),
  day: day.nullable().optional(),
  fromMinute: minute.nullable().optional(),
  toMinute: minute.nullable().optional(),
  kind: z.enum(AVAILABILITY_KINDS),
  fromDay: day.nullable().optional(),
  toDay: day.nullable().optional(),
  note: optionalText(AVAILABILITY_NOTE_MAX),
});
export type AvailabilityInput = z.infer<typeof AvailabilityWindowSchema>;

export const AvailabilityForSchema = AvailabilityWindowSchema.extend({ employeeId: id });

export const AvailabilityDecisionSchema = z.object({ decision: z.enum(["approved", "rejected"]) });
