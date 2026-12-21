import "server-only";

import { and, asc, count, desc, eq, inArray, ne, or, sql, type SQL } from "drizzle-orm";
import { ConflictError, NotFoundError, ValidationError } from "@/lib/api/errors";
import { listResult, serializeRows, type ListResult } from "@/lib/api/list-query";
import { auditCreate, auditDelete, auditUpdate, type AuditContext } from "@/lib/audit";
import { countedProduct } from "@/lib/catalog/category-tree";
import {
  containsText,
  duplicateKeyError,
  foreignKeyViolation,
  pinnedRow,
  startsWithText,
  storedId,
  unchanged,
  uniqueViolation,
  withoutNulls,
} from "@/lib/catalog/db-helpers";
import { assertEditVersion, changedSinceReadError } from "@/lib/catalog/edit-version";
import { slugBase, uniqueSlug } from "@/lib/catalog/slug";
import { db } from "@/lib/pg/client";
import { brands, products } from "@/lib/pg/schema";
import { withTransaction } from "@/lib/pg/transaction";

/**
 * The brand service: the only writer of `brands`. One business owns every
 * brand — no moderation queue, no owner, no soft delete; a brand products
 * still carry is refused, not hidden.
 */

export interface BrandInput {
  name?: string;
  slug?: string | null;
  description?: string | null;
  logo?: string | null;
  website?: string | null;
  order?: number;
  isActive?: boolean;
}

export interface BrandRow {
  _id: string;
  name: string;
  slug: string;
  description?: string;
  logo?: string;
  website?: string;
  order: number;
  isActive: boolean;
  productCount: number;
  createdAt?: string;
  updatedAt?: string;
}

export const BRAND_SORT_FIELDS = ["name", "productCount", "createdAt", "order"] as const;

const OBJECT_ID = /^[a-f0-9]{24}$/i;

const IN_USE = "Products carry this brand; change them first";

type BrandQuery = { search?: string | null; status?: "active" | "inactive" | null };

function trimmedOrUndefined(value: unknown, max: number): string | undefined {
  if (typeof value !== "string") return undefined;
  const text = value.trim();
  return text ? text.slice(0, max) : undefined;
}

function websiteOrUndefined(value: unknown): string | undefined {
  const text = trimmedOrUndefined(value, 300);
  if (!text) return undefined;
  const url = /^https?:\/\//i.test(text) ? text : `https://${text}`;
  try {
    const parsed = new URL(url);
    return parsed.protocol === "http:" || parsed.protocol === "https:" ? parsed.toString() : undefined;
  } catch {
    throw new ValidationError({ website: ["Enter a valid web address"] });
  }
}

/** The slugs `uniqueSlug` would collide with: `base` and `base-N` (excluding the brand being saved). */
function brandSlugTaken(excludeId?: string) {
  return async (pattern: RegExp, base: string) => {
    const rows = await db
      .select({ slug: brands.slug })
      .from(brands)
      .where(
        and(
          or(eq(brands.slug, base), startsWithText(brands.slug, `${base}-`)),
          excludeId ? ne(brands._id, excludeId) : undefined,
        ),
      );
    return rows.filter((row) => pattern.test(row.slug));
  };
}

/** A slug two saves raced for (`brands_slug_key`): the answer a duplicate key always had. */
function duplicate(error: unknown) {
  return uniqueViolation(error) === "brands_slug_key" ? duplicateKeyError("slug") : null;
}

/** A brand as the screens read it: a field never set is left out, not null. */
function brandRow(row: typeof brands.$inferSelect): BrandRow {
  return serializeRows<BrandRow>(withoutNulls(row));
}

/** The same, as the audit log compares it. */
function auditedBrand(row: typeof brands.$inferSelect): Record<string, unknown> {
  return serializeRows<Record<string, unknown>>(withoutNulls(row));
}

/**
 * Recount the products of each brand given. Not an edit of the brand:
 * `updatedAt` stays the version its edit form is pinned to.
 */
export async function syncBrandProductCounts(brandIds: Iterable<string | null | undefined>): Promise<void> {
  const ids = [...new Set([...brandIds].filter((id): id is string => Boolean(id)).map(String))];
  if (ids.length === 0) return;
  await db
    .update(brands)
    .set({
      productCount: sql`(select count(*) from ${products} where ${products.brandId} = ${brands._id} and ${countedProduct()})`,
      updatedAt: unchanged(brands.updatedAt),
    })
    .where(inArray(brands._id, ids));
}

/** The list's search box and status tab as a condition; the brand export reads the same rows. */
export function brandListFilter(query: BrandQuery): SQL | undefined {
  const conditions: Array<SQL | undefined> = [];
  if (query.status === "active") conditions.push(eq(brands.isActive, true));
  if (query.status === "inactive") conditions.push(eq(brands.isActive, false));
  const search = query.search?.trim();
  if (search) conditions.push(or(containsText(brands.name, search), containsText(brands.slug, search)));
  return and(...conditions);
}

export async function listBrands(
  query: BrandQuery & {
    page?: number;
    limit?: number;
    sortBy?: string | null;
    sortOrder?: "asc" | "desc";
  },
): Promise<ListResult<BrandRow>> {
  const filter = brandListFilter(query);
  const page = Math.max(1, Math.trunc(query.page ?? 1));
  const limit = Math.min(200, Math.max(1, Math.trunc(query.limit ?? 50)));
  const field = (BRAND_SORT_FIELDS as readonly string[]).includes(query.sortBy ?? "") ? query.sortBy! : "order";
  const direction = query.sortOrder === "desc" ? desc : asc;
  const column = { name: brands.name, productCount: brands.productCount, createdAt: brands.createdAt, order: brands.order }[
    field as (typeof BRAND_SORT_FIELDS)[number]
  ];
  const order = field === "order" ? [asc(brands.order), asc(brands.name)] : [direction(column), direction(brands._id)];

  const [rows, [{ total }]] = await Promise.all([
    db
      .select()
      .from(brands)
      .where(filter)
      .orderBy(...order)
      .offset((page - 1) * limit)
      .limit(limit),
    db.select({ total: count() }).from(brands).where(filter),
  ]);
  return listResult(rows.map(brandRow), page, limit, total);
}

/** The brands a search and status tab show, in the list's order, at most `limit`: the export's rows. */
export async function brandsForExport(query: BrandQuery, limit: number): Promise<BrandRow[]> {
  const rows = await db
    .select()
    .from(brands)
    .where(brandListFilter(query))
    .orderBy(asc(brands.order), asc(brands.name))
    .limit(limit);
  return rows.map(brandRow);
}

/** Every brand's id, name and slug: what the brand and product imports match a row by. */
export async function brandMatchKeys(): Promise<Array<{ _id: string; name: string; slug: string }>> {
  return db.select({ _id: brands._id, name: brands.name, slug: brands.slug }).from(brands).orderBy(asc(brands._id));
}

/** Every active brand, name and id only: the product form's picker. */
export async function brandOptions(): Promise<Array<{ _id: string; name: string }>> {
  return db
    .select({ _id: brands._id, name: brands.name })
    .from(brands)
    .where(eq(brands.isActive, true))
    .orderBy(asc(brands.order), asc(brands.name));
}

export async function getBrand(id: string): Promise<BrandRow> {
  if (!OBJECT_ID.test(id)) throw new NotFoundError("Brand");
  const [row] = await db.select().from(brands).where(eq(brands._id, storedId(id))).limit(1);
  if (!row) throw new NotFoundError("Brand");
  return brandRow(row);
}

export async function createBrand(input: BrandInput, audit: AuditContext): Promise<BrandRow> {
  const name = trimmedOrUndefined(input.name, 100);
  if (!name) throw new ValidationError({ name: ["Brand name is required"] });
  const slug = await uniqueSlug(slugBase(input.slug, name, "brand"), brandSlugTaken());
  const now = new Date();
  let createdId: string;
  try {
    const [created] = await db
      .insert(brands)
      .values({
        name,
        slug,
        description: trimmedOrUndefined(input.description, 500),
        logo: trimmedOrUndefined(input.logo, 2048),
        website: websiteOrUndefined(input.website),
        order: Number.isFinite(input.order) ? input.order : 0,
        isActive: input.isActive ?? true,
        createdAt: now,
        updatedAt: now,
      })
      .returning({ _id: brands._id });
    createdId = created._id;
  } catch (error) {
    throw duplicate(error) ?? error;
  }
  await auditCreate(audit, "brand", createdId, { name, slug }, name);
  return getBrand(createdId);
}

/**
 * Applies the fields sent. `expectedVersion` (the `updatedAt`, in ms, the
 * edit form read) pins the change: saved by someone else since, it is 412.
 */
export async function updateBrand(
  id: string,
  input: BrandInput,
  audit: AuditContext,
  options: { expectedVersion?: number } = {},
): Promise<BrandRow> {
  if (!OBJECT_ID.test(id)) throw new NotFoundError("Brand");
  const brandId = storedId(id);
  const [existing] = await db.select().from(brands).where(eq(brands._id, brandId)).limit(1);
  if (!existing) throw new NotFoundError("Brand");
  assertEditVersion("brand", existing.updatedAt, options.expectedVersion);

  // A field left empty is removed (null), as `$unset` removed it.
  const set: Partial<typeof brands.$inferInsert> = {};
  if (input.name !== undefined) {
    const name = trimmedOrUndefined(input.name, 100);
    if (!name) throw new ValidationError({ name: ["Brand name is required"] });
    set.name = name;
  }
  if (input.slug !== undefined) {
    const base = slugBase(input.slug, String(set.name ?? existing.name), "brand");
    if (base !== existing.slug) set.slug = await uniqueSlug(base, brandSlugTaken(brandId));
  }
  if (input.description !== undefined) set.description = trimmedOrUndefined(input.description, 500) ?? null;
  if (input.logo !== undefined) set.logo = trimmedOrUndefined(input.logo, 2048) ?? null;
  if (input.website !== undefined) set.website = websiteOrUndefined(input.website) ?? null;
  if (input.order !== undefined && Number.isFinite(input.order)) set.order = input.order;
  if (input.isActive !== undefined) set.isActive = Boolean(input.isActive);

  let after: typeof brands.$inferSelect | undefined;
  try {
    [after] = await db
      .update(brands)
      .set({ ...set, updatedAt: new Date() })
      .where(pinnedRow(brands._id, brands.updatedAt, brandId, options.expectedVersion))
      .returning();
  } catch (error) {
    throw duplicate(error) ?? error;
  }
  if (!after) throw options.expectedVersion === undefined ? new NotFoundError("Brand") : changedSinceReadError("brand");
  await auditUpdate(audit, "brand", brandId, auditedBrand(existing), auditedBrand(after), after.name);
  return brandRow(after);
}

/**
 * Deletes a brand no product carries; the guard and the delete read one
 * snapshot, in one transaction. A product saved onto the brand in the same
 * instant is caught by the foreign key and gets the same answer.
 */
export async function deleteBrand(id: string, audit: AuditContext): Promise<void> {
  if (!OBJECT_ID.test(id)) throw new NotFoundError("Brand");
  const brandId = storedId(id);
  const existing = await withTransaction("brand.delete", async (tx) => {
    const [brand] = await tx.select().from(brands).where(eq(brands._id, brandId)).limit(1);
    if (!brand) throw new NotFoundError("Brand");
    const [carried] = await tx.select({ _id: products._id }).from(products).where(eq(products.brandId, brandId)).limit(1);
    if (carried) throw new ConflictError(IN_USE);
    try {
      await tx.delete(brands).where(eq(brands._id, brandId));
    } catch (error) {
      if (foreignKeyViolation(error) !== null) throw new ConflictError(IN_USE);
      throw error;
    }
    return brand;
  });
  await auditDelete(audit, "brand", brandId, { name: existing.name, slug: existing.slug }, existing.name);
}
