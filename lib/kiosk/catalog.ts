import "server-only";
import { hasFeature } from "@/lib/business-type";

import { and, eq, inArray } from "drizzle-orm";
import { ConflictError, NotFoundError, ValidationError } from "@/lib/api/errors";
import { expandCategoryIdsWithDescendants } from "@/lib/catalog/category-tree";
import { getDb } from "@/lib/pg/client";
import { kiosks, products } from "@/lib/pg/schema";
import { isProductAvailable } from "@/lib/products/stock-policy";
import { listPOSProducts } from "@/lib/pos/list-products";
import type { POSProduct } from "@/lib/pos/pos-types";
import { withTillOversellPolicy, type PosSettings } from "@/lib/settings/sections/pos";
import { getSettingsLean } from "@/lib/settings/settings-store";
import { restaurantSwitchedOn } from "@/lib/settings/sections/restaurant";
import { soldOutMarksAt } from "@/lib/restaurant/sold-out";
import { NO_SOLD_OUT, soldOutIndex } from "@/lib/restaurant/sold-out-index";
import type { KioskCatalogDto, KioskDeviceDto, KioskQuoteLineInput } from "./contracts";

type EligibleProduct = Omit<POSProduct, "variants"> & { available: boolean; variants: Array<POSProduct["variants"][number] & { available: boolean }> };

export interface KioskCatalogSelection {
  dto: KioskCatalogDto;
  products: Map<string, EligibleProduct>;
}

function productAvailability(product: POSProduct, pos: Pick<PosSettings, "oversellPolicy">): boolean {
  if (product.combo) {
    const parts = product.combo.items;
    return parts.length > 0 && parts.every((part) => {
      if (!part.sellable || part.unit.decimals > 0 || part.kind === "gift_card") return false;
      return isProductAvailable(withTillOversellPolicy(pos, part), part.stock);
    });
  }
  if (product.variants.length > 0) {
    return product.variants.some((variant) => isProductAvailable(withTillOversellPolicy(pos, product), variant.stock));
  }
  return isProductAvailable(withTillOversellPolicy(pos, product), product.stock);
}

/**
 * The one public-catalogue filter used for browse, quote and placement.
 * It starts from the established branch/tax/stock catalogue, then removes
 * every field and product that is unsuitable for an unattended kiosk.
 */
export async function kioskCatalogFor(device: KioskDeviceDto): Promise<KioskCatalogSelection> {
  const [kiosk, settings, listed] = await Promise.all([
    getDb().select({ categoryIds: kiosks.categoryIds }).from(kiosks).where(eq(kiosks._id, device.id)).limit(1),
    getSettingsLean(),
    listPOSProducts({ locationId: device.locationId, stockStatus: "all", includeCategories: true, limit: 500 }),
  ]);
  const selected = kiosk[0];
  if (!selected) throw new NotFoundError("Kiosk");

  const ids = listed.products.map((product) => product._id);
  const hidden = ids.length === 0
    ? new Set<string>()
    : new Set(
      (await getDb().select({ id: products._id }).from(products).where(and(inArray(products._id, ids), eq(products.hideOnKiosk, true))))
        .map((row) => row.id),
    );
  const categories = selected.categoryIds.length > 0
    ? new Set(await expandCategoryIdsWithDescendants(selected.categoryIds))
    : null;
  const pos = settings.pos;

  const shown = listed.products
    .filter((product) => !hidden.has(product._id))
    .filter((product) => product.kind !== "gift_card" && product.unit.decimals === 0)
    .filter((product) => !categories || (product.categoryId !== null && categories.has(product.categoryId)))
    .filter((product) => !product.combo || product.combo.items.every((part) => part.unit.decimals === 0 && part.kind !== "gift_card" && part.sellable));
  // W5-T1: while the restaurant is on, what the kitchen marked sold out at the branch is not available here (browse, quote
  // and placement read this one filter); the till's checkout of the order refuses it too (createSale). The branch's marks
  // are a short list read whole and matched here (an item's own mark, or its variant's), not asked for by every item id.
  const soldOut = restaurantSwitchedOn(settings.restaurant) && (await hasFeature("restaurant")) ? soldOutIndex(await soldOutMarksAt(device.locationId)) : NO_SOLD_OUT;
  const eligible = shown.map((product): EligibleProduct => {
    const variants = product.variants.map((variant) => ({
      ...variant,
      available: isProductAvailable(withTillOversellPolicy(pos, product), variant.stock) && !soldOut.markOf(product._id, variant._id),
    }));
    const available = productAvailability(product, pos) && !soldOut.wholeItem(product._id) && (variants.length === 0 || variants.some((variant) => variant.available));
    return { ...product, available, variants };
  });
  const allowedCategoryIds = new Set(eligible.map((product) => product.categoryId).filter((id): id is string => Boolean(id)));
  const dto: KioskCatalogDto = {
    currency: String(settings.general?.defaultCurrency || "USD").toUpperCase(),
    categories: listed.categories
      .filter((category) => allowedCategoryIds.has(category._id))
      .map((category) => ({ id: category._id, name: category.name, ...(category.image ? { image: category.image } : {}), ...(category.icon ? { icon: category.icon } : {}) })),
    products: eligible.map((product) => ({
      id: product._id,
      name: product.name,
      categoryId: product.categoryId,
      ...(product.images[0] ? { image: product.images[0] } : {}),
      price: product.price,
      available: product.available,
      variants: product.variants.map((variant) => ({ id: variant._id, name: variant.name, price: variant.price, ...(variant.image ? { image: variant.image } : {}), available: variant.available })),
    })),
  };
  return { dto, products: new Map(eligible.map((product) => [product._id, product])) };
}

/** Canonical, whole-piece lines. Duplicates are combined before quota/pricing and cannot bypass the 99-unit cap. */
export function canonicalKioskLines(lines: readonly KioskQuoteLineInput[]): KioskQuoteLineInput[] {
  const grouped = new Map<string, KioskQuoteLineInput>();
  for (const line of lines) {
    const productId = String(line.productId || "").trim();
    const variantId = line.variantId ? String(line.variantId).trim() : undefined;
    const qty = Number(line.qty);
    if (!productId || !Number.isInteger(qty) || qty < 1) throw new ValidationError("Every kiosk quantity must be a whole number");
    const key = `${productId}:${variantId ?? ""}`;
    const previous = grouped.get(key);
    grouped.set(key, { productId, ...(variantId ? { variantId } : {}), qty: (previous?.qty ?? 0) + qty });
  }
  const canonical = [...grouped.values()].sort((a, b) => `${a.productId}:${a.variantId ?? ""}`.localeCompare(`${b.productId}:${b.variantId ?? ""}`));
  if (canonical.length === 0 || canonical.length > 50 || canonical.some((line) => line.qty > 99)) {
    throw new ValidationError("A kiosk order may contain at most 50 lines and 99 of each item");
  }
  return canonical;
}

/** Reject forged, hidden, cross-branch, weighted and unavailable catalogue inputs before pricing. */
export async function resolveKioskLines(device: KioskDeviceDto, lines: readonly KioskQuoteLineInput[]): Promise<{ lines: KioskQuoteLineInput[]; catalog: KioskCatalogSelection }> {
  const canonical = canonicalKioskLines(lines);
  const catalog = await kioskCatalogFor(device);
  for (const line of canonical) {
    const product = catalog.products.get(line.productId);
    if (!product) throw new NotFoundError("Kiosk product");
    if (product.variants.length > 0) {
      if (!line.variantId) throw new ValidationError("Choose a product variant");
      const variant = product.variants.find((candidate) => candidate._id === line.variantId);
      if (!variant) throw new NotFoundError("Kiosk product variant");
      if (!variant.available) throw new ConflictError("This product is no longer available");
    } else if (line.variantId) {
      throw new ValidationError("This product has no variants");
    } else if (!product.available) {
      throw new ConflictError("This product is no longer available");
    }
  }
  return { lines: canonical, catalog };
}
