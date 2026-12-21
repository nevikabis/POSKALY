import { asc, eq, sql } from "drizzle-orm";
import { db } from "@/lib/pg/client";
import { specFields, SPEC_FIELD_STATUSES, type SpecFieldStatus } from "@/lib/pg/schema";
import { isUniqueViolation, NotFoundError, ValidationError } from "../api/errors";
import { isValidId, newId } from "../ids";
import { normalizeInventorySettings } from "../settings/sections/inventory";
import { getSettingsLean } from "../settings/settings-store";
import { SPEC_LIMITS, SPEC_TEMPLATES, specFieldProblems, type SpecFieldKind } from "./spec-rules";

/**
 * BT T2 Electronics (D-770): the shop's specification fields, a shared feature (Settings → Inventory "Specifications"; both
 * electronics types start with it on). Made one by one or from a template (the electronics one: RAM, storage, display,
 * refresh rate, battery, cameras, processor, OS, network, dual SIM), in order; a field's key is fixed once made, its name,
 * unit, choices, order and status may change. An archived field keeps the values products hold, unshown.
 *
 * Reads always answer; a write while the switch is off is refused ("switched off in Settings → Inventory").
 */

export const SPECIFICATIONS_OFF_MESSAGE = "Specifications are switched off in Settings → Inventory";

export interface SpecFieldView {
  id: string;
  key: string;
  label: string;
  kind: SpecFieldKind;
  unit: string | null;
  choices: string[];
  template: string | null;
  sortOrder: number;
  status: SpecFieldStatus;
  /** BT A shared (D-774): the finder and the searches use it; the comparison sets it side by side. */
  filterable: boolean;
  comparable: boolean;
}

export interface SpecFieldInput {
  key?: string | null;
  label: string;
  kind: SpecFieldKind;
  unit?: string | null;
  choices?: string[];
  sortOrder?: number;
  status?: SpecFieldStatus;
  filterable?: boolean;
  comparable?: boolean;
}

export async function specificationsOn(): Promise<boolean> {
  const settings = await getSettingsLean();
  return normalizeInventorySettings((settings as { inventory?: unknown }).inventory).specifications;
}

export async function assertSpecificationsOn(): Promise<void> {
  if (!(await specificationsOn())) throw new ValidationError(SPECIFICATIONS_OFF_MESSAGE);
}

type Row = typeof specFields.$inferSelect;

const viewOf = (row: Row): SpecFieldView => ({
  id: row._id,
  key: row.key,
  label: row.label,
  kind: row.kind,
  unit: row.unit ?? null,
  choices: Array.isArray(row.choices) ? row.choices : [],
  template: row.template ?? null,
  sortOrder: row.sortOrder,
  status: row.status,
  filterable: row.filterable,
  comparable: row.comparable,
});

/** The fields in order (active ones by default; `all` with the archived after them). */
export async function listSpecFields(query: { status?: SpecFieldStatus | "all" | null } = {}): Promise<{ fields: SpecFieldView[] }> {
  const status = query.status ?? "active";
  const rows = await db
    .select()
    .from(specFields)
    .where(status === "all" ? undefined : eq(specFields.status, status))
    .orderBy(asc(specFields.status), asc(specFields.sortOrder), asc(specFields.label))
    .limit(SPEC_LIMITS.fields * 2);
  return { fields: rows.map(viewOf) };
}

export async function activeSpecFields(): Promise<SpecFieldView[]> {
  return (await listSpecFields()).fields;
}

async function readField(id: string): Promise<SpecFieldView> {
  if (!isValidId(id)) throw new NotFoundError("Specification field not found");
  const [row] = await db.select().from(specFields).where(eq(specFields._id, id.toLowerCase())).limit(1);
  if (!row) throw new NotFoundError("Specification field not found");
  return viewOf(row);
}

const orderOf = (value: unknown, errors: Record<string, string[]>): number | null => {
  if (value === undefined || value === null) return null;
  if (typeof value === "number" && Number.isInteger(value) && value >= 0 && value <= 10_000) return value;
  (errors.sortOrder ??= []).push("A whole number, 0 to 10000");
  return null;
};

const duplicateKey = () => new ValidationError({ key: ["A field has this key already"] });

export async function createSpecField(input: SpecFieldInput): Promise<SpecFieldView> {
  await assertSpecificationsOn();
  const { values, errors } = specFieldProblems(input);
  const sortOrder = orderOf(input.sortOrder, errors);
  const status = input.status ?? "active";
  if (!SPEC_FIELD_STATUSES.includes(status)) (errors.status ??= []).push("active or archived");
  if (Object.keys(errors).length) throw new ValidationError(errors);
  const [{ count }] = (await db.select({ count: sql<number>`count(*)::int` }).from(specFields)) as [{ count: number }];
  if (count >= SPEC_LIMITS.fields) throw new ValidationError({ key: [`At most ${SPEC_LIMITS.fields} fields`] });
  const now = new Date();
  const id = newId();
  try {
    await db.insert(specFields).values({ _id: id, ...values, sortOrder: sortOrder ?? (count + 1) * 10, status, filterable: input.filterable !== false, comparable: input.comparable !== false, createdAt: now, updatedAt: now });
  } catch (error) {
    if (isUniqueViolation(error)) throw duplicateKey();
    throw error;
  }
  return readField(id);
}

/** Changes a field: its name, unit, choices, order, status; its key and kind stay (a new kind is a new field). */
export async function updateSpecField(id: string, input: Partial<SpecFieldInput>): Promise<SpecFieldView> {
  await assertSpecificationsOn();
  const current = await readField(id);
  if (input.key !== undefined && input.key !== null && input.key !== current.key) throw new ValidationError({ key: ["A field's key never changes"] });
  if (input.kind !== undefined && input.kind !== current.kind) throw new ValidationError({ kind: ["A field's kind never changes; make a new field"] });
  const { values, errors } = specFieldProblems({
    key: current.key,
    kind: current.kind,
    label: input.label ?? current.label,
    unit: input.unit === undefined ? current.unit : input.unit,
    choices: input.choices ?? current.choices,
  });
  const sortOrder = orderOf(input.sortOrder, errors);
  const status = input.status ?? current.status;
  if (!SPEC_FIELD_STATUSES.includes(status)) (errors.status ??= []).push("active or archived");
  if (Object.keys(errors).length) throw new ValidationError(errors);
  await db
    .update(specFields)
    .set({ label: values.label, unit: values.unit, choices: values.choices, sortOrder: sortOrder ?? current.sortOrder, status, filterable: typeof input.filterable === "boolean" ? input.filterable : current.filterable, comparable: typeof input.comparable === "boolean" ? input.comparable : current.comparable, updatedAt: new Date() })
    .where(eq(specFields._id, current.id));
  return readField(current.id);
}

/**
 * Adds a template's fields the shop does not hold yet (by key), after its own, in the template's order; a field of the same
 * key is left as the shop has it (archived stays archived). Again: nothing new.
 */
export async function addSpecTemplate(name: string): Promise<{ added: number; fields: SpecFieldView[] }> {
  await assertSpecificationsOn();
  const template = Object.hasOwn(SPEC_TEMPLATES, name) ? SPEC_TEMPLATES[name] : undefined;
  if (!template) throw new ValidationError({ template: [`One of ${Object.keys(SPEC_TEMPLATES).join(", ")}`] });
  const existing = await db.select({ key: specFields.key, sortOrder: specFields.sortOrder }).from(specFields);
  const held = new Set(existing.map((row) => row.key));
  const last = existing.reduce((most, row) => Math.max(most, row.sortOrder), 0);
  const missing = template.filter((each) => !held.has(each.key));
  if (existing.length + missing.length > SPEC_LIMITS.fields) throw new ValidationError({ template: [`At most ${SPEC_LIMITS.fields} fields`] });
  let added = 0;
  if (missing.length) {
    const now = new Date();
    const inserted = await db
      .insert(specFields)
      .values(missing.map((each, index) => ({ _id: newId(), ...each, template: name, sortOrder: last + (index + 1) * 10, status: "active" as const, createdAt: now, updatedAt: now })))
      .onConflictDoNothing({ target: [specFields.key] })
      .returning({ id: specFields._id });
    added = inserted.length;
  }
  return { added, fields: await activeSpecFields() };
}
