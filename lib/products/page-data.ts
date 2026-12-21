import "server-only";

import type { LocationScope } from "@/lib/access/scope";
import { NotFoundError } from "@/lib/api/errors";
import type { ListResult } from "@/lib/api/list-query";
import { brandOptions } from "@/lib/catalog/brands";
import { listCategories, type CategoryRow } from "@/lib/catalog/categories";
import type { InventoryViewer } from "@/lib/inventory/inventory-actor";
import type { ProductOpeningContext, ProductOpeningSlot } from "@/lib/inventory/product-opening-input";
import { productOpeningContext, productOpeningSlots } from "@/lib/inventory/product-opening-stock";
import { getProductFormOptions } from "@/lib/products/form-options";
import type { ProductFormOptions } from "@/lib/products/form-options-types";
import { productStockByBranch, type ProductBranchStock } from "@/lib/products/product-branch-stock";
import {
  getProductDetail,
  listProducts,
  type ProductDetail,
  type ProductListQuery,
  type ProductListRow,
} from "@/lib/products/product-service";

/**
 * What the product pages read, one call per page, so a page never opens the
 * database itself. Everything returned is a plain object with string ids.
 */

export interface ProductListPageData {
  list: ListResult<ProductListRow>;
  categories: CategoryRow[];
  brands: Array<{ _id: string; name: string }>;
}

/** The product list: one page of products, and the categories and brands its filters offer. */
export async function productListPageData(
  query: ProductListQuery,
  /** `locationIds` (G4): the viewer's branches when limited to some; null for every branch. */
  options: { canViewCost: boolean; locationIds: readonly string[] | null },
): Promise<ProductListPageData> {
  const [list, categories, brands] = await Promise.all([listProducts(query, options), listCategories(), brandOptions()]);
  return { list, categories, brands };
}

export interface NewProductPageData {
  options: ProductFormOptions;
  /** Null when this viewer may not give opening stock. */
  opening: ProductOpeningContext | null;
}

/** A new product: the editor's reference data, read up front so the form is right on its first paint. */
export async function newProductPageData(viewer: InventoryViewer): Promise<NewProductPageData> {
  const [options, opening] = await Promise.all([getProductFormOptions(), productOpeningContext(viewer)]);
  return { options, opening };
}

export interface ProductEditPageData {
  options: ProductFormOptions;
  product: ProductDetail;
  branches: ProductBranchStock[];
  opening: ProductOpeningContext | null;
  openingSlots: ProductOpeningSlot[];
}

/**
 * The product editor, or null when there is no such product. Cost is read
 * only with `canViewCost`; stock and opening stock only at `scope`'s branches.
 */
export async function productEditPageData(
  id: string,
  options: { canViewCost: boolean; scope: LocationScope; viewer: InventoryViewer },
): Promise<ProductEditPageData | null> {
  const [formOptions, product] = await Promise.all([
    getProductFormOptions(),
    getProductDetail(id, { canViewCost: options.canViewCost }).catch((error: unknown) => {
      if (error instanceof NotFoundError) return null;
      throw error;
    }),
  ]);
  if (!product) return null;
  // G4: on hand per branch, at the branches this viewer works at.
  const [branches, opening] = await Promise.all([productStockByBranch(product, options.scope), productOpeningContext(options.viewer)]);
  // Opening stock, at the branches where an item has no stock history yet.
  const openingSlots =
    opening && product.kind === "stock" && product.trackStock !== false ? await productOpeningSlots(product, options.scope) : [];
  return { options: formOptions, product, branches, opening, openingSlots };
}
