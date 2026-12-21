import * as z from "zod";
import { HR_COLOURS } from "@/lib/hr/hr-values";
import { MAX_BREAK_MINUTES, SHIFT_LABEL_MAX, SHIFT_NOTE_MAX, TEMPLATE_NAME_MAX } from "@/lib/hr/roster-rules";

/** What the roster's and the shift templates' routes accept (app/api/hr/roster, app/api/hr/shift-templates). */

const id = z.string().regex(/^[0-9a-f]{24}$/i);
const day = z.string().regex(/^\d{4}-\d{2}-\d{2}$/);
const minute = z.number().int().min(0).max(1439);
const breakMinutes = z.number().int().min(0).max(MAX_BREAK_MINUTES);
const optionalText = (max: number) => z.string().trim().max(max).nullable().optional();

export const RosterWeekQuery = z.object({ locationId: id.optional(), week: day.optional() });
export const RosterWeekBody = z.object({ locationId: id, week: day.optional() });

export const ShiftCreateSchema = z.object({
  locationId: id,
  employeeId: id,
  day,
  startMinute: minute,
  endMinute: minute,
  breakMinutes,
  /** When the break starts, a minute of the day (null: not placed). */
  breakStartMinute: minute.nullable().optional(),
  templateId: id.nullable().optional(),
  label: optionalText(SHIFT_LABEL_MAX),
  note: optionalText(SHIFT_NOTE_MAX),
});

export const ShiftUpdateSchema = z.object({
  version: z.number().int().min(0),
  employeeId: id.optional(),
  day: day.optional(),
  startMinute: minute.optional(),
  endMinute: minute.optional(),
  breakMinutes: breakMinutes.optional(),
  breakStartMinute: minute.nullable().optional(),
  templateId: id.nullable().optional(),
  label: optionalText(SHIFT_LABEL_MAX),
  note: optionalText(SHIFT_NOTE_MAX),
});

export const ShiftCancelQuery = z.object({ version: z.coerce.number().int().min(0) });

export const EmployeeShiftsQuery = z.object({ from: day.optional(), to: day.optional() });

export const RosterExportQuery = z.object({
  locationId: id,
  week: day.optional(),
  format: z.enum(["csv", "pdf"]),
  locale: z.string().max(10).optional(),
});

export const ShiftTemplateSchema = z.object({
  name: z.string().trim().min(1).max(TEMPLATE_NAME_MAX),
  startMinute: minute,
  endMinute: minute,
  breakMinutes,
  colour: z.enum(HR_COLOURS),
  isActive: z.boolean().optional(),
});

export const ShiftTemplateUpdateSchema = ShiftTemplateSchema.partial();

export const ShiftTemplateListQuery = z.object({ all: z.enum(["0", "1"]).optional() });
