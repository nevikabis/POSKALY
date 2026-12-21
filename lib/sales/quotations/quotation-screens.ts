import { customerPriceOf, type CustomerPricing, type ItemGroupPrice } from "@/lib/customers/group-pricing";
import { comboPartsLine } from "@/lib/pos/combo-cart";
import type { POSPack, POSProduct, POSVariant } from "@/lib/pos/pos-types";
import { packLinePrices, packsOf } from "@/lib/pack-units/pack-cart";
import type { QuotationLineRecord } from "./quotation-types";

/**
 * What the quotation screens (docs/QUOTATION_PLAN.md §4.7) work out on their
 * own: the list's "ends soon" chip, the form's lines and the body it saves,
 * and the detail page's "quoted vs sold". Client-safe and pure; the server
 * prices every line again on save (sale-pricing.ts), so nothing here is a price
 * anyone is charged.
 */

/** The list's amber chip: an open quotation whose last day is at most this many days away. */
export const QUOTATION_ENDS_SOON_DAYS = 3;

/** `daysLeft` as the list row has it (null once it is not open or has expired). */
export function quotationEndsSoon(daysLeft: number | null): boolean {
  return daysLeft !== null && daysLeft >= 0 && daysLeft <= QUOTATION_ENDS_SOON_DAYS;
}

// ---------------------------------------------------------------------------
// The form's lines
// ---------------------------------------------------------------------------

export interface QuotationFormDiscount {
  type: "percent" | "amount";
  value: number;
}

/** One line on the quotation form, in the shape of the back-office sale form's (backoffice-sale-form.tsx). */
export interface QuotationFormLine {
  /** product id, or `product-variant`. */
  id: string;
  productId: string;
  variantId?: string;
  name: string;
  kind?: string;
  /** What the form shows per unit: the catalogue's for the customer, or one typed over it. */
  price: number;
  /** The catalogue's price for the chosen customer (their group's); `price` differs only when typed over. */
  listPrice: number;
  /** The branch's price before the customer's group price. */
  shelfPrice?: number;
  groupPrices?: ItemGroupPrice[];
  qty: number;
  decimals: number;
  unit: string;
  /** A combo: what one holds, shown under its name; quoted at its own price. */
  combo?: { parts: string };
  /** P3, for information only: what the branch holds now (null: not counted, or a combo). */
  onHand: number | null;
  discount: QuotationFormDiscount | null;
  /** BT Wholesale QA (posmic D-804): quoted in this pack: `qty`, `price` and `listPrice` are the pack's; kept in base units. */
  pack?: { id: string; factor: number; price?: number | null };
  /** BT Wholesale QA (posmic D-804): the item's packs and its own unit and shelf price, for the line's unit picker. */
  packing?: { choices: POSPack[]; unit: { name: string; symbol: string; decimals: number }; shelfPrice: number };
}

const isCounted = (product: Pick<POSProduct, "trackStock" | "kind" | "combo">) => product.trackStock && product.kind === "stock" && !product.combo;

/** A product picked from the branch's catalogue, as a new line priced for the customer. */
export function quotationLineFromProduct(product: POSProduct, variant: POSVariant | undefined, pricing: CustomerPricing | null, currency: string): QuotationFormLine {
  const shelfPrice = variant ? variant.price : product.price;
  const groupPrices = variant ? variant.groupPrices : product.groupPrices;
  const price = customerPriceOf({ listPrice: shelfPrice, kind: product.kind, groupPrices, pricing, currency }).price;
  return {
    id: variant ? `${product._id}-${variant._id}` : product._id,
    productId: product._id,
    ...(variant ? { variantId: variant._id } : {}),
    name: variant ? `${product.name} · ${variant.name}` : product.name,
    kind: product.kind,
    price,
    listPrice: price,
    shelfPrice,
    ...(groupPrices?.length ? { groupPrices } : {}),
    qty: 1,
    // Whole combos only.
    decimals: product.combo ? 0 : product.unit.decimals,
    unit: product.unit.symbol,
    ...(product.combo ? { combo: { parts: comboPartsLine(product.combo.items) } } : {}),
    onHand: isCounted(product) ? (variant ? variant.stock : product.stock) : null,
    discount: null,
    ...(packsOf(product, variant).length ? { packing: { choices: packsOf(product, variant), unit: product.unit, shelfPrice } } : {}),
  };
}

/** BT Wholesale QA (posmic D-804): the line in another unit (a pack, or its own: null), at one of it, priced again for the customer. */
export function quotationLineInPack(line: QuotationFormLine, packUnitId: string | null, pricing: CustomerPricing | null, currency: string): QuotationFormLine {
  if (!line.packing) return line;
  const pack = packUnitId ? (line.packing.choices.find((choice) => choice.id === packUnitId) ?? null) : null;
  const prices = packLinePrices({ shelfPrice: line.packing.shelfPrice, kind: line.kind ?? "stock", groupPrices: line.groupPrices }, pack, pricing, currency);
  const { pack: _old, ...rest } = line;
  void _old;
  return {
    ...rest,
    qty: 1,
    price: prices.listPrice,
    listPrice: prices.listPrice,
    shelfPrice: prices.shelfPrice,
    decimals: pack ? pack.decimals : line.packing.unit.decimals,
    unit: pack ? pack.symbol : line.packing.unit.symbol,
    // What the branch holds, in the line's new unit (whole packs).
    onHand: line.onHand === null ? null : pack ? Math.floor((line.onHand * (line.pack?.factor ?? 1)) / pack.factor + 1e-9) : line.onHand * (line.pack?.factor ?? 1),
    ...(pack ? { pack: { id: pack.id, factor: pack.factor, ...(pack.price !== undefined ? { price: pack.price } : {}) } } : {}),
  };
}

/**
 * A saved quotation's lines back on the form, for an edit: each from today's
 * catalogue (so a change of customer reprices it as on a new one), the quoted
 * quantity and line discount kept, and a typed price kept as typed (`shelfPrices`:
 * the quoted price as the shelf marks it, quotation-convert.ts `quotedShelfPrice`).
 * A line whose product is no longer sold at the branch is left out.
 */
export function quotationFormLines(
  lines: ReadonlyArray<Pick<QuotationLineRecord, "productId" | "variantId" | "qty" | "priceSource" | "lineDiscount">>,
  products: readonly POSProduct[],
  shelfPrices: readonly number[],
  customer: CustomerPricing | null,
  currency: string,
): { lines: QuotationFormLine[]; missing: number } {
  const byId = new Map(products.map((product) => [product._id.toLowerCase(), product]));
  const result: QuotationFormLine[] = [];
  let missing = 0;
  lines.forEach((line, index) => {
    const product = byId.get(line.productId.toLowerCase());
    const variant = line.variantId ? product?.variants.find((row) => row._id.toLowerCase() === line.variantId!.toLowerCase()) : undefined;
    if (!product || (line.variantId && !variant)) {
      missing += 1;
      return;
    }
    const base = quotationLineFromProduct(product, variant, customer, currency);
    const typed = line.priceSource === "typed" && !product.combo;
    result.push({
      ...base,
      qty: line.qty,
      price: typed ? (shelfPrices[index] ?? base.price) : base.price,
      discount: line.lineDiscount ? { type: line.lineDiscount.type, value: line.lineDiscount.value } : null,
    });
  });
  return { lines: result, missing };
}

/** The lines as POST /api/sales/quote and the quotation routes read them: a price only when typed over. */
export function quotationLinesBody(lines: readonly QuotationFormLine[]) {
  return lines.map((line) => ({
    productId: line.productId,
    variantId: line.variantId ?? null,
    ...(line.pack ? { packUnitId: line.pack.id } : {}),
    qty: line.qty,
    price: line.price !== line.listPrice ? line.price : null,
    lineDiscount: line.discount && line.discount.value > 0 ? { type: line.discount.type, value: line.discount.value } : null,
  }));
}

/** Everything the form saves (POST /api/sales/quotations, PATCH …/{id}); the server prices it. */
export interface QuotationFormState {
  locationId: string;
  customerId: string | null;
  /** A walk-in named by hand (P2), when no customer is chosen. */
  walkIn: { name: string; phone: string; email: string; address: string };
  salespersonId: string | null;
  validUntil: string;
  discount: (QuotationFormDiscount & { reason: string }) | null;
  note: string;
  internalNote: string;
  terms: string;
  lines: QuotationFormLine[];
}

const trimmed = (value: string) => (value.trim() ? value.trim() : null);

export function quotationBody(state: QuotationFormState) {
  return {
    locationId: state.locationId,
    customerId: state.customerId,
    customer: state.customerId
      ? null
      : {
          name: state.walkIn.name.trim(),
          phone: trimmed(state.walkIn.phone),
          email: trimmed(state.walkIn.email),
          address: trimmed(state.walkIn.address),
        },
    salespersonId: state.salespersonId,
    validUntil: state.validUntil || null,
    discount: state.discount && state.discount.value > 0 ? { type: state.discount.type, value: state.discount.value, reason: trimmed(state.discount.reason) } : null,
    note: trimmed(state.note),
    internalNote: trimmed(state.internalNote),
    terms: trimmed(state.terms),
    lines: quotationLinesBody(state.lines),
  };
}

// ---------------------------------------------------------------------------
// Quoted vs sold
// ---------------------------------------------------------------------------

/** A line of the sale a quotation became: a part of a combo names the combo's product. */
export interface SoldLine {
  productId: string;
  variantId: string | null;
  name: string;
  qty: number;
  unitSymbol: string;
  unitDecimals: number;
  /** Set on a part of a combo: the combo is counted from `SoldCombo`, not its parts. */
  inCombo: boolean;
}

export interface SoldCombo {
  productId: string;
  name: string;
  qty: number;
}

export interface QuotedVsSoldRow {
  key: string;
  name: string;
  unitSymbol: string;
  unitDecimals: number;
  /** Null for a line the sale added. */
  quoted: number | null;
  sold: number;
}

const itemKey = (productId: string, variantId: string | null | undefined) => `${productId.toLowerCase()}|${(variantId ?? "").toLowerCase()}`;

/**
 * P10: each quoted line beside what the sale took of it (less, all, or none:
 * a line left out), then anything the sale added that was not quoted.
 * A combo is counted whole, by its product.
 */
export function quotedVsSold(
  quoted: ReadonlyArray<Pick<QuotationLineRecord, "productId" | "variantId" | "kind" | "name" | "qty" | "unitSymbol" | "unitDecimals" | "combo">>,
  soldLines: readonly SoldLine[],
  soldCombos: readonly SoldCombo[],
): QuotedVsSoldRow[] {
  const sold = new Map<string, { qty: number; name: string; unitSymbol: string; unitDecimals: number }>();
  const add = (key: string, qty: number, row: { name: string; unitSymbol: string; unitDecimals: number }) => {
    const current = sold.get(key);
    sold.set(key, { ...row, qty: (current?.qty ?? 0) + qty });
  };
  for (const line of soldLines) if (!line.inCombo) add(itemKey(line.productId, line.variantId), line.qty, line);
  for (const combo of soldCombos) add(itemKey(combo.productId, null), combo.qty, { name: combo.name, unitSymbol: "", unitDecimals: 0 });

  const rows: QuotedVsSoldRow[] = [];
  const taken = new Set<string>();
  for (const line of quoted) {
    const key = itemKey(line.kind === "combo" && line.combo ? line.combo.comboId : line.productId, line.kind === "combo" ? null : line.variantId);
    const match = taken.has(key) ? undefined : sold.get(key);
    taken.add(key);
    rows.push({ key: `q:${rows.length}`, name: line.name, unitSymbol: line.unitSymbol, unitDecimals: line.unitDecimals, quoted: line.qty, sold: match?.qty ?? 0 });
  }
  for (const [key, row] of sold) {
    if (taken.has(key)) continue;
    rows.push({ key: `s:${key}`, name: row.name, unitSymbol: row.unitSymbol, unitDecimals: row.unitDecimals, quoted: null, sold: row.qty });
  }
  return rows;
}
