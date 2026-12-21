import "server-only";

import { ValidationError } from "@/lib/api/errors";
import { isValidQuantity } from "@/lib/catalog/unit-rules";
import { kindFitsInCombo } from "@/lib/products/product-kinds";
import { readSellableItems, type SellableItem } from "@/lib/products/product-read";
import { loadProducts, type ProductComboRecord } from "@/lib/products/product-record";
import { priceCombo, type ComboPriceMode, type ComboPricing } from "@/lib/sales/combo-pricing";
import type { SaleLineDiscount } from "@/lib/tax/sale-totals";
import type { TaxTables } from "@/lib/tax/tax-data";

/**
 * Selling a combo as its parts (docs/COMBO_PLAN.md §4.4): the cart names the
 * combo and how many; the server reads the combo's items and its parts'
 * prices at the branch, never the till's, and turns each item into an
 * ordinary sale line. Each part's line keeps its own list price; its share
 * of the combo's saving, and of any discount given on top, sits on it as an
 * amount off (`source: "combo"`, lib/sales/combo-pricing.ts). Tax, stock,
 * cost, batches, loyalty and the journal then treat the parts as they treat
 * any line, which is why none of them knows about combos.
 *
 * Checked here: the combo still has items; whole combos only; no price typed
 * over it (P7); each part still sold, at this branch (an offline sale already
 * happened, so it stands there as any line does), of a kind a combo may
 * hold, in a quantity its unit can say. A combo carries no customer group
 * price (P6): its parts are priced at the branch's list price.
 *
 * Who may discount a combo (P12) is createSale's question; this only prices
 * the discount it is handed.
 */

/** A cart line as this reads it: the item it names, read at the branch, and what the cart asked of it. */
export interface ComboCartLine {
  item: SellableItem;
  qty: number;
  /** A typed price: refused on a combo. */
  price?: number | null;
  /** A discount on top of the combo's price (`pos.combo_discount`). */
  lineDiscount?: { type: "percent" | "amount"; value: number } | null;
  /** The items the till sold the combo as (P14): compared with today's, never priced from. */
  sentItems?: ReadonlyArray<{ productId: string; variantId?: string | null; qty: number }> | null;
}

/** One part of a combo, as a sale line. */
export interface ComboPartSale {
  item: SellableItem;
  /** Units sold: one combo's × the combos. */
  qty: number;
  /** Units in one combo. */
  qtyEach: number;
  /** The part's list price per unit at the branch: the line's `unit_price` before tax is taken out. */
  price: number;
  /** Its share of the saving plus `extra`, its share of a discount on top; null when nothing comes off. */
  lineDiscount: SaleLineDiscount | null;
}

/** A combo on the cart, priced and broken into its parts. */
export interface ComboSale {
  /** The cart line it was rung up as. */
  cartIndex: number;
  item: SellableItem;
  /** Whole combos. */
  qty: number;
  priceMode: ComboPriceMode;
  percentOff?: number;
  pricing: ComboPricing;
  /** One combo's price as taken, before any discount on top. */
  unitPrice: number;
  parts: ComboPartSale[];
  /** P14: the till sent other items than the combo holds now (it changed while the till was offline). */
  recipeChanged: boolean;
}

const round6 = (value: number) => Math.round(value * 1e6) / 1e6;
const itemRow = (item: { productId: string; variantId?: string | null; qty: number }) =>
  `${String(item.productId).toLowerCase()}:${item.variantId ? String(item.variantId).toLowerCase() : ""}:${round6(Number(item.qty))}`;

function sameItems(sent: NonNullable<ComboCartLine["sentItems"]>, recipe: ProductComboRecord): boolean {
  const asked = sent.map(itemRow).sort();
  const held = recipe.items.map(itemRow).sort();
  return asked.length === held.length && asked.every((row, index) => row === held[index]);
}

/**
 * The cart's combos, by cart index, each priced and broken into its parts.
 * Lines that are not combos are not in the map. A cart without a combo reads
 * nothing more.
 */
export async function expandComboLines(
  lines: readonly ComboCartLine[],
  /** `takenEarlier`: the lines are an order's (a restaurant tab), each combo at its price as taken (`price`). */
  options: { locationId: string; tables?: TaxTables; currency: string; offlineReplay: boolean; takenEarlier?: boolean },
): Promise<Map<number, ComboSale>> {
  const out = new Map<number, ComboSale>();
  const comboAt = lines.flatMap((line, index) => (line.item.kind === "combo" ? [index] : []));
  if (comboAt.length === 0) return out;

  const records = new Map((await loadProducts([...new Set(comboAt.map((index) => lines[index]!.item.productId))])).map((record) => [record._id, record]));
  const recipes = comboAt.map((index) => {
    const { item } = lines[index]!;
    const recipe = records.get(item.productId)?.combo;
    if (!recipe || recipe.items.length === 0) throw new ValidationError(`${item.name} holds no items to sell`);
    return recipe;
  });
  // Every combo's parts in one read, at the branch: its prices and its tax groups.
  const partRequests = recipes.flatMap((recipe) => recipe.items.map((part) => ({ productId: part.productId, variantId: part.variantId })));
  const partItems = await readSellableItems(partRequests, { locationId: options.locationId, tables: options.tables });

  let next = 0;
  comboAt.forEach((cartIndex, position) => {
    const line = lines[cartIndex]!;
    const { item } = line;
    const recipe = recipes[position]!;
    const parts = recipe.items.map((part) => ({ part, item: partItems[next++]! }));

    if (!Number.isInteger(line.qty) || line.qty <= 0) throw new ValidationError(`${item.name}: the quantity must be a positive whole number`);
    for (const { item: partItem } of parts) {
      if (!kindFitsInCombo(partItem.kind)) throw new ValidationError(`${item.name} cannot hold ${partItem.name}`);
      if (partItem.status !== "active") {
        throw new ValidationError(
          options.takenEarlier
            ? `${item.name}: ${partItem.name} is no longer sold since the combo was added: void it, then pay the rest`
            : `${item.name}: ${partItem.name} is no longer sold`,
        );
      }
      // Offline as online: a queued sale with a part off this branch's list goes to the till's review list.
      if (partItem.soldHere === false) throw new ValidationError(`${item.name}: ${partItem.name} is not sold at this branch`);
    }

    const pricing = priceCombo({
      mode: recipe.priceMode,
      price: item.price,
      percentOff: recipe.percentOff ?? 0,
      qty: line.qty,
      parts: parts.map(({ part, item: partItem }) => ({ unitPrice: partItem.price, qtyEach: part.qty })),
      currency: options.currency,
      extraDiscount: line.lineDiscount && line.lineDiscount.value > 0 ? line.lineDiscount : null,
    });
    const unitPrice = round6(pricing.total / line.qty);
    if (line.price !== undefined && line.price !== null && Math.abs(Number(line.price) - unitPrice) > 0.000001) {
      throw new ValidationError(
        options.takenEarlier
          ? `${item.name}: the combo's price changed since it was added: void it and add it again`
          : `${item.name}: a combo sells at its own price`,
      );
    }

    out.set(cartIndex, {
      cartIndex,
      item,
      qty: line.qty,
      priceMode: recipe.priceMode,
      ...(recipe.priceMode === "percent_off" && recipe.percentOff !== undefined ? { percentOff: recipe.percentOff } : {}),
      pricing,
      unitPrice,
      parts: parts.map(({ part, item: partItem }, index) => {
        const priced = pricing.parts[index]!;
        if (!isValidQuantity(priced.qty, partItem.unit.decimals)) {
          throw new ValidationError(`${item.name}: ${partItem.name} cannot be sold in ${priced.qty} ${partItem.unit.symbol}`);
        }
        const off = round6(priced.saving + priced.extra);
        return {
          item: partItem,
          qty: priced.qty,
          qtyEach: part.qty,
          price: partItem.price,
          lineDiscount: off > 0 ? { type: "amount", value: off, source: "combo", ...(priced.extra > 0 ? { extra: priced.extra } : {}) } : null,
        };
      }),
      recipeChanged: Boolean(line.sentItems && line.sentItems.length > 0 && !sameItems(line.sentItems, recipe)),
    });
  });
  return out;
}

/** "Family Pack: Meat 3 kg left": a shortage on a combo's part, named by the combo it was sold in. */
export function comboShortageText(combo: Pick<ComboSale, "item">, part: Pick<SellableItem, "name" | "unit">, available: number): string {
  return `${combo.item.name}: ${part.name} ${round6(Math.max(0, available))} ${part.unit.symbol} left`;
}
