import "server-only";

import { ApiError, NotFoundError, ValidationError } from "@/lib/api/errors";
import { castError } from "@/lib/catalog/db-helpers";
import type { ProductStatus } from "@/lib/products/product-kinds";
import { loadProduct } from "@/lib/products/product-record";
import type { ProductUpdateInput } from "@/lib/products/product-schema";
import {
  getProductDetail,
  updateProduct,
  type ProductDetail,
  type ProductServiceContext,
} from "@/lib/products/product-service";

/**
 * The quick edit of a product from the list (PATCH /api/products/{id}/quick):
 * its price, compare-at price, cost, status and reorder level, or its
 * variants' prices and costs. A narrow save beside the editor, held to the
 * same rules and followed by the same after-save — it goes through
 * `updateProduct`. From main-app's lib/products/product-quick-edit.ts:
 *
 * - **The version.** The write is pinned to the `updatedAt` the change was
 *   made against: when the product was saved since (the editor, another
 *   quick edit, an import), nothing is written and the answer is 412. Never a
 *   silent last-writer-wins between two screens. A sale does not move
 *   `updatedAt` (lib/products/product-stock-cache.ts), so it never does this.
 * - **Variants**: a product with variants is priced per variant (400,
 *   VARIANT_PRICES); a variant must be the product's (400, UNKNOWN_VARIANT).
 * - **Cost** is changed only by a seat that may see it.
 * - **Stock**: untouched; nothing here moves stock.
 */

export interface QuickEditChanges {
  price?: number;
  /** `null` clears it. */
  comparePrice?: number | null;
  /** `null` clears it ("unknown"). */
  cost?: number | null;
  status?: ProductStatus;
  /** `null` clears it. */
  reorderLevel?: number | null;
  variants?: Array<{ id: string; price?: number; comparePrice?: number | null; cost?: number | null }>;
}

function refusal<E extends ApiError>(error: E, reason: string): E {
  error.details = { ...error.details, reason };
  return error;
}

export async function quickEditProduct(input: {
  productId: string;
  /** The `updatedAt` (ms) the change was made against. */
  version: number;
  changes: QuickEditChanges;
  ctx: ProductServiceContext;
}): Promise<ProductDetail> {
  const { productId, changes, ctx } = input;
  if (!/^[a-f0-9]{24}$/i.test(productId)) throw castError("_id");
  const existing = await loadProduct(productId.toLowerCase());
  if (!existing) throw new NotFoundError("Product");
  // Cheap first: most stale changes are caught before any work.
  if (new Date(existing.updatedAt).getTime() !== input.version) {
    throw new ApiError("This product changed since it was read. Reload it before changing it.", 412, "PRECONDITION_FAILED");
  }

  const storedVariants = existing.variants ?? [];
  const productPricing = changes.price !== undefined || changes.comparePrice !== undefined || changes.cost !== undefined;
  if (productPricing && storedVariants.length > 0) {
    throw refusal(
      new ValidationError({ price: ["This product is priced per variant: change the variants' prices."] }),
      "VARIANT_PRICES",
    );
  }
  if (!ctx.canViewCost && (changes.cost !== undefined || changes.variants?.some((variant) => variant.cost !== undefined))) {
    throw new ValidationError({ cost: ["You may not change costs."] });
  }
  // A combo's cost and compare-at are its items' (docs/COMBO_PLAN.md §4.7); a percent-off one's price is worked out from them.
  if (existing.kind === "combo") {
    if (changes.cost !== undefined || changes.comparePrice !== undefined) {
      throw new ValidationError({ cost: ["A combo's cost is its items' cost: change the items."] });
    }
    if (changes.price !== undefined && existing.combo?.priceMode === "percent_off") {
      throw new ValidationError({ price: ["This combo is priced as a percent off its items: change the percent in the editor."] });
    }
  }

  const patch: ProductUpdateInput = {};
  if (changes.price !== undefined) patch.price = changes.price;
  if (changes.comparePrice !== undefined) patch.comparePrice = changes.comparePrice;
  if (changes.cost !== undefined) patch.cost = changes.cost;
  if (changes.status !== undefined) patch.status = changes.status;
  if (changes.reorderLevel !== undefined) patch.reorderLevel = changes.reorderLevel;

  if (changes.variants?.length) {
    const next = storedVariants.map((variant) => ({
      _id: String(variant._id),
      name: variant.name,
      sku: variant.sku,
      barcode: variant.barcode,
      barcodeFormat: variant.barcodeFormat,
      barcodeSource: variant.barcodeSource,
      price: variant.price,
      comparePrice: variant.comparePrice,
      cost: variant.cost,
      optionValues: variant.optionValues,
      image: variant.image,
      mediaId: variant.mediaId,
      reorderLevel: variant.reorderLevel,
    })) as NonNullable<ProductUpdateInput["variants"]>;
    for (const [position, change] of changes.variants.entries()) {
      const index = next.findIndex((variant) => variant._id === change.id);
      if (index < 0) {
        throw refusal(
          new ValidationError({ [`variants.${position}.id`]: ["Not a variant of this product."] }),
          "UNKNOWN_VARIANT",
        );
      }
      const variant = next[index]!;
      if (change.price !== undefined) variant.price = change.price;
      if (change.comparePrice === null) delete variant.comparePrice;
      else if (change.comparePrice !== undefined) variant.comparePrice = change.comparePrice;
      if (change.cost === null) delete variant.cost;
      else if (change.cost !== undefined) variant.cost = change.cost;
    }
    patch.variants = next;
  }

  if (Object.keys(patch).length === 0) throw new ValidationError("Send at least one change.");
  await updateProduct(productId, patch, { ...ctx, expectedVersion: input.version });
  return getProductDetail(productId, { canViewCost: ctx.canViewCost });
}
