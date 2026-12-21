import { COMBO_PRICE_MODES, type ComboPriceMode } from "@/lib/sales/combo-pricing";
import type { ComboSale } from "@/lib/sales/combo-lines";

/**
 * A combo on a tab (Posmic RST12A, RG-14, D-349): when a combo line is taken, the server writes the combo as it then
 * stands on the line, never from a request: its parts (`extensions.comboParts`: product, variant, units in one combo,
 * list price, share of one combo's price, whether its stock is kept) and how one combo was priced
 * (`extensions.comboPricing`). The tab's send reads these (each part to its own stations, "Combo › Part"), so a combo
 * changed meanwhile changes no ticket.
 *
 * The line's own price is one combo's as taken (`priceSource` "combo"). This app's sale sells a combo as it stands at the
 * sale (docs/COMBO_PLAN.md P14, lib/sales/combo-lines.ts): paying the tab hands the taken price over, and a combo whose
 * price changed since it was taken is refused rather than charged otherwise (lib/sales/sale-drafts.ts
 * `draftSaleLines`). Posmic sells the stored parts instead; that needs createSale to sell a combo from them, not in v1.1.
 */

/** The `priceSource` of a combo line the restaurant priced from its parts. */
export const COMBO_PRICE_SOURCE = "combo";

/** A part of a combo as a tab's line stores it. */
export interface OrderedComboPart {
  productId: string;
  variantId: string | null;
  name: string;
  /** Units of this part in one combo. */
  qtyEach: number;
  /** The part's list price per unit when the combo was taken. */
  unitPrice: number;
  /** Its share of one combo's price when taken. */
  share: number;
  tracksStock: boolean;
}

/** A combo as a tab's line stores it: how one was priced and its parts. */
export interface OrderedCombo {
  priceMode: ComboPriceMode;
  price: number | null;
  percentOff: number | null;
  parts: OrderedComboPart[];
}

const ID = /^[0-9a-f]{24}$/;
const round6 = (value: number) => Math.round(value * 1e6) / 1e6;
const finite = (value: unknown): value is number => typeof value === "number" && Number.isFinite(value);

/** The extensions a combo line is written with: its parts and pricing as the combo stands now (`expandComboLines`'s answer). */
export function comboLineExtensions(combo: ComboSale): Record<string, unknown> {
  const parts: OrderedComboPart[] = combo.parts.map((part, index) => ({
    productId: part.item.productId,
    variantId: part.item.variantId ?? null,
    name: part.item.name,
    qtyEach: part.qtyEach,
    unitPrice: part.price,
    share: round6((combo.pricing.parts[index]?.net ?? 0) / combo.qty),
    tracksStock: part.item.tracksStock === true,
  }));
  return {
    priceSource: COMBO_PRICE_SOURCE,
    comboParts: parts,
    comboPricing: {
      priceMode: combo.priceMode,
      price: combo.priceMode === "fixed" ? combo.item.price : null,
      percentOff: combo.priceMode === "percent_off" ? (combo.percentOff ?? 0) : null,
    },
  };
}

function partOf(value: unknown): OrderedComboPart | null {
  if (!value || typeof value !== "object") return null;
  const part = value as Record<string, unknown>;
  const productId = typeof part.productId === "string" ? part.productId : "";
  const variantId = part.variantId === null || part.variantId === undefined ? null : typeof part.variantId === "string" ? part.variantId : "";
  if (!ID.test(productId) || (variantId !== null && !ID.test(variantId))) return null;
  if (typeof part.name !== "string" || !finite(part.qtyEach) || part.qtyEach <= 0 || !finite(part.unitPrice) || part.unitPrice < 0) return null;
  return {
    productId,
    variantId,
    name: part.name,
    qtyEach: part.qtyEach,
    unitPrice: part.unitPrice,
    share: finite(part.share) && part.share >= 0 ? part.share : 0,
    tracksStock: part.tracksStock === true,
  };
}

/** A tab line's stored combo, or null when it has none (not a combo) or it does not read. */
export function orderedComboOf(extensions: Record<string, unknown> | null | undefined): OrderedCombo | null {
  const parts = extensions?.comboParts;
  const pricing = extensions?.comboPricing as Record<string, unknown> | undefined;
  if (!Array.isArray(parts) || parts.length === 0 || !pricing || typeof pricing !== "object") return null;
  const read = parts.map(partOf);
  if (read.some((part) => part === null)) return null;
  const priceMode = pricing.priceMode as ComboPriceMode;
  if (!COMBO_PRICE_MODES.includes(priceMode)) return null;
  const price = finite(pricing.price) && pricing.price >= 0 ? pricing.price : null;
  const percentOff = finite(pricing.percentOff) && pricing.percentOff >= 0 && pricing.percentOff < 100 ? pricing.percentOff : null;
  if (priceMode === "fixed" ? price === null : percentOff === null) return null;
  return { priceMode, price: priceMode === "fixed" ? price : null, percentOff: priceMode === "percent_off" ? percentOff : null, parts: read as OrderedComboPart[] };
}

/** What a line sends the kitchen: its product, or a stored combo's parts (each routed by its own category). */
export function kitchenProductIdsOf(line: { productId: string; extensions?: Record<string, unknown> | null }): string[] {
  const combo = orderedComboOf(line.extensions);
  return combo ? [...new Set(combo.parts.map((part) => part.productId))] : [line.productId];
}

/** A stored combo's parts as the kitchen gets them for `qty` combos: "Family Combo › Burger", units for the whole quantity. */
export function comboKitchenItems(comboName: string, combo: OrderedCombo, qty: number): Array<{ productId: string; name: string; qty: number }> {
  return combo.parts.map((part) => ({ productId: part.productId, name: comboPartName(comboName, part.name), qty: round6(part.qtyEach * qty) }));
}

/** "Family Combo › Burger": a part's name on a kitchen ticket. */
export function comboPartName(comboName: string, partName: string): string {
  return `${comboName} › ${partName}`;
}
