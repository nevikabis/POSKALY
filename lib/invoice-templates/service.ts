import "server-only";
import { isValidId } from "@/lib/ids";

import { and, count, desc, eq, ne, sql } from "drizzle-orm";
import { ConflictError, NotFoundError, ValidationError } from "@/lib/api/errors";
import { storedId, uniqueViolation } from "@/lib/catalog/db-helpers";
import { db } from "@/lib/pg/client";
import { invoiceTemplates } from "@/lib/pg/schema";
import { assertOwnStorageUrl } from "@/lib/storage/own-storage-url";
import { templateNameKey } from "./draft-name";
import { resolveTemplateLocale } from "./locale";
import { blankDesign, buildPresetDesign, isPresetKey, TEMPLATE_PRESETS } from "./presets";
import { businessPresetOptions } from "./receipt-table-row";
import { isSameSitePath, parseTemplateDesign, type CreateTemplateInput, type UpdateTemplateInput } from "./schema";
import {
  SCHEMA_VERSION,
  TEMPLATE_LIMITS,
  type InvoiceTemplate,
  type TemplateCategory,
  type TemplateDesign,
  type TemplateLocale,
} from "./types";
import { printWords } from "./words-server";

/**
 * Invoice Template reads and writes (docs/INVOICE_TEMPLATE_BUILDER.md §4.3,
 * §4.9), ported from main-app without its owner layer (D-P07): posify is one
 * business, so every template is the business's.
 *
 * Saves are compare-and-set on `version` (a stale save is a 409 the editor
 * answers with Reload / Overwrite); one default per category is held by a
 * partial unique index; names are unique per category, whatever their case.
 * Deleting the default returns that category to the standard print (D-P02).
 */

const TEMPLATE = "Invoice template";

type StoredTemplate = {
  _id: string;
  category: TemplateCategory;
  name: string;
  isDefault?: boolean;
  presetKey?: string | null;
  locale?: string;
  canvas: TemplateDesign["canvas"];
  format: TemplateDesign["format"];
  elements?: TemplateDesign["elements"];
  version?: number;
  schemaVersion?: number;
  createdBy?: string | null;
  updatedBy?: string | null;
  createdAt?: Date;
  updatedAt?: Date;
};

/** A row of `invoice_templates` as the service reads it: its JSONB design typed. */
const stored = (row: typeof invoiceTemplates.$inferSelect): StoredTemplate => row as unknown as StoredTemplate;

const iso = (value: Date | undefined) => (value ? new Date(value).toISOString() : undefined);

export function toInvoiceTemplate(doc: StoredTemplate): InvoiceTemplate {
  return {
    id: String(doc._id),
    category: doc.category,
    name: doc.name,
    isDefault: Boolean(doc.isDefault),
    ...(doc.presetKey ? { presetKey: doc.presetKey } : {}),
    locale: resolveTemplateLocale(doc.locale),
    canvas: doc.canvas,
    format: doc.format,
    elements: doc.elements ?? [],
    version: doc.version ?? 1,
    schemaVersion: SCHEMA_VERSION,
    ...(doc.createdBy ? { createdBy: doc.createdBy } : {}),
    ...(doc.updatedBy ? { updatedBy: doc.updatedBy } : {}),
    ...(doc.createdAt ? { createdAt: iso(doc.createdAt) } : {}),
    ...(doc.updatedAt ? { updatedAt: iso(doc.updatedAt) } : {}),
  };
}

/** The name as uniqueness compares it (the row's `name_key`); it lives in the client-safe draft-name.ts. */
export { templateNameKey };

/** Which unique rule a write broke: a name its category already has, or a second default. */
function isDuplicateKey(error: unknown, field: "nameKey" | "isDefault"): boolean {
  const index = uniqueViolation(error);
  if (index === null) return false;
  return field === "nameKey"
    ? index === "invoice_templates_category_name_key"
    : index === "invoice_templates_one_default_per_category_key";
}

const duplicateName = () =>
  new ValidationError({ name: ["A template with this name already exists — choose another name"] });

async function findStored(id: string): Promise<StoredTemplate> {
  if (!isValidId(id)) throw new NotFoundError(TEMPLATE);
  const [row] = await db.select().from(invoiceTemplates).where(eq(invoiceTemplates._id, storedId(id))).limit(1);
  if (!row) throw new NotFoundError(TEMPLATE);
  return stored(row);
}

/** A design checked against the schema, with every image from the business's own storage (§4.11). */
async function checkedDesign(input: unknown): Promise<TemplateDesign> {
  const parsed = parseTemplateDesign(input);
  if (!parsed.ok) {
    throw new ValidationError({ [parsed.path ? `design.${parsed.path}` : "design"]: [parsed.error] });
  }
  for (const element of parsed.design.elements) {
    if (element.type !== "image" || element.config.source !== "media") continue;
    const src = element.config.src ?? "";
    // A same-site path is this app's own asset; anything else must be its
    // storage — including a "/…" the strict path rule refuses, such as
    // "/\evil.example/p.png", which a browser loads from another host.
    if (!src || isSameSitePath(src)) continue;
    try {
      await assertOwnStorageUrl(src);
    } catch {
      throw new ValidationError({
        [`design.elements.${element.id}`]: [`"${element.name}" must use an image from the media library`],
      });
    }
  }
  return parsed.design;
}

const noRoom = () =>
  new ValidationError(
    `You can keep up to ${TEMPLATE_LIMITS.templatesPerCategory} templates in this category — delete one to add another`,
  );

async function templatesIn(category: TemplateCategory): Promise<number> {
  const [{ total }] = await db.select({ total: count() }).from(invoiceTemplates).where(eq(invoiceTemplates.category, category));
  return total;
}

async function assertRoom(category: TemplateCategory) {
  if ((await templatesIn(category)) >= TEMPLATE_LIMITS.templatesPerCategory) throw noRoom();
}

type TemplateValues = Omit<typeof invoiceTemplates.$inferInsert, "category" | "createdAt" | "updatedAt">;

/**
 * Insert a new template within the category's limit (D-18). `assertRoom`
 * before the insert answers the usual case; two creates racing at 49 both
 * pass it, so the count is taken again after the insert and an insert that
 * went over is taken back. Both racers may then be refused — never more than
 * the limit kept.
 */
async function insertWithinLimit(category: TemplateCategory, data: TemplateValues) {
  const now = new Date();
  const [row] = await db
    .insert(invoiceTemplates)
    .values({ ...data, category, createdAt: now, updatedAt: now })
    .returning();
  if ((await templatesIn(category)) > TEMPLATE_LIMITS.templatesPerCategory) {
    await db.delete(invoiceTemplates).where(eq(invoiceTemplates._id, row._id));
    throw noRoom();
  }
  return toInvoiceTemplate(stored(row));
}

async function nameTaken(category: TemplateCategory, name: string, exceptId?: string) {
  const [row] = await db
    .select({ _id: invoiceTemplates._id })
    .from(invoiceTemplates)
    .where(
      and(
        eq(invoiceTemplates.category, category),
        eq(invoiceTemplates.nameKey, templateNameKey(name)),
        exceptId ? ne(invoiceTemplates._id, storedId(exceptId)) : undefined,
      ),
    )
    .limit(1);
  return Boolean(row);
}

// ---------------------------------------------------------------------------
// Reads
// ---------------------------------------------------------------------------

/** The templates, the default first, then the latest edit. */
export async function listTemplates(options: { category?: TemplateCategory } = {}): Promise<InvoiceTemplate[]> {
  const rows = await db
    .select()
    .from(invoiceTemplates)
    .where(options.category ? eq(invoiceTemplates.category, options.category) : undefined)
    .orderBy(desc(invoiceTemplates.isDefault), desc(invoiceTemplates.updatedAt), desc(invoiceTemplates._id))
    .limit(TEMPLATE_LIMITS.templatesPerCategory * 2);
  return rows.map((row) => toInvoiceTemplate(stored(row)));
}

export async function getTemplate(id: string): Promise<InvoiceTemplate> {
  return toInvoiceTemplate(await findStored(id));
}

/**
 * The template a print uses (§4.8): the category's default, or none. None
 * means the caller prints today's output unchanged (D-P02). Read-only; never
 * throws for "none".
 */
export async function resolveDefault(category: TemplateCategory): Promise<InvoiceTemplate | null> {
  const [row] = await db
    .select()
    .from(invoiceTemplates)
    .where(and(eq(invoiceTemplates.category, category), eq(invoiceTemplates.isDefault, true)))
    .limit(1);
  return row ? toInvoiceTemplate(stored(row)) : null;
}

/** Which categories print with a template: what a page asks before offering Print invoice. */
export async function defaultCategories(): Promise<Record<TemplateCategory, boolean>> {
  const rows = await db.select({ category: invoiceTemplates.category }).from(invoiceTemplates).where(eq(invoiceTemplates.isDefault, true));
  const found = new Set(rows.map((row) => row.category));
  return { receipt: found.has("receipt"), invoice: found.has("invoice"), quotation: found.has("quotation") };
}

// ---------------------------------------------------------------------------
// Writes
// ---------------------------------------------------------------------------

/**
 * A new template: a whole design ("Save as…" or the first save of an unsaved
 * draft), a preset in a language, or a blank canvas on the category's default
 * size. `fallbackLocale` (the admin's language) is used when the input names
 * none.
 */
export async function createTemplate(
  input: CreateTemplateInput,
  actorId: string,
  fallbackLocale?: TemplateLocale,
): Promise<InvoiceTemplate> {
  const { category } = input;
  const name = input.name.trim();
  if (input.presetKey && (!isPresetKey(input.presetKey) || TEMPLATE_PRESETS[input.presetKey].category !== category)) {
    throw new ValidationError({ presetKey: ["That preset is not for this category"] });
  }
  const locale = resolveTemplateLocale(input.locale ?? fallbackLocale);
  // A draft opened from a preset is first saved as a whole design and keeps
  // its preset, so "Restore preset" works on it later.
  const presetKey = input.presetKey;
  let design: TemplateDesign;
  if (input.design) {
    design = await checkedDesign(input.design);
  } else if (input.presetKey && isPresetKey(input.presetKey)) {
    design = buildPresetDesign(input.presetKey, printWords(locale), await businessPresetOptions());
  } else {
    design = blankDesign(category, locale);
  }

  await assertRoom(category);
  if (await nameTaken(category, name)) throw duplicateName();

  try {
    return await insertWithinLimit(category, {
      name,
      nameKey: templateNameKey(name),
      isDefault: false,
      ...(presetKey ? { presetKey } : {}),
      ...design,
      version: 1,
      schemaVersion: SCHEMA_VERSION,
      createdBy: actorId,
      updatedBy: actorId,
    });
  } catch (error) {
    if (isDuplicateKey(error, "nameKey")) throw duplicateName();
    throw error;
  }
}

/**
 * Save a rename, a design, or both — only onto the version the caller edited.
 * A stale version is a 409 that names the current one, so the editor can
 * offer Reload or Overwrite (re-sending with that version).
 */
export async function updateTemplate(
  id: string,
  input: UpdateTemplateInput,
  actorId: string,
): Promise<{ before: InvoiceTemplate; after: InvoiceTemplate }> {
  const current = await findStored(id);
  const before = toInvoiceTemplate(current);
  const set: Partial<typeof invoiceTemplates.$inferInsert> = { updatedBy: actorId };
  if (input.name !== undefined) {
    const name = input.name.trim();
    if (await nameTaken(current.category, name, id)) throw duplicateName();
    set.name = name;
    set.nameKey = templateNameKey(name);
  }
  if (input.design !== undefined) {
    const design = await checkedDesign(input.design);
    set.locale = design.locale;
    set.canvas = design.canvas;
    set.format = design.format;
    set.elements = design.elements;
  }

  let row: typeof invoiceTemplates.$inferSelect | undefined;
  try {
    [row] = await db
      .update(invoiceTemplates)
      .set({ ...set, version: sql`${invoiceTemplates.version} + 1`, updatedAt: new Date() })
      .where(and(eq(invoiceTemplates._id, current._id), eq(invoiceTemplates.version, input.version)))
      .returning();
  } catch (error) {
    if (isDuplicateKey(error, "nameKey")) throw duplicateName();
    throw error;
  }
  if (!row) await throwStaleOrGone(id);
  return { before, after: toInvoiceTemplate(stored(row!)) };
}

async function throwStaleOrGone(id: string): Promise<never> {
  const [current] = await db
    .select({ version: invoiceTemplates.version, updatedBy: invoiceTemplates.updatedBy, updatedAt: invoiceTemplates.updatedAt })
    .from(invoiceTemplates)
    .where(eq(invoiceTemplates._id, storedId(id)))
    .limit(1);
  if (!current) throw new NotFoundError(TEMPLATE);
  throw new ConflictError("This template was changed since you opened it", {
    reason: "stale_version",
    currentVersion: current.version ?? 1,
    ...(current.updatedAt ? { updatedAt: iso(current.updatedAt) } : {}),
  });
}

/** Delete a template. Deleting the default returns its category to the standard print. */
export async function deleteTemplate(id: string): Promise<InvoiceTemplate> {
  const doc = await findStored(id);
  await db.delete(invoiceTemplates).where(eq(invoiceTemplates._id, doc._id));
  return toInvoiceTemplate(doc);
}

/** "Name (copy)", then "Name (copy 2)" …, kept within the name limit. */
async function copyName(category: TemplateCategory, name: string): Promise<string> {
  for (let attempt = 1; attempt <= TEMPLATE_LIMITS.templatesPerCategory + 1; attempt++) {
    const suffix = attempt === 1 ? " (copy)" : ` (copy ${attempt})`;
    const candidate = `${name.slice(0, TEMPLATE_LIMITS.nameLength - suffix.length).trimEnd()}${suffix}`;
    if (!(await nameTaken(category, candidate))) return candidate;
  }
  throw duplicateName();
}

/** A copy of a template, never the default. */
export async function duplicateTemplate(id: string, actorId: string): Promise<InvoiceTemplate> {
  const source = await findStored(id);
  await assertRoom(source.category);
  const name = await copyName(source.category, source.name);
  try {
    return await insertWithinLimit(source.category, {
      name,
      nameKey: templateNameKey(name),
      isDefault: false,
      ...(source.presetKey ? { presetKey: source.presetKey } : {}),
      locale: resolveTemplateLocale(source.locale),
      canvas: source.canvas,
      format: source.format,
      elements: source.elements ?? [],
      version: 1,
      schemaVersion: SCHEMA_VERSION,
      createdBy: actorId,
      updatedBy: actorId,
    });
  } catch (error) {
    if (isDuplicateKey(error, "nameKey")) throw duplicateName();
    throw error;
  }
}

/**
 * Make a template its category's default. The previous default is cleared
 * first; the partial unique index guarantees there is never more than one,
 * and a concurrent "set default" that loses the race is retried once.
 * Not a design change, so `version` is left alone.
 *
 * If the target can't be made the default after all (deleted in between, or
 * the write fails), the default this call cleared is put back, so a failed
 * request never leaves the category on the standard print. Two writes, each
 * its own, as before.
 */
export async function setDefaultTemplate(
  id: string,
  actorId: string,
): Promise<{ template: InvoiceTemplate; replaced: InvoiceTemplate | null }> {
  const target = await findStored(id);
  const [previousRow] = await db
    .select()
    .from(invoiceTemplates)
    .where(and(eq(invoiceTemplates.category, target.category), eq(invoiceTemplates.isDefault, true)))
    .limit(1);
  const previous = previousRow ? stored(previousRow) : null;
  if (previous && previous._id === target._id) {
    return { template: toInvoiceTemplate(previous), replaced: null };
  }
  for (let attempt = 0; ; attempt++) {
    // At most one default exists (the index), so this clears it and says which — as it was before.
    const cleared = await clearDefault(target.category, target._id, actorId);
    try {
      const [row] = await db
        .update(invoiceTemplates)
        .set({ isDefault: true, updatedBy: actorId, updatedAt: new Date() })
        .where(eq(invoiceTemplates._id, target._id))
        .returning();
      if (!row) throw new NotFoundError(TEMPLATE);
      return { template: toInvoiceTemplate(stored(row)), replaced: previous ? toInvoiceTemplate(previous) : null };
    } catch (error) {
      if (attempt === 0 && isDuplicateKey(error, "isDefault")) continue;
      if (cleared) await restoreDefault(cleared);
      if (isDuplicateKey(error, "isDefault")) {
        throw new ConflictError("Another default was set at the same moment — try again", { reason: "default_race" });
      }
      throw error;
    }
  }
}

/** Clears the category's default other than `exceptId`; answers which one it was and who had last set it, or null. */
async function clearDefault(
  category: TemplateCategory,
  exceptId: string,
  actorId: string,
): Promise<{ _id: string; updatedBy: string | null } | null> {
  const result = await db.execute<{ id: string; updated_by: string | null }>(sql`
    with previous as (
      select ${invoiceTemplates._id} as id, ${invoiceTemplates.updatedBy} as updated_by from ${invoiceTemplates}
      where ${invoiceTemplates.category} = ${category} and ${invoiceTemplates.isDefault} and ${invoiceTemplates._id} <> ${exceptId}
      for update
    )
    update ${invoiceTemplates} set is_default = false, updated_by = ${actorId}, updated_at = ${new Date().toISOString()}::timestamptz
    from previous where ${invoiceTemplates._id} = previous.id
    returning previous.id, previous.updated_by`);
  const row = result.rows[0];
  return row ? { _id: row.id, updatedBy: row.updated_by } : null;
}

/**
 * Put back a default `setDefaultTemplate` cleared. Best effort: if another
 * default took its place meanwhile (the index refuses a second), the category
 * has one, which is all this is for; and the caller's own error is the one
 * worth reporting.
 */
async function restoreDefault(cleared: { _id: string; updatedBy: string | null }) {
  try {
    await db
      .update(invoiceTemplates)
      .set({ isDefault: true, ...(cleared.updatedBy ? { updatedBy: cleared.updatedBy } : {}), updatedAt: new Date() })
      .where(and(eq(invoiceTemplates._id, cleared._id), eq(invoiceTemplates.isDefault, false)));
  } catch {
    // See above.
  }
}

/** Stop using a template as the default: its category prints the standard output again. */
export async function removeDefaultTemplate(id: string, actorId: string): Promise<InvoiceTemplate> {
  const target = await findStored(id);
  const [row] = await db
    .update(invoiceTemplates)
    .set({ isDefault: false, updatedBy: actorId, updatedAt: new Date() })
    .where(eq(invoiceTemplates._id, target._id))
    .returning();
  if (!row) throw new NotFoundError(TEMPLATE);
  return toInvoiceTemplate(stored(row));
}

/**
 * Put a template back to the preset it was made from, in its own language.
 * The name and the default flag stay; the design is replaced and the version
 * moves on. With `version`, only onto that version (as a save).
 */
export async function restoreTemplatePreset(
  id: string,
  actorId: string,
  options: { version?: number } = {},
): Promise<{ before: InvoiceTemplate; after: InvoiceTemplate }> {
  const current = await findStored(id);
  if (!current.presetKey || !isPresetKey(current.presetKey)) {
    throw new ValidationError("This template was not made from a preset");
  }
  const design = buildPresetDesign(current.presetKey, printWords(current.locale), await businessPresetOptions());
  const [row] = await db
    .update(invoiceTemplates)
    .set({
      canvas: design.canvas,
      format: design.format,
      elements: design.elements,
      updatedBy: actorId,
      version: sql`${invoiceTemplates.version} + 1`,
      updatedAt: new Date(),
    })
    .where(
      and(
        eq(invoiceTemplates._id, current._id),
        options.version !== undefined ? eq(invoiceTemplates.version, options.version) : undefined,
      ),
    )
    .returning();
  if (!row) await throwStaleOrGone(id);
  return { before: toInvoiceTemplate(current), after: toInvoiceTemplate(stored(row!)) };
}
