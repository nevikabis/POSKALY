import "server-only";

import type { BarcodeFormat, BarcodeSource } from "@/lib/barcode/standards";
import { getSettingsLean } from "@/lib/catalog/business-settings";
import { comboListFacts, type ComboListFacts } from "@/lib/products/combo-store";
import { loadProducts } from "@/lib/products/product-record";

/**
 * What the label studio prints (components/barcode/barcode-label-studio.tsx):
 * one entry per sellable unit — each variant of a variant product, else the
 * product itself — with its barcode, SKU and price. The studio renders the
 * barcode (lib/barcode/render.ts) or builds ZPL/TSPL for a thermal printer
 * (lib/barcode/thermal.ts) through QZ Tray, all in the browser.
 *
 * `onHand` is the stock cache across branches — the studio's default number
 * of copies, never a stock decision.
 *
 * A combo (docs/COMBO_PLAN.md §6 Phase 4B) prints what the till charges for
 * one today: a fixed price, or its parts' total when that is lower (P5); a
 * percent off from its parts' prices today. Its `onHand` is how many its
 * parts' shelves allow (lib/products/combo-store.ts `comboListFacts`).
 */
export interface LabelItem {
  id: string;
  productId: string;
  productName: string;
  variantId: string | null;
  variantName: string | null;
  sku: string;
  barcode: string;
  barcodeFormat?: BarcodeFormat;
  barcodeSource?: BarcodeSource;
  price: number;
  onHand: number;
}

export const MAX_LABEL_PRODUCTS = 200;

export async function listLabelItems(productIds: string[]): Promise<LabelItem[]> {
  const ids = [...new Set(productIds.filter((id) => /^[a-f0-9]{24}$/i.test(id)))].slice(0, MAX_LABEL_PRODUCTS);
  if (ids.length === 0) return [];
  const products = await loadProducts(ids.map((id) => id.toLowerCase()));
  const order = new Map(ids.map((id, index) => [id.toLowerCase(), index]));
  products.sort((a, b) => (order.get(String(a._id)) ?? 0) - (order.get(String(b._id)) ?? 0));
  const combos = products.filter((product) => product.kind === "combo" && product.barcode);
  const comboFacts = combos.length
    ? await comboListFacts(combos, { currency: (await getSettingsLean()).general?.defaultCurrency || "USD" })
    : new Map<string, ComboListFacts>();

  const items: LabelItem[] = [];
  for (const product of products) {
    const productId = String(product._id);
    if (product.variants?.length) {
      for (const variant of product.variants) {
        if (!variant.barcode) continue;
        items.push({
          id: `${productId}:${String(variant._id)}`,
          productId,
          productName: product.name,
          variantId: String(variant._id),
          variantName: variant.name,
          sku: variant.sku ?? product.sku ?? "",
          barcode: variant.barcode,
          barcodeFormat: variant.barcodeFormat,
          barcodeSource: variant.barcodeSource,
          price: variant.price,
          onHand: Math.max(0, variant.stock ?? 0),
        });
      }
    } else if (product.barcode) {
      const combo = comboFacts.get(productId);
      items.push({
        id: productId,
        productId,
        productName: product.name,
        variantId: null,
        variantName: null,
        sku: product.sku ?? "",
        barcode: product.barcode,
        barcodeFormat: product.barcodeFormat,
        barcodeSource: product.barcodeSource,
        price: combo ? combo.price : product.price,
        onHand: combo ? (combo.canMake ?? 0) : Math.max(0, product.stock ?? 0),
      });
    }
  }
  return items;
}
