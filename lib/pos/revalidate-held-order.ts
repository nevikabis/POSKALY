import { customerPriceOf, type CustomerPricing } from "@/lib/customers/group-pricing";
import { comboCartFields, comboMaxStock } from "@/lib/pos/combo-cart";
import type { POSCartItem, POSCartQuotedLine, POSLineDiscount, POSProduct, POSVariant } from "@/lib/pos/pos-types";
import { getPurchasableQuantity } from "@/lib/products/stock-policy";
import type { PosSettings } from "@/lib/settings/sections/pos";
import type { QuotationForSale } from "@/lib/sales/quotations/quotation-convert";
// Posmic CG-37 (D-490): a held line in a pack, priced again as the server prices it.
import { cartPackOf, packLinePrices, packsOf } from "@/lib/pack-units/pack-cart";
import { wholePacks } from "@/lib/till-core/pack-units";

/**
 * A held sale is a snapshot: `price` and `maxStock` are whatever they were
 * when the cashier parked it. Resuming re-reads every line against the live
 * catalogue and reports what moved (main-app's revalidate-held-order.ts).
 */
export type HeldOrderAdjustment =
  | { kind: "removed"; name: string; reason: "unavailable" | "out_of_stock" }
  | { kind: "price"; name: string; from: number; to: number }
  | { kind: "quantity"; name: string; from: number; to: number };

export interface HeldOrderRevalidation {
  cart: POSCartItem[];
  adjustments: HeldOrderAdjustment[];
  /** True when nothing in the sale survived. */
  isEmpty: boolean;
}

function sameDiscount(a: POSLineDiscount | null | undefined, b: POSLineDiscount | null | undefined): boolean {
  if (!a || !(Number(a.value) > 0)) return !b || !(Number(b.value) > 0);
  return Boolean(b) && a.type === b!.type && Math.abs(Number(a.value) - Number(b!.value)) < 0.000001;
}

/**
 * A line from a quotation as the quotation stands now (docs/QUOTATION_PLAN.md §4.6): its quoted
 * quantity, price and discount again, or, once the quotation can no longer be sold or the line is
 * gone from it, a plain line. A quoted discount the cashier left as it was follows the quotation's.
 */
function rebaseQuotedLine(item: POSCartItem, quotation: QuotationForSale | null | undefined): POSCartItem {
  if (!item.quotation) return item;
  const fresh = quotation?.lines.find((line) => line.quotationLineId === item.quotation!.lineId) ?? null;
  const untouched = sameDiscount(item.lineDiscount, item.quotation.discount);
  const { quotation: _omit, lineDiscount, ...rest } = item;
  void _omit;
  const nextDiscount = untouched ? (fresh?.lineDiscount ?? null) : (lineDiscount ?? null);
  const line: POSCartItem = { ...rest, ...(nextDiscount ? { lineDiscount: { ...nextDiscount } } : {}) };
  if (!fresh) return line;
  const quoted: POSCartQuotedLine = {
    lineId: fresh.quotationLineId,
    qty: fresh.qty,
    amount: fresh.amount,
    price: fresh.quotedPrice,
    locked: fresh.priceLocked,
    ...(fresh.lineDiscount ? { discount: { ...fresh.lineDiscount } } : {}),
  };
  return { ...line, quotation: quoted };
}

function lineName(item: POSCartItem): string {
  return item.variantName ? `${item.name} · ${item.variantName}` : item.name;
}

/**
 * A held combo re-read (docs/COMBO_PLAN.md §4.5): its parts and price as the combo holds them now, and
 * no more than its parts' shelves make. A part no longer sold takes the combo off the sale.
 */
function revalidateComboLine(
  item: POSCartItem,
  product: POSProduct,
  pos: Pick<PosSettings, "oversellPolicy"> | null | undefined,
): { line: POSCartItem; adjustments: HeldOrderAdjustment[] } | { removed: "unavailable" | "out_of_stock" } {
  if (!product.combo) return { removed: "unavailable" };
  if (product.combo.items.some((part) => !part.sellable)) return { removed: "unavailable" };
  const maxStock = comboMaxStock(product.combo, pos);
  if (maxStock <= 0) return { removed: "out_of_stock" };
  const adjustments: HeldOrderAdjustment[] = [];
  const quantity = Math.min(item.quantity, maxStock);
  if (product.price !== item.price) adjustments.push({ kind: "price", name: lineName(item), from: item.price, to: product.price });
  if (quantity !== item.quantity) adjustments.push({ kind: "quantity", name: lineName(item), from: item.quantity, to: quantity });
  return {
    adjustments,
    line: {
      ...item,
      name: product.name,
      size: product.size,
      sku: product.sku,
      image: product.images?.[0] || item.image,
      kind: product.kind,
      unit: { ...product.unit, decimals: 0 },
      price: product.price,
      listPrice: product.price,
      shelfPrice: product.price,
      quantity,
      maxStock,
      taxGroupId: null,
      chargeTax: product.chargeTax,
      ...comboCartFields(product),
    },
  };
}

/**
 * `pricing`: the held sale's customer's group pricing (lib/customers/group-pricing.ts): a line the
 * cashier did not price by hand takes their price as it stands now. `pos`: the till's stock rule, which
 * a combo's parts are counted by. `quotation`: the sale's quotation as it stands now
 * (GET /api/sales/quotations/{id}/sale): a quoted line keeps its quoted price while it is taken and
 * no more than its quoted quantity; without it (or once a line is gone from it) a quoted line is a
 * plain one again.
 */
export function revalidateHeldCart(
  cart: POSCartItem[],
  products: POSProduct[],
  options: { pricing?: CustomerPricing | null; currency?: string; pos?: Pick<PosSettings, "oversellPolicy"> | null; quotation?: QuotationForSale | null } = {},
): HeldOrderRevalidation {
  const byId = new Map(products.map((product) => [product._id, product]));
  const nextCart: POSCartItem[] = [];
  const adjustments: HeldOrderAdjustment[] = [];

  for (const held of cart) {
    const item = rebaseQuotedLine(held, options.quotation);
    const product = byId.get(item.productId);
    if (!product) {
      adjustments.push({ kind: "removed", name: lineName(item), reason: "unavailable" });
      continue;
    }
    if (item.combo || product.combo) {
      const result = revalidateComboLine(item, product, options.pos);
      if ("removed" in result) {
        adjustments.push({ kind: "removed", name: lineName(item), reason: result.removed });
      } else if (item.quotation && result.line.quantity > item.quotation.qty) {
        // P8: no more than was quoted.
        adjustments.push(...result.adjustments.filter((entry) => entry.kind !== "quantity"));
        if (item.quotation.qty !== held.quantity) adjustments.push({ kind: "quantity", name: lineName(item), from: held.quantity, to: item.quotation.qty });
        nextCart.push({ ...result.line, quantity: item.quotation.qty });
      } else {
        adjustments.push(...result.adjustments);
        nextCart.push(result.line);
      }
      continue;
    }
    let variant: POSVariant | undefined;
    if (item.variantId) {
      variant = product.variants?.find((entry) => entry._id === item.variantId);
      if (!variant) {
        adjustments.push({ kind: "removed", name: lineName(item), reason: "unavailable" });
        continue;
      }
    }
    const purchasable = getPurchasableQuantity(product, variant ? variant.stock : product.stock);
    if (purchasable <= 0) {
      adjustments.push({ kind: "removed", name: lineName(item), reason: "out_of_stock" });
      continue;
    }
    // A price the cashier typed over stays; the catalogue's (the customer's group price) moves with it.
    const shelfPrice = variant ? variant.price : product.price;
    const groupPrices = variant ? variant.groupPrices : product.groupPrices;
    // A line keeping its quoted price (P1) is priced by the quotation, never by the catalogue or a group.
    const locked = item.quotation?.locked === true;
    // Posmic CG-37 (D-490): a pack's line keeps its pack as the item sells it now (one gone takes the line off).
    const packs = packsOf(product, variant);
    const pack = item.pack ? packs.find((choice) => choice.id === item.pack!.id) : undefined;
    if (item.pack && !pack) {
      adjustments.push({ kind: "removed", name: lineName(item), reason: "unavailable" });
      continue;
    }
    const packPrices = pack ? packLinePrices({ shelfPrice, kind: product.kind, groupPrices, modifiers: item.modifiers }, pack, options.pricing, options.currency ?? "USD") : null;
    const listPrice = locked
      ? item.quotation!.price
      : packPrices
        ? packPrices.listPrice
        : customerPriceOf({ listPrice: shelfPrice, kind: product.kind, groupPrices, pricing: options.pricing, currency: options.currency ?? "USD" }).price;
    const overridden = !locked && item.price !== item.listPrice;
    const price = overridden ? item.price : listPrice;
    const lineMax = pack ? wholePacks(purchasable, pack.factor) : purchasable;
    if (lineMax <= 0) {
      adjustments.push({ kind: "removed", name: lineName(item), reason: "out_of_stock" });
      continue;
    }
    const quantity = Math.min(item.quantity, lineMax, item.quotation ? item.quotation.qty : Number.POSITIVE_INFINITY);
    if (!overridden && price !== held.price) adjustments.push({ kind: "price", name: lineName(item), from: held.price, to: price });
    if (quantity !== held.quantity) adjustments.push({ kind: "quantity", name: lineName(item), from: held.quantity, to: quantity });
    nextCart.push({
      ...item,
      name: product.name,
      size: product.size,
      variantName: variant?.name ?? item.variantName,
      sku: variant?.sku || product.sku,
      image: variant?.image || product.images?.[0] || item.image,
      kind: product.kind,
      unit: pack ? { name: pack.name, symbol: pack.symbol, decimals: pack.decimals } : product.unit,
      price,
      listPrice,
      shelfPrice: packPrices ? packPrices.shelfPrice : shelfPrice,
      groupPrices: groupPrices?.length ? groupPrices : undefined,
      quantity,
      maxStock: lineMax,
      ...(pack ? { pack: cartPackOf(pack) } : {}),
      ...(packs.length ? { packing: { choices: packs, unit: product.unit, shelfPrice, maxStock: purchasable } } : {}),
      taxGroupId: product.taxGroupId,
      chargeTax: product.chargeTax,
    });
  }
  return { cart: nextCart, adjustments, isEmpty: nextCart.length === 0 };
}

export type HeldOrderChangeKind = "removed" | "repriced" | "reduced";

/** One-line summary for the resume toast; the words come from the caller's translations. */
export function describeHeldOrderAdjustments(
  adjustments: HeldOrderAdjustment[],
  phrase: (kind: HeldOrderChangeKind, count: number) => string,
): string {
  const counts: Array<[HeldOrderChangeKind, number]> = [
    ["removed", adjustments.filter((entry) => entry.kind === "removed").length],
    ["repriced", adjustments.filter((entry) => entry.kind === "price").length],
    ["reduced", adjustments.filter((entry) => entry.kind === "quantity").length],
  ];
  return counts
    .filter(([, count]) => count > 0)
    .map(([kind, count]) => phrase(kind, count))
    .join(" · ");
}
