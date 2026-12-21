import "server-only";

import { NotFoundError } from "@/lib/api/errors";
import type { ListResult } from "@/lib/api/list-query";
import { getBrand, listBrands, type BrandRow } from "@/lib/catalog/brands";
import { getCategory, listCategories, type CategoryRow } from "@/lib/catalog/categories";
import { listGlobalVariants, type GlobalVariantRow } from "@/lib/catalog/global-variants";
import { listUnits, type UnitRow } from "@/lib/catalog/units";
import { getProductFormOptions } from "@/lib/products/form-options";
import type { ProductFormOptions } from "@/lib/products/form-options-types";

/**
 * What the Products → Brands, Categories, Options and Units pages read, one
 * call per page (or per streamed part of one), so a page never opens the
 * database itself. Everything returned is a plain object with string ids.
 */

/** Products → Brands: one page of the list. */
export async function brandListPageData(query: Parameters<typeof listBrands>[0]): Promise<ListResult<BrandRow>> {
  return listBrands(query);
}

/** Products → Brands: how many brands there are, in all and by status. */
export async function brandStatsPageData(): Promise<{ total: number; active: number; inactive: number }> {
  const [all, active, inactive] = await Promise.all([
    listBrands({ limit: 1 }),
    listBrands({ limit: 1, status: "active" }),
    listBrands({ limit: 1, status: "inactive" }),
  ]);
  return { total: all.total, active: active.total, inactive: inactive.total };
}

/** The brand editor's brand, or null when there is no such brand. */
export async function brandEditPageData(id: string): Promise<BrandRow | null> {
  return getBrand(id).catch((error: unknown): BrandRow | null => {
    if (error instanceof NotFoundError) return null;
    throw error;
  });
}

export interface CategoriesPageData {
  /** Every category, in tree order. */
  categories: CategoryRow[];
  taxGroups: ProductFormOptions["taxGroups"];
  loyalty: ProductFormOptions["loyalty"];
}

/** Products → Categories and the new-category form: every category, and what a category may set. */
export async function categoriesPageData(): Promise<CategoriesPageData> {
  const [categories, formOptions] = await Promise.all([listCategories(), getProductFormOptions()]);
  return { categories, taxGroups: formOptions.taxGroups, loyalty: formOptions.loyalty };
}

/** The category editor: the category, or null when there is no such category, with what the form offers. */
export async function categoryEditPageData(id: string): Promise<(CategoriesPageData & { category: CategoryRow }) | null> {
  const [category, categories, formOptions] = await Promise.all([
    getCategory(id).catch((error: unknown): CategoryRow | null => {
      if (error instanceof NotFoundError) return null;
      throw error;
    }),
    listCategories(),
    getProductFormOptions(),
  ]);
  if (!category) return null;
  return { category, categories, taxGroups: formOptions.taxGroups, loyalty: formOptions.loyalty };
}

/**
 * Products → Options: the option templates, read with the page so the list
 * paints with it. Null on a failed read; the screen then loads it itself.
 */
export async function optionTemplatesPageData(): Promise<GlobalVariantRow[] | null> {
  try {
    return await listGlobalVariants();
  } catch {
    return null;
  }
}

/**
 * Products → Units: every unit, read with the page so the list paints with
 * it. Null on a failed read; the screen then loads it itself.
 */
export async function unitsPageData(): Promise<UnitRow[] | null> {
  try {
    return await listUnits();
  } catch {
    return null;
  }
}
