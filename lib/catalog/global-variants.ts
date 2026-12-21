import "server-only";

import { randomUUID } from "crypto";
import { asc, desc, eq } from "drizzle-orm";
import { NotFoundError, ValidationError } from "@/lib/api/errors";
import { serializeRows } from "@/lib/api/list-query";
import { auditCreate, auditDelete, auditUpdate, type AuditContext } from "@/lib/audit";
import { pinnedRow, storedId } from "@/lib/catalog/db-helpers";
import { assertEditVersion, changedSinceReadError } from "@/lib/catalog/edit-version";
import { db } from "@/lib/pg/client";
import { globalVariants, type OptionValueJson } from "@/lib/pg/schema";

/**
 * Option templates (Products → Options): the writer of `global_variants`.
 * From main-app's lib/catalog/global-variants.ts. A template is copied into a
 * product when attached, so editing or deleting one never changes a product
 * that already uses it.
 */

/** What a template's values are: words, or colours (a swatch per value). */
export const GLOBAL_VARIANT_TYPES = ["text", "color"] as const;
export type GlobalVariantType = (typeof GLOBAL_VARIANT_TYPES)[number];

/** One value of a template ("Small", "Red"). */
export type GlobalVariantValue = OptionValueJson;

export interface GlobalVariantRow {
  _id: string;
  name: string;
  type: GlobalVariantType;
  values: GlobalVariantValue[];
  position: number;
  isActive: boolean;
  /** The version an edit is pinned to (lib/catalog/edit-version.ts). */
  updatedAt?: string;
}

const OBJECT_ID = /^[a-f0-9]{24}$/i;
const MAX_VALUES = 100;
const TEMPLATE = "Option template";

/**
 * Coerce a raw request payload into the fields a template row accepts. Drops
 * blank values, re-stamps positions, and ensures every value has a stable
 * string id so the client can key/reorder them.
 */
export function normalizeGlobalVariantInput(body: Record<string, unknown>) {
  const rawValues = Array.isArray(body.values) ? body.values.slice(0, MAX_VALUES) : [];
  const values: GlobalVariantValue[] = [];
  const seen = new Set<string>();
  for (const raw of rawValues) {
    const value = (raw ?? {}) as Record<string, unknown>;
    const label = typeof value.value === "string" ? value.value.trim().slice(0, 100) : "";
    if (!label || seen.has(label.toLowerCase())) continue;
    seen.add(label.toLowerCase());
    const entry: GlobalVariantValue = {
      _id: typeof value._id === "string" && value._id ? value._id.slice(0, 64) : randomUUID(),
      value: label,
      position: values.length,
    };
    if (typeof value.colorCode === "string" && /^#[0-9a-f]{6}$/i.test(value.colorCode.trim())) {
      entry.colorCode = value.colorCode.trim();
    }
    values.push(entry);
  }
  return {
    name: typeof body.name === "string" ? body.name.trim().slice(0, 100) : "",
    type: (GLOBAL_VARIANT_TYPES as readonly unknown[]).includes(body.type) ? (body.type as GlobalVariantType) : "text",
    values,
    ...(typeof body.isActive === "boolean" ? { isActive: body.isActive } : {}),
  };
}

export async function listGlobalVariants(options: { activeOnly?: boolean } = {}): Promise<GlobalVariantRow[]> {
  const rows = await db
    .select()
    .from(globalVariants)
    .where(options.activeOnly ? eq(globalVariants.isActive, true) : undefined)
    .orderBy(asc(globalVariants.position), asc(globalVariants.createdAt), asc(globalVariants._id));
  return serializeRows<GlobalVariantRow[]>(rows);
}

export async function createGlobalVariant(body: Record<string, unknown>, audit: AuditContext): Promise<GlobalVariantRow> {
  const input = normalizeGlobalVariantInput(body);
  if (!input.name) throw new ValidationError({ name: ["Option name is required"] });
  // New templates go to the end of the list.
  const [last] = await db
    .select({ position: globalVariants.position })
    .from(globalVariants)
    .orderBy(desc(globalVariants.position))
    .limit(1);
  const now = new Date();
  const [created] = await db
    .insert(globalVariants)
    .values({ ...input, position: (last?.position ?? -1) + 1, createdAt: now, updatedAt: now })
    .returning();
  await auditCreate(audit, "product", created._id, { template: input.name, values: input.values.length }, input.name);
  return serializeRows<GlobalVariantRow>(created);
}

/**
 * Applies the fields sent. `expectedVersion` (the `updatedAt`, in ms, the
 * editor read) pins the change: saved by someone else since, it is 412 — an
 * edit sends the whole values list, so a stale one would drop values added
 * meanwhile. A reorder or an on/off switch sends none.
 */
export async function updateGlobalVariant(
  id: string,
  body: Record<string, unknown>,
  audit: AuditContext,
  options: { expectedVersion?: number } = {},
): Promise<GlobalVariantRow> {
  if (!OBJECT_ID.test(id)) throw new NotFoundError(TEMPLATE);
  const templateId = storedId(id);
  const [existing] = await db.select().from(globalVariants).where(eq(globalVariants._id, templateId)).limit(1);
  if (!existing) throw new NotFoundError(TEMPLATE);
  assertEditVersion("option template", existing.updatedAt, options.expectedVersion);
  const input = normalizeGlobalVariantInput({ ...existing, ...body });
  if (!input.name) throw new ValidationError({ name: ["Option name is required"] });
  const set: Partial<typeof globalVariants.$inferInsert> = { name: input.name, type: input.type, values: input.values };
  if (typeof body.isActive === "boolean") set.isActive = body.isActive;
  if (typeof body.position === "number" && Number.isFinite(body.position)) set.position = body.position;
  const [after] = await db
    .update(globalVariants)
    .set({ ...set, updatedAt: new Date() })
    .where(pinnedRow(globalVariants._id, globalVariants.updatedAt, templateId, options.expectedVersion))
    .returning();
  if (!after) throw options.expectedVersion === undefined ? new NotFoundError(TEMPLATE) : changedSinceReadError("option template");
  await auditUpdate(audit, "product", templateId, serializeRows(existing), serializeRows(after), after.name);
  return serializeRows<GlobalVariantRow>(after);
}

export async function deleteGlobalVariant(id: string, audit: AuditContext): Promise<void> {
  if (!OBJECT_ID.test(id)) throw new NotFoundError(TEMPLATE);
  const templateId = storedId(id);
  const [existing] = await db.delete(globalVariants).where(eq(globalVariants._id, templateId)).returning();
  if (!existing) throw new NotFoundError(TEMPLATE);
  await auditDelete(audit, "product", templateId, { template: existing.name }, existing.name);
}
