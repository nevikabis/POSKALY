import "server-only";

import { and, asc, eq, ne, or } from "drizzle-orm";
import { ConflictError, NotFoundError, ValidationError } from "@/lib/api/errors";
import { serializeRows } from "@/lib/api/list-query";
import { auditCreate, auditDelete, auditUpdate, type AuditContext } from "@/lib/audit";
import {
  MAX_CATEGORY_DEPTH,
  categoryPaths,
  getResultingCategoryDepth,
  isInsideBranch,
} from "@/lib/catalog/category-tree";
import {
  duplicateKeyError,
  foreignKeyViolation,
  pinnedRow,
  startsWithText,
  storedId,
  uniqueViolation,
  withoutNulls,
} from "@/lib/catalog/db-helpers";
import { assertEditVersion, changedSinceReadError } from "@/lib/catalog/edit-version";
import { isCategoryIcon } from "@/lib/catalog/category-icons";
import { slugBase, uniqueSlug } from "@/lib/catalog/slug";
import { isEarnPercent } from "@/lib/loyalty/earn-rates";
import { db } from "@/lib/pg/client";
import { categories, products, taxGroups, type OptionJson } from "@/lib/pg/schema";
import { withTransaction } from "@/lib/pg/transaction";
import { sanitizeOptions } from "@/lib/products/sanitize";

/**
 * The category service: the only writer of `categories`. Routes and the
 * import call it; it owns the tree's rules (three levels, never under its
 * own branch), the slug, the tax group reference and the delete guard. One
 * business, so no scope: every user with `products.*` sees every category.
 */

export interface CategoryInput {
  name?: string;
  slug?: string | null;
  description?: string | null;
  image?: string | null;
  /** A built-in icon's key (lib/catalog/category-icons.ts); empty or null removes it. */
  icon?: string | null;
  parentId?: string | null;
  taxGroupId?: string | null;
  /** The routes leave it out for a user who may not set the loyalty rates (`settings.loyalty`). */
  loyaltyEarnPercent?: number | null;
  order?: number;
  isActive?: boolean;
  options?: unknown[];
}

export interface CategoryRow {
  _id: string;
  name: string;
  slug: string;
  description?: string;
  image?: string;
  /** A built-in icon's key, worn instead of the image. */
  icon?: string;
  parentId: string | null;
  taxGroupId: string | null;
  /** The loyalty % it sets for its products; null takes the parent's, then all products'. */
  loyaltyEarnPercent?: number | null;
  order: number;
  isActive: boolean;
  productCount: number;
  options: OptionJson[];
  /** Names from the root down to this one. */
  path: string[];
  /** 1 for a department, up to MAX_CATEGORY_DEPTH. */
  depth: number;
  childCount: number;
  createdAt?: string;
  updatedAt?: string;
}

type StoredCategory = typeof categories.$inferSelect;

const OBJECT_ID = /^[a-f0-9]{24}$/i;

const HAS_SUBCATEGORIES = "Move or delete its subcategories first";
const HAS_PRODUCTS = "Products are filed in this category; move them first";

function idOrNull(value: unknown, field: string): string | null {
  if (value === null || value === undefined || value === "") return null;
  const id = String(value);
  if (!OBJECT_ID.test(id)) throw new ValidationError({ [field]: ["Choose a valid entry"] });
  return storedId(id);
}

function trimmedOrUndefined(value: unknown, max: number): string | undefined {
  if (typeof value !== "string") return undefined;
  const text = value.trim();
  return text ? text.slice(0, max) : undefined;
}

/** A built-in icon's key as stored, or null for none. */
function iconOrNull(value: unknown): string | null {
  if (value === undefined || value === null || value === "") return null;
  if (!isCategoryIcon(value)) throw new ValidationError({ icon: ["Choose one of the icons"] });
  return value;
}

/** A loyalty % as stored: 0–100, or null for "take the parent's". */
function earnPercentOrNull(value: unknown): number | null {
  if (value === undefined || value === null) return null;
  if (!isEarnPercent(value)) throw new ValidationError({ loyaltyEarnPercent: ["Loyalty points must be between 0% and 100%"] });
  return value;
}

const MISSING_TAX_GROUP = () => new ValidationError({ taxGroupId: ["That tax group no longer exists"] });
const MISSING_PARENT = () => new ValidationError({ parentId: ["Parent category not found"] });

async function assertTaxGroup(taxGroupId: string | null) {
  if (!taxGroupId) return;
  const [group] = await db.select({ _id: taxGroups._id }).from(taxGroups).where(eq(taxGroups._id, taxGroupId)).limit(1);
  if (!group) throw MISSING_TAX_GROUP();
}

async function assertPlacement(parentId: string | null, movingId?: string) {
  if (!parentId) return;
  const [parent] = await db.select({ _id: categories._id }).from(categories).where(eq(categories._id, parentId)).limit(1);
  if (!parent) throw MISSING_PARENT();
  if (movingId && (await isInsideBranch(movingId, parentId))) {
    throw new ValidationError({ parentId: ["A category cannot sit under itself or its own subcategories"] });
  }
  const depth = await getResultingCategoryDepth(parentId, movingId);
  if (depth > MAX_CATEGORY_DEPTH) {
    throw new ValidationError({
      parentId: [`Categories nest ${MAX_CATEGORY_DEPTH} levels deep; choose a higher parent`],
    });
  }
}

/** The slugs `uniqueSlug` would collide with: `base` and `base-N` (excluding the category being saved). */
function categorySlugTaken(excludeId?: string) {
  return async (pattern: RegExp, base: string) => {
    const rows = await db
      .select({ slug: categories.slug })
      .from(categories)
      .where(
        and(
          or(eq(categories.slug, base), startsWithText(categories.slug, `${base}-`)),
          excludeId ? ne(categories._id, excludeId) : undefined,
        ),
      );
    return rows.filter((row) => pattern.test(row.slug));
  };
}

/**
 * A write's refusal by the rule it broke: a slug two saves raced for, or a
 * parent or tax group removed while the save was on its way.
 */
function writeRefusal(error: unknown) {
  if (uniqueViolation(error) === "categories_slug_key") return duplicateKeyError("slug");
  const key = foreignKeyViolation(error);
  if (key === "categories_parent_id_categories_id_fkey") return MISSING_PARENT();
  if (key === "categories_tax_group_id_tax_groups_id_fkey") return MISSING_TAX_GROUP();
  return null;
}

/** The category as the audit log compares it: a field never set is left out. */
function auditedCategory(row: StoredCategory): Record<string, unknown> {
  return serializeRows<Record<string, unknown>>(withoutNulls(row));
}

/** Every category, flat, in tree order (parent before children, by `order` then name), with paths. */
export async function listCategories(filter: { search?: string | null; status?: "active" | "inactive" | null } = {}): Promise<
  CategoryRow[]
> {
  const rows = await db.select().from(categories).orderBy(asc(categories.order), asc(categories.name));
  const paths = await categoryPaths();
  const childCount = new Map<string, number>();
  for (const row of rows) {
    if (row.parentId) childCount.set(row.parentId, (childCount.get(row.parentId) ?? 0) + 1);
  }

  // Parent before children: walk from the roots.
  const byParent = new Map<string, typeof rows>();
  for (const row of rows) {
    const key = row.parentId ?? "";
    byParent.set(key, [...(byParent.get(key) ?? []), row]);
  }
  const ordered: typeof rows = [];
  const visit = (parent: string, depth: number) => {
    if (depth > MAX_CATEGORY_DEPTH + 1) return;
    for (const row of byParent.get(parent) ?? []) {
      ordered.push(row);
      visit(row._id, depth + 1);
    }
  };
  visit("", 1);
  // A category whose parent vanished still shows, at the end.
  const seen = new Set(ordered.map((row) => row._id));
  for (const row of rows) if (!seen.has(row._id)) ordered.push(row);

  const search = filter.search?.trim().toLowerCase();
  return serializeRows<CategoryRow[]>(
    ordered
      .filter((row) => {
        if (filter.status === "active" && !row.isActive) return false;
        if (filter.status === "inactive" && row.isActive) return false;
        if (search) {
          const path = (paths.get(row._id) ?? [row.name]).join(" ").toLowerCase();
          if (!path.includes(search) && !row.slug.includes(search)) return false;
        }
        return true;
      })
      .map((row) => {
        const path = paths.get(row._id) ?? [row.name];
        return {
          ...withoutNulls(row),
          parentId: row.parentId ?? null,
          taxGroupId: row.taxGroupId ?? null,
          loyaltyEarnPercent: isEarnPercent(row.loyaltyEarnPercent) ? row.loyaltyEarnPercent : null,
          path,
          depth: path.length,
          childCount: childCount.get(row._id) ?? 0,
        };
      }),
  );
}

export async function getCategory(id: string): Promise<CategoryRow> {
  if (!OBJECT_ID.test(id)) throw new NotFoundError("Category");
  const categoryId = storedId(id);
  const rows = await listCategories();
  const row = rows.find((entry) => entry._id === categoryId);
  if (!row) throw new NotFoundError("Category");
  return row;
}

export async function createCategory(input: CategoryInput, audit: AuditContext): Promise<CategoryRow> {
  const name = trimmedOrUndefined(input.name, 100);
  if (!name) throw new ValidationError({ name: ["Category name is required"] });
  const parentId = idOrNull(input.parentId, "parentId");
  const taxGroupId = idOrNull(input.taxGroupId, "taxGroupId");
  await assertPlacement(parentId);
  await assertTaxGroup(taxGroupId);
  const loyaltyEarnPercent = earnPercentOrNull(input.loyaltyEarnPercent);

  const slug = await uniqueSlug(slugBase(input.slug, name, "category"), categorySlugTaken());
  const now = new Date();
  let createdId: string;
  try {
    const [created] = await db
      .insert(categories)
      .values({
        name,
        slug,
        description: trimmedOrUndefined(input.description, 500),
        image: trimmedOrUndefined(input.image, 2048),
        icon: iconOrNull(input.icon),
        parentId,
        taxGroupId,
        loyaltyEarnPercent,
        order: Number.isFinite(input.order) ? input.order : 0,
        isActive: input.isActive ?? true,
        options: sanitizeOptions(input.options) as OptionJson[],
        createdAt: now,
        updatedAt: now,
      })
      .returning({ _id: categories._id });
    createdId = created._id;
  } catch (error) {
    throw writeRefusal(error) ?? error;
  }
  await auditCreate(audit, "category", createdId, { name, slug, parentId, taxGroupId, loyaltyEarnPercent }, name);
  return getCategory(createdId);
}

/**
 * Applies the fields sent. `expectedVersion` (the `updatedAt`, in ms, the
 * edit form read) pins the change: saved by someone else since, it is 412
 * (lib/catalog/edit-version.ts). The import and the list's flags send none.
 */
export async function updateCategory(
  id: string,
  input: CategoryInput,
  audit: AuditContext,
  options: { expectedVersion?: number } = {},
): Promise<CategoryRow> {
  if (!OBJECT_ID.test(id)) throw new NotFoundError("Category");
  const categoryId = storedId(id);
  const [existing] = await db.select().from(categories).where(eq(categories._id, categoryId)).limit(1);
  if (!existing) throw new NotFoundError("Category");
  assertEditVersion("category", existing.updatedAt, options.expectedVersion);

  // A field left empty is removed (null), as `$unset` removed it.
  const set: Partial<typeof categories.$inferInsert> = {};
  if (input.name !== undefined) {
    const name = trimmedOrUndefined(input.name, 100);
    if (!name) throw new ValidationError({ name: ["Category name is required"] });
    set.name = name;
  }
  if (input.slug !== undefined) {
    const base = slugBase(input.slug, String(set.name ?? existing.name), "category");
    if (base !== existing.slug) set.slug = await uniqueSlug(base, categorySlugTaken(categoryId));
  }
  if (input.description !== undefined) set.description = trimmedOrUndefined(input.description, 500) ?? null;
  if (input.image !== undefined) set.image = trimmedOrUndefined(input.image, 2048) ?? null;
  if (input.icon !== undefined) set.icon = iconOrNull(input.icon);
  if (input.parentId !== undefined) {
    const parentId = idOrNull(input.parentId, "parentId");
    await assertPlacement(parentId, categoryId);
    set.parentId = parentId;
  }
  if (input.taxGroupId !== undefined) {
    const taxGroupId = idOrNull(input.taxGroupId, "taxGroupId");
    await assertTaxGroup(taxGroupId);
    set.taxGroupId = taxGroupId;
  }
  // Null (empty) takes the parent's again.
  if (input.loyaltyEarnPercent !== undefined) set.loyaltyEarnPercent = earnPercentOrNull(input.loyaltyEarnPercent);
  if (input.order !== undefined && Number.isFinite(input.order)) set.order = input.order;
  if (input.isActive !== undefined) set.isActive = Boolean(input.isActive);
  if (input.options !== undefined) set.options = sanitizeOptions(input.options) as OptionJson[];

  let after: StoredCategory | undefined;
  try {
    [after] = await db
      .update(categories)
      .set({ ...set, updatedAt: new Date() })
      .where(pinnedRow(categories._id, categories.updatedAt, categoryId, options.expectedVersion))
      .returning();
  } catch (error) {
    throw writeRefusal(error) ?? error;
  }
  if (!after) throw options.expectedVersion === undefined ? new NotFoundError("Category") : changedSinceReadError("category");
  await auditUpdate(audit, "category", categoryId, auditedCategory(existing), auditedCategory(after), after.name);
  return getCategory(categoryId);
}

/**
 * Deletes a category nothing depends on. A category with subcategories or
 * products is refused rather than orphaning them; the business moves them
 * first (or switches the category off, which keeps history readable). The
 * guards and the delete read one snapshot, in one transaction, and the
 * foreign keys refuse what is filed there in the same instant.
 */
export async function deleteCategory(id: string, audit: AuditContext): Promise<void> {
  if (!OBJECT_ID.test(id)) throw new NotFoundError("Category");
  const categoryId = storedId(id);
  const existing = await withTransaction("category.delete", async (tx) => {
    const [category] = await tx.select().from(categories).where(eq(categories._id, categoryId)).limit(1);
    if (!category) throw new NotFoundError("Category");
    const [child] = await tx.select({ _id: categories._id }).from(categories).where(eq(categories.parentId, categoryId)).limit(1);
    if (child) throw new ConflictError(HAS_SUBCATEGORIES);
    const [filed] = await tx.select({ _id: products._id }).from(products).where(eq(products.categoryId, categoryId)).limit(1);
    if (filed) throw new ConflictError(HAS_PRODUCTS);
    try {
      await tx.delete(categories).where(eq(categories._id, categoryId));
    } catch (error) {
      const key = foreignKeyViolation(error);
      if (key === "categories_parent_id_categories_id_fkey") throw new ConflictError(HAS_SUBCATEGORIES);
      if (key !== null) throw new ConflictError(HAS_PRODUCTS);
      throw error;
    }
    return category;
  });
  await auditDelete(audit, "category", categoryId, { name: existing.name, slug: existing.slug }, existing.name);
}
