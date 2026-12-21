import "server-only";

import { ValidationError } from "@/lib/api/errors";
import { isValidQuantity } from "@/lib/catalog/unit-rules";
import { idOf, readStockProducts } from "@/lib/inventory/stock-db";
import { isValidId } from "@/lib/ids";
import { db } from "@/lib/pg/client";
import type { Executor } from "@/lib/pg/transaction";
import { productTracksStock } from "@/lib/products/stock-policy";

/**
 * The stocked items a document names (an adjustment line, a transfer line, a
 * count line), checked against the catalogue once, in one place: the product
 * exists and holds stock, a product with variants names one and one without
 * names none, the same item is not listed twice, and the quantity fits the
 * item's unit. The names, SKU and unit it returns are the document's
 * snapshots, so it reads right after a rename or a delete.
 */

export interface StockItemRequest {
  productId: string;
  variantId?: string | null;
  /** Checked against the unit's decimals when given (absolute value). */
  quantity?: number;
}

export interface StockItemSnapshot {
  productId: string;
  variantId: string | null;
  productName: string;
  variantName?: string;
  sku?: string;
  unit: { symbol: string; decimals: number } | null;
}

export async function resolveStockItems(
  items: readonly StockItemRequest[],
  field = "lines",
  executor: Executor = db,
): Promise<StockItemSnapshot[]> {
  const seen = new Set<string>();
  for (const [index, item] of items.entries()) {
    const key = `${item.productId}|${item.variantId ?? ""}`;
    if (seen.has(key)) throw new ValidationError({ [`${field}.${index}`]: ["This item is on another line; combine them"] });
    seen.add(key);
  }

  // An id that is not one names no product, as a cast that matched nothing did.
  const ids = items.map((item) => item.productId).filter((id) => isValidId(id));
  const byId = await readStockProducts(executor, { ids });

  return items.map((item, index) => {
    const problem = (message: string): never => {
      throw new ValidationError({ [`${field}.${index}`]: [message] });
    };
    const product = isValidId(item.productId) ? byId.get(idOf(item.productId)) : undefined;
    if (!product) return problem("Unknown product");
    if (!productTracksStock(product)) return problem("This product does not hold stock");

    let variantName: string | undefined;
    let sku = product.sku ?? undefined;
    if (product.variants.length > 0) {
      const variant = product.variants.find((entry) => entry._id === idOf(item.variantId ?? ""));
      if (!variant) return problem("Choose the variant");
      variantName = variant.name;
      sku = variant.sku || product.sku || undefined;
    } else if (item.variantId) {
      return problem("This product has no variants");
    }

    const unit = product.unit;
    if (item.quantity !== undefined && !isValidQuantity(Math.abs(item.quantity), unit?.decimals ?? 0)) {
      return problem((unit?.decimals ?? 0) === 0 ? "This product is counted in whole units" : `This unit allows up to ${unit?.decimals} decimals`);
    }

    return {
      productId: product._id,
      variantId: item.variantId ? idOf(item.variantId) : null,
      productName: product.name,
      ...(variantName ? { variantName } : {}),
      ...(sku ? { sku } : {}),
      unit: unit ? { symbol: unit.symbol, decimals: unit.decimals } : null,
    };
  });
}
