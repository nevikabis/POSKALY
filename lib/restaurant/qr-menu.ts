import "server-only";

import { inArray } from "drizzle-orm";
import { db } from "@/lib/pg/client";
import { products } from "@/lib/pg/schema";
import { ApiError, NotFoundError, ValidationError } from "@/lib/api/errors";
import { listPOSProducts } from "@/lib/pos/list-products";
import type { POSProduct } from "@/lib/pos/pos-types";
import { isProductAvailable } from "@/lib/products/stock-policy";
import { withTillOversellPolicy, type PosSettings } from "@/lib/settings/sections/pos";
import { normalizeRestaurantSettings, type QrOrderIntake } from "@/lib/settings/sections/restaurant";
import { getSettingsLean } from "@/lib/settings/settings-store";
import { modifierGroupsOfProducts, type ModifierGroupView } from "./modifiers";
import { QR_LIMITS, type QrUnavailableReason } from "./qr-values";
import { soldOutAmong } from "./sold-out";

/**
 * CG-34 (D-468): a table's QR menu, what a guest may order there: the branch's catalogue as the till lists it, each item
 * at the price the till shows, its photo, its options (modifiers) and whether it can be ordered now. An item the kitchen
 * marked sold out or out of stock is shown as such (greyed), and refused when ordered.
 *
 * What a guest never orders is left out, as at the kiosk: a gift card, an item sold by weight or measure, a combo with
 * such a part, and an item hidden from self-ordering (the product's "Hide on kiosk", which the QR menu follows too). No
 * stock count, cost or anything else of the business is in it. Posify has no menu windows or channel switch-offs.
 */

export interface QrMenuOption {
  id: string;
  name: string;
  priceDelta: number;
  isDefault: boolean;
}

export interface QrMenuGroup {
  id: string;
  name: string;
  minSelect: number;
  maxSelect: number | null;
  options: QrMenuOption[];
}

export interface QrMenuVariant {
  id: string;
  name: string;
  price: number;
  image: string | null;
  available: boolean;
  unavailable: QrUnavailableReason | null;
}

export interface QrMenuProduct {
  id: string;
  name: string;
  categoryId: string | null;
  image: string | null;
  description: string | null;
  price: number;
  available: boolean;
  unavailable: QrUnavailableReason | null;
  combo: boolean;
  allergens: string[];
  allergenNote: string | null;
  dietary: string[];
  modifierGroups: QrMenuGroup[];
  variants: QrMenuVariant[];
}

export interface QrMenu {
  currency: string;
  /** The prices include tax (else tax is added to the bill), as Settings → General says. */
  pricesIncludeTax: boolean;
  /** Settings → Restaurant's `qrOrders`: whether a person confirms an order first. */
  intake: QrOrderIntake;
  categories: Array<{ id: string; name: string; image: string | null }>;
  products: QrMenuProduct[];
}

/** The QR menu read once: the guest's view, and the products by id for an order's check. */
export interface QrMenuSelection {
  menu: QrMenu;
  byId: Map<string, QrMenuProduct>;
}

/** A combo is offered when it can be made: every part sold whole, and in stock as the till's policy reads it. */
function inStock(product: POSProduct, pos: Pick<PosSettings, "oversellPolicy">): boolean {
  if (product.combo) {
    const parts = product.combo.items;
    return parts.length > 0 && parts.every((part) => part.sellable && part.unit.decimals === 0 && part.kind !== "gift_card" && isProductAvailable(withTillOversellPolicy(pos, part), part.stock));
  }
  if (product.variants.length > 0) return product.variants.some((variant) => isProductAvailable(withTillOversellPolicy(pos, product), variant.stock));
  return isProductAvailable(withTillOversellPolicy(pos, product), product.stock);
}

/** The branch's QR menu now. */
export async function qrMenuAt(locationId: string, options: { now?: Date } = {}): Promise<QrMenuSelection> {
  const now = options.now ?? new Date();
  const [settings, listed] = await Promise.all([getSettingsLean(), listPOSProducts({ locationId, stockStatus: "all", includeCategories: true, limit: 500 })]);
  const ids = listed.products.map((product) => product._id);
  const catalogue = ids.length ? await db.select({ id: products._id, description: products.description, hideOnKiosk: products.hideOnKiosk }).from(products).where(inArray(products._id, ids)) : [];
  const hidden = new Set(catalogue.filter((row) => row.hideOnKiosk === true).map((row) => row.id));
  const descriptionOf = new Map(catalogue.map((row) => [row.id, row.description?.trim() || null]));
  const offered = listed.products.filter(
    (product) =>
      !hidden.has(product._id) &&
      product.kind !== "gift_card" &&
      product.unit.decimals === 0 &&
      (!product.combo || product.combo.items.every((part) => part.unit.decimals === 0 && part.kind !== "gift_card" && part.sellable)),
  );
  const soldOut = await soldOutAmong(locationId, offered.flatMap((product) => [{ productId: product._id }, ...product.variants.map((variant) => ({ productId: product._id, variantId: variant._id }))]), { now });
  const soldOutWhole = new Set(soldOut.filter((hit) => hit.variantId === null).map((hit) => hit.productId));
  const soldOutVariants = new Set(soldOut.filter((hit) => hit.variantId !== null).map((hit) => hit.variantId!));
  const groupsOf: Map<string, ModifierGroupView[]> = await modifierGroupsOfProducts(offered.filter((product) => !product.combo).map((product) => product._id));
  const pos = settings.pos;

  const menuProducts = offered.map((product): QrMenuProduct => {
    const whole: QrUnavailableReason | null = soldOutWhole.has(product._id) ? "sold_out" : null;
    const variants = product.variants.map((variant): QrMenuVariant => {
      const reason: QrUnavailableReason | null = whole ?? (soldOutVariants.has(variant._id) ? "sold_out" : isProductAvailable(withTillOversellPolicy(pos, product), variant.stock) ? null : "out_of_stock");
      return { id: variant._id, name: variant.name, price: variant.price, image: variant.image ?? null, available: reason === null, unavailable: reason };
    });
    let unavailable: QrUnavailableReason | null = whole;
    if (!unavailable && variants.length > 0 && !variants.some((variant) => variant.available)) unavailable = variants.some((variant) => variant.unavailable === "sold_out") ? "sold_out" : "out_of_stock";
    if (!unavailable && variants.length === 0 && !inStock(product, pos)) unavailable = "out_of_stock";
    return {
      id: product._id,
      name: product.name,
      categoryId: product.categoryId,
      image: product.images[0] ?? null,
      description: descriptionOf.get(product._id) ?? null,
      price: variants.length > 0 ? Math.min(...variants.map((variant) => variant.price)) : product.price,
      available: unavailable === null,
      unavailable,
      combo: Boolean(product.combo),
      allergens: product.allergens ?? [],
      allergenNote: product.allergenNote ?? null,
      dietary: product.dietary ?? [],
      modifierGroups: product.combo
        ? []
        : (groupsOf.get(product._id) ?? [])
            .filter((group) => group.isActive)
            .map((group) => ({
              id: group.id,
              name: group.name,
              minSelect: group.minSelect,
              maxSelect: group.maxSelect,
              options: group.options.filter((option) => option.isActive).map((option) => ({ id: option.id, name: option.name, priceDelta: option.priceDelta, isDefault: option.isDefault })),
            })),
      variants,
    };
  });
  const inUse = new Set(menuProducts.map((product) => product.categoryId).filter((id): id is string => Boolean(id)));
  return {
    menu: {
      currency: String(settings.general?.defaultCurrency || "USD").toUpperCase(),
      pricesIncludeTax: settings.general?.pricesIncludeTax === true,
      intake: normalizeRestaurantSettings(settings.restaurant).qrOrders,
      categories: (listed.categories ?? []).filter((category) => inUse.has(category._id)).map((category) => ({ id: category._id, name: category.name, image: category.image ?? null })),
      products: menuProducts,
    },
    byId: new Map(menuProducts.map((product) => [product.id, product])),
  };
}

/** A line a guest asks for. */
export interface QrLineInput {
  productId: string;
  variantId?: string | null;
  qty: number;
  modifiers?: ReadonlyArray<{ optionId: string }> | null;
  note?: string | null;
}

/** A line as checked: ids lower case, options sorted and once each, the note trimmed (null for none). */
export interface QrCanonicalLine {
  productId: string;
  variantId: string | null;
  qty: number;
  modifiers: Array<{ optionId: string }>;
  note: string | null;
}

const ID = /^[0-9a-f]{24}$/;

/**
 * The order's lines checked and merged, in the order the guest added them: each line's options sorted, the same item
 * with the same options and note one line. A guest's order holds whole quantities only, within the limits.
 */
export function canonicalQrLines(lines: readonly QrLineInput[]): QrCanonicalLine[] {
  if (!Array.isArray(lines) || lines.length === 0) throw new ValidationError({ lines: ["Add something to the order"] });
  const merged = new Map<string, QrCanonicalLine>();
  for (const line of lines) {
    const productId = String(line?.productId ?? "").trim().toLowerCase();
    const variantId = line?.variantId ? String(line.variantId).trim().toLowerCase() : null;
    if (!ID.test(productId) || (variantId !== null && !ID.test(variantId))) throw new ValidationError({ lines: ["An item on the order is not on the menu"] });
    const qty = Number(line?.qty);
    if (!Number.isInteger(qty) || qty < 1 || qty > QR_LIMITS.qtyPerLine) throw new ValidationError({ lines: [`Order 1 to ${QR_LIMITS.qtyPerLine} of an item`] });
    const asked: ReadonlyArray<{ optionId: string }> = Array.isArray(line?.modifiers) ? line.modifiers : [];
    const optionIds = asked.map((choice) => String(choice?.optionId ?? "").trim().toLowerCase());
    if (optionIds.some((id) => !ID.test(id))) throw new ValidationError({ lines: ["An option chosen is not on the menu"] });
    if (new Set(optionIds).size !== optionIds.length) throw new ValidationError({ lines: ["An option is chosen twice"] });
    const note = typeof line?.note === "string" && line.note.trim() ? line.note.trim().slice(0, QR_LIMITS.lineNote) : null;
    const modifiers = [...optionIds].sort().map((optionId) => ({ optionId }));
    const key = JSON.stringify([productId, variantId, modifiers.map((choice) => choice.optionId), note]);
    const previous = merged.get(key);
    merged.set(key, { productId, variantId, qty: (previous?.qty ?? 0) + qty, modifiers, note });
  }
  const canonical = [...merged.values()];
  if (canonical.length > QR_LIMITS.linesPerOrder) throw new ValidationError({ lines: [`An order holds at most ${QR_LIMITS.linesPerOrder} items`] });
  if (canonical.some((line) => line.qty > QR_LIMITS.qtyPerLine)) throw new ValidationError({ lines: [`Order 1 to ${QR_LIMITS.qtyPerLine} of an item`] });
  return canonical;
}

/**
 * Refuses a line the menu does not offer now: an item not on it (404), sold out or out of stock (409, the items named);
 * a variant asked of an item without them, or none of one with them (400).
 */
export function assertOnQrMenu(selection: QrMenuSelection, lines: readonly QrCanonicalLine[]): void {
  const gone: Array<{ productId: string; variantId: string | null; name: string; reason: QrUnavailableReason }> = [];
  for (const line of lines) {
    const product = selection.byId.get(line.productId);
    if (!product) throw new NotFoundError("Menu item");
    if (product.variants.length > 0 && !line.variantId) throw new ValidationError({ lines: [`${product.name}: choose one`] });
    if (product.variants.length === 0 && line.variantId) throw new ValidationError({ lines: [`${product.name} has no choices`] });
    const variant = line.variantId ? product.variants.find((candidate) => candidate.id === line.variantId) : null;
    if (line.variantId && !variant) throw new NotFoundError("Menu item");
    if (product.combo && line.modifiers.length > 0) throw new ValidationError({ lines: [`${product.name} takes no options`] });
    const reason = variant ? variant.unavailable : product.unavailable;
    if (reason) gone.push({ productId: product.id, variantId: variant?.id ?? null, name: variant ? `${product.name} (${variant.name})` : product.name, reason });
  }
  if (gone.length > 0) {
    const error = new ApiError(`${gone.map((item) => item.name).join(", ")} ${gone.length === 1 ? "is" : "are"} not available now`, 409, "QR_ITEM_UNAVAILABLE");
    error.details = { items: gone };
    throw error;
  }
}
