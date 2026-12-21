import "server-only";

import { asc, eq, sql } from "drizzle-orm";
import { NotFoundError, ValidationError } from "@/lib/api/errors";
import { MAX_BREAK_MINUTES, MINUTES_PER_DAY, TEMPLATE_NAME_MAX, shiftTimesProblem } from "@/lib/hr/roster-rules";
import { HR_COLOURS, type HrColour } from "@/lib/hr/hr-values";
import { isValidId } from "@/lib/ids";
import { getDb } from "@/lib/pg/client";
import { hrShiftTemplates } from "@/lib/pg/schema";

/**
 * Shift templates (docs/HRM_PLAN.md P17, §4.5): "Morning 08:00–16:00, 30
 * minutes' break, blue". The shift dialog fills its times from one; a shift
 * keeps its own times, so changing or removing a template never moves a shift
 * already on the roster (`hr_shifts.template_id` is SET NULL on delete).
 *
 * A template is the business's, the same at every branch: read with
 * `hr.view`, written with `hr.manage_roster`.
 */

export interface ShiftTemplateRow {
  _id: string;
  name: string;
  startMinute: number;
  endMinute: number;
  breakMinutes: number;
  colour: HrColour;
  position: number;
  isActive: boolean;
}

export interface ShiftTemplateInput {
  name: string;
  startMinute: number;
  endMinute: number;
  breakMinutes: number;
  colour: HrColour;
  isActive?: boolean;
}

const COLUMNS = {
  _id: hrShiftTemplates._id,
  name: hrShiftTemplates.name,
  startMinute: hrShiftTemplates.startMinute,
  endMinute: hrShiftTemplates.endMinute,
  breakMinutes: hrShiftTemplates.breakMinutes,
  colour: hrShiftTemplates.colour,
  position: hrShiftTemplates.position,
  isActive: hrShiftTemplates.isActive,
};

/** Every template in its saved order; the archived ones only when asked. */
export async function listShiftTemplates(options: { includeInactive?: boolean } = {}): Promise<ShiftTemplateRow[]> {
  return getDb()
    .select(COLUMNS)
    .from(hrShiftTemplates)
    .where(options.includeInactive ? undefined : eq(hrShiftTemplates.isActive, true))
    .orderBy(asc(hrShiftTemplates.position), asc(hrShiftTemplates.name), asc(hrShiftTemplates._id));
}

export async function getShiftTemplate(id: string): Promise<ShiftTemplateRow | null> {
  if (!isValidId(id)) return null;
  const [row] = await getDb().select(COLUMNS).from(hrShiftTemplates).where(eq(hrShiftTemplates._id, id)).limit(1);
  return row ?? null;
}

/** Throws a field error for a template that cannot be kept. */
export function assertTemplateInput(input: Partial<ShiftTemplateInput>, current?: ShiftTemplateRow): ShiftTemplateInput {
  const merged = { ...current, ...input } as ShiftTemplateInput;
  const errors: Record<string, string[]> = {};
  const name = typeof merged.name === "string" ? merged.name.trim() : "";
  if (!name || name.length > TEMPLATE_NAME_MAX) errors.name = [`A template needs a name of up to ${TEMPLATE_NAME_MAX} characters`];
  for (const key of ["startMinute", "endMinute"] as const) {
    const value = merged[key];
    if (!Number.isInteger(value) || value < 0 || value >= MINUTES_PER_DAY) errors[key] = ["Pick a time of day"];
  }
  if (!Number.isInteger(merged.breakMinutes) || merged.breakMinutes < 0 || merged.breakMinutes > MAX_BREAK_MINUTES) {
    errors.breakMinutes = [`A break is 0 to ${MAX_BREAK_MINUTES} minutes`];
  }
  if (!HR_COLOURS.includes(merged.colour)) errors.colour = ["Pick one of the colours"];
  if (Object.keys(errors).length === 0) {
    const problem = shiftTimesProblem(merged);
    if (problem === "same_time") errors.endMinute = ["The end must differ from the start"];
    if (problem === "break_too_long") errors.breakMinutes = ["The break is as long as the shift"];
  }
  if (Object.keys(errors).length > 0) throw new ValidationError(errors);
  return { ...merged, name };
}

export async function createShiftTemplate(input: ShiftTemplateInput): Promise<ShiftTemplateRow> {
  const valid = assertTemplateInput(input);
  const [last] = await getDb()
    .select({ position: sql<number>`coalesce(max(${hrShiftTemplates.position}), -1)` })
    .from(hrShiftTemplates);
  const [row] = await getDb()
    .insert(hrShiftTemplates)
    .values({
      name: valid.name,
      startMinute: valid.startMinute,
      endMinute: valid.endMinute,
      breakMinutes: valid.breakMinutes,
      colour: valid.colour,
      position: Number(last?.position ?? -1) + 1,
      isActive: valid.isActive ?? true,
    })
    .returning(COLUMNS);
  return row!;
}

/** Changes a template; the shifts made from it keep their own times. Returns the template before and after. */
export async function updateShiftTemplate(id: string, input: Partial<ShiftTemplateInput>): Promise<{ before: ShiftTemplateRow; after: ShiftTemplateRow }> {
  const before = await getShiftTemplate(id);
  if (!before) throw new NotFoundError("Shift template");
  const valid = assertTemplateInput(input, before);
  const [after] = await getDb()
    .update(hrShiftTemplates)
    .set({
      name: valid.name,
      startMinute: valid.startMinute,
      endMinute: valid.endMinute,
      breakMinutes: valid.breakMinutes,
      colour: valid.colour,
      isActive: valid.isActive ?? before.isActive,
      updatedAt: new Date(),
    })
    .where(eq(hrShiftTemplates._id, id))
    .returning(COLUMNS);
  return { before, after: after! };
}

/** Removes a template; the shifts made from it stay as they are, only no longer linked to it. */
export async function deleteShiftTemplate(id: string): Promise<ShiftTemplateRow> {
  const template = await getShiftTemplate(id);
  if (!template) throw new NotFoundError("Shift template");
  await getDb().delete(hrShiftTemplates).where(eq(hrShiftTemplates._id, id));
  return template;
}
