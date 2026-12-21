import { isValidQuantity } from "@/lib/catalog/unit-rules";
import { quantizeToCurrency } from "@/lib/intl/money";
import { kindFitsInCombo, type ProductKind, type ProductStatus } from "@/lib/products/product-kinds";
import { COMBO_PERCENT_PLACES, comboListTotal, type ComboPriceMode } from "@/lib/sales/combo-pricing";

/**
 * What a combo must be to be saved (docs/COMBO_PLAN.md §6 Phase 1 item 4):
 *
 * - P2: its parts are goods or services, never a gift card, another combo or
 *   itself; a product with variants is held by one of them, one without by
 *   none; each quantity fits the part's unit (2.5 kg yes, 2.5 pieces no).
 * - P3: at least 2 units in all: two items, or 2 or more of one ("3 soaps").
 * - An item once: 2 bottles of one oil are one line of 2.
 * - At least one part with a price above 0, so the price has something to
 *   be shared over.
 * - P5: a fixed price above 0 and never above the parts bought separately; a
 *   percent off more than 0 and less than 100.
 * - A part newly put in may not be archived (one already in that is archived
 *   later stops the combo selling instead: P11).
 *
 * Pure and runtime-free: the product service reads the parts and asks this;
 * the messages are the API's, with paths into the request
 * (`combo.items.1.qty`).
 */

/** The most items one combo holds. */
export const MAX_COMBO_ITEMS = 50;
/** The most of one part one combo holds. */
export const MAX_COMBO_PART_QTY = 100_000;

export interface ComboItemInput {
  productId: string;
  variantId?: string | null;
  qty: number;
}

export interface ComboInput {
  priceMode: ComboPriceMode;
  percentOff?: number | null;
  items: ComboItemInput[];
}

/** What the service read about one product a combo names. */
export interface ComboPartFacts {
  productId: string;
  name: string;
  kind: ProductKind;
  status: ProductStatus;
  price: number;
  unitDecimals: number;
  variants: ReadonlyArray<{ _id: string; name: string; price: number }>;
}

/** An item's key: its product and variant. */
export function comboItemKey(item: { productId: string; variantId?: string | null }): string {
  return `${String(item.productId).toLowerCase()}:${item.variantId ? String(item.variantId).toLowerCase() : ""}`;
}

/** The list price of one unit of an item, or null when the product or variant is not known. */
export function comboItemPrice(item: ComboItemInput, parts: ReadonlyMap<string, ComboPartFacts>): number | null {
  const part = parts.get(String(item.productId).toLowerCase());
  if (!part) return null;
  if (!item.variantId) return part.variants.length > 0 ? null : part.price;
  const variant = part.variants.find((entry) => entry._id === String(item.variantId).toLowerCase());
  return variant ? variant.price : null;
}

/** The items bought separately at their list prices, one combo's worth. */
export function comboItemsListTotal(items: readonly ComboItemInput[], parts: ReadonlyMap<string, ComboPartFacts>, currency: string): number {
  return comboListTotal(
    items.map((item) => ({ unitPrice: comboItemPrice(item, parts) ?? 0, qtyEach: Number(item.qty) || 0 })),
    1,
    currency,
  );
}

function placesOf(value: number): number {
  const text = String(value);
  if (text.includes("e-")) return Number(text.split("e-")[1]);
  return text.includes(".") ? text.split(".")[1]!.length : 0;
}

/**
 * What a combo breaks, path → message, in the order found: the items, then
 * the price. `checkPrice` false skips P5 against today's prices (an edit
 * that leaves the price and the items alone: parts that got cheaper since
 * make the combo sell at their total, they do not stop the edit).
 */
export function comboValidationErrors(input: {
  /** The combo's own id, once it has one. */
  comboId?: string | null;
  /** The fixed price of one combo (`fixed`). */
  price: number;
  combo: ComboInput;
  parts: ReadonlyMap<string, ComboPartFacts>;
  currency: string;
  checkPrice?: boolean;
  /** Item keys the combo held before this save: an archived one may stay. */
  heldBefore?: ReadonlySet<string>;
}): Array<[string, string]> {
  const { combo, parts, currency } = input;
  const errors: Array<[string, string]> = [];
  const items = Array.isArray(combo.items) ? combo.items : [];

  if (items.length > MAX_COMBO_ITEMS) errors.push(["combo.items", `A combo holds at most ${MAX_COMBO_ITEMS} items`]);
  const units = items.reduce((sum, item) => sum + (Number(item.qty) > 0 ? Number(item.qty) : 0), 0);
  if (items.length < 2 && !(items.length === 1 && units >= 2)) {
    errors.push(["combo.items", "A combo holds at least 2 units: two items, or 2 or more of one"]);
  }

  const seen = new Set<string>();
  items.forEach((item, index) => {
    const path = `combo.items.${index}`;
    const key = comboItemKey(item);
    if (seen.has(key)) {
      errors.push([`${path}.productId`, "This item is in the combo twice: give it one line with the whole quantity"]);
      return;
    }
    seen.add(key);
    const productId = String(item.productId).toLowerCase();
    if (input.comboId && productId === String(input.comboId).toLowerCase()) {
      errors.push([`${path}.productId`, "A combo cannot hold itself"]);
      return;
    }
    const part = parts.get(productId);
    if (!part) {
      errors.push([`${path}.productId`, "That product no longer exists"]);
      return;
    }
    if (!kindFitsInCombo(part.kind)) {
      errors.push([
        `${path}.productId`,
        part.kind === "gift_card" ? "A gift card cannot go in a combo" : part.kind === "combo" ? "A combo cannot hold another combo" : "This product cannot go in a combo",
      ]);
      return;
    }
    if (part.status === "archived" && !input.heldBefore?.has(key)) {
      errors.push([`${path}.productId`, `${part.name} is archived: bring it back before putting it in a combo`]);
      return;
    }
    if (part.variants.length > 0 && !item.variantId) {
      errors.push([`${path}.variantId`, `Choose a variant of ${part.name}`]);
      return;
    }
    if (part.variants.length === 0 && item.variantId) {
      errors.push([`${path}.variantId`, `${part.name} has no variants`]);
      return;
    }
    if (item.variantId && !part.variants.some((variant) => variant._id === String(item.variantId).toLowerCase())) {
      errors.push([`${path}.variantId`, "Not a variant of this product"]);
      return;
    }
    if (!isValidQuantity(item.qty, part.unitDecimals) || Number(item.qty) > MAX_COMBO_PART_QTY) {
      errors.push([
        `${path}.qty`,
        part.unitDecimals > 0
          ? `${part.name}: the quantity must be above 0 and fit ${part.unitDecimals} decimals`
          : `${part.name}: the quantity must be a positive whole number`,
      ]);
    }
  });
  if (errors.length > 0) return errors;

  const prices = items.map((item) => comboItemPrice(item, parts) ?? 0);
  if (!prices.some((price) => price > 0)) {
    errors.push(["combo.items", "At least one item in the combo needs a price above 0"]);
    return errors;
  }

  if (combo.priceMode === "percent_off") {
    const percent = Number(combo.percentOff);
    if (!Number.isFinite(percent) || percent <= 0 || percent >= 100) {
      errors.push(["combo.percentOff", "Enter a percent off above 0 and below 100"]);
    } else if (placesOf(percent) > COMBO_PERCENT_PLACES) {
      errors.push(["combo.percentOff", `A percent off takes at most ${COMBO_PERCENT_PLACES} decimals`]);
    }
  } else if (input.checkPrice !== false) {
    const price = quantizeToCurrency(Number(input.price) || 0, currency);
    const separately = comboItemsListTotal(items, parts, currency);
    if (!(price > 0)) errors.push(["price", "Enter the combo's price"]);
    else if (price > separately) {
      errors.push(["price", `The combo's price (${price}) is more than its items bought separately (${separately}): a combo never costs the customer more`]);
    }
  }
  return errors;
}
