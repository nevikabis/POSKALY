import { repriceLines, type CustomerPricing } from "@/lib/customers/group-pricing";
import { quantizeToCurrency } from "@/lib/intl/money";
import { saleLinesFromCart } from "@/lib/pos/sale-math";
import type { POSCartItem, POSLineDiscount, POSSaleQuotation } from "@/lib/pos/pos-types";
import type { QuotationForSale } from "@/lib/sales/quotations/quotation-convert";

/**
 * A quotation made into a sale on a screen (docs/QUOTATION_PLAN.md §4.4's
 * last paragraph, §4.6): the till's cart and the back-office form start from
 * GET /api/sales/quotations/{id}/sale, and the server (quotation-convert.ts)
 * decides the money. What this file keeps the screen honest about:
 *
 * - each quoted line sells at most its quoted quantity (P8); more is a
 *   separate line at today's price, so a quoted line has its own cart id;
 * - while the quoted prices are taken (P1) a line keeps its quoted price,
 *   offers no price change, and a customer's group pricing leaves it alone;
 * - the quoted discounts are already approved: sent as quoted (an amount is
 *   shared by the part sold, P10, as the server shares it), and a line whose
 *   quoted discount was taken off says so with a zero one;
 * - a quotation number scanned at the till opens it (`QT-`).
 */

const EPSILON = 0.000001;

/** A quoted line's cart id: never a product's, so a scan or a tap of the same item adds a line of its own. */
export function quotedLineCartId(lineId: string): string {
  return `quote:${lineId}`;
}

function sameDiscount(a: POSLineDiscount | null | undefined, b: POSLineDiscount | null | undefined): boolean {
  if (!a || !(Number(a.value) > 0)) return !b || !(Number(b.value) > 0);
  return Boolean(b) && a.type === b!.type && Math.abs(Number(a.value) - Number(b!.value)) < EPSILON;
}

/** The sale's quotation, as the screen keeps it, from the server's answer. */
export function saleQuotationOf(forSale: QuotationForSale): POSSaleQuotation {
  return {
    id: forSale.quotation._id,
    number: forSale.quotation.number,
    revision: forSale.quotation.revision,
    pricing: forSale.pricing,
    customerName: forSale.quotation.customerName,
    validUntil: forSale.quotation.validUntil,
    quotedAmount: forSale.lines.reduce((sum, line) => sum + line.amount, 0),
    discount: forSale.pricing === "quoted" && forSale.discount
      ? {
          type: forSale.discount.type,
          value: forSale.discount.value,
          ...(forSale.discount.reason ? { reason: forSale.discount.reason } : {}),
          ...(forSale.discount.note ? { note: forSale.discount.note } : {}),
        }
      : null,
    warnings: [...forSale.warnings],
    quotedTotal: forSale.quoted.total,
    todayTotal: forSale.today.total,
  };
}

/**
 * The quotation's lines as cart lines, before the catalogue is read: the till passes them through
 * `revalidateHeldCart` with the products (stock, tax, pictures), as a held sale is.
 */
export function quotationDraftCart(forSale: QuotationForSale): POSCartItem[] {
  return forSale.lines.map((line) => ({
    id: quotedLineCartId(line.quotationLineId),
    productId: line.productId,
    ...(line.variantId ? { variantId: line.variantId } : {}),
    kind: line.kind,
    name: line.name,
    ...(line.sku ? { sku: line.sku } : {}),
    price: line.price,
    listPrice: line.price,
    quantity: line.qty,
    unit: { name: line.unitSymbol, symbol: line.unitSymbol, decimals: line.combo ? 0 : line.unitDecimals },
    maxStock: line.qty,
    taxGroupId: null,
    chargeTax: true,
    ...(line.lineDiscount ? { lineDiscount: { ...line.lineDiscount } } : {}),
    ...(line.note ? { lineNote: line.note } : {}),
    quotation: {
      lineId: line.quotationLineId,
      qty: line.qty,
      amount: line.amount,
      price: line.quotedPrice,
      locked: line.priceLocked,
      ...(line.lineDiscount ? { discount: { ...line.lineDiscount } } : {}),
    },
  }));
}

/** P8: the quantity a line may be set to; a quoted line no more than was quoted. */
export function quotedQuantityCap(item: Pick<POSCartItem, "quotation">, qty: number): number {
  return item.quotation ? Math.min(qty, item.quotation.qty) : qty;
}

/** Whether `qty` is more than the quoted line allows. */
export function overQuotedQuantity(item: Pick<POSCartItem, "quotation">, qty: number): boolean {
  return Boolean(item.quotation) && qty > item.quotation!.qty + EPSILON;
}

/** What one quoted line sells of what was quoted, 0–1. */
function lineShare(item: Pick<POSCartItem, "quantity" | "quotation">): number {
  const quoted = item.quotation;
  if (!quoted || !(quoted.qty > 0)) return 0;
  return Math.min(1, Math.max(0, item.quantity) / quoted.qty);
}

/** An amount off for the part sold (P10, `share` 0–1), as the server shares it; a percent as it is. */
export function sharedDiscount<D extends POSLineDiscount>(discount: D, share: number, currency: string): D | null {
  if (discount.type === "percent" || share >= 1 - EPSILON) return discount;
  const value = quantizeToCurrency(discount.value * Math.max(0, share), currency);
  return value > 0 ? { ...discount, value } : null;
}

/**
 * The cart as the server prices it: a quoted line still carrying its quoted amount off takes the
 * part of it its quantity sells (P10). Every other line as it is.
 */
export function cartForTotals(cart: POSCartItem[], currency: string): POSCartItem[] {
  let changed = false;
  const next = cart.map((item) => {
    const quoted = item.quotation?.discount;
    if (!quoted || quoted.type !== "amount" || !sameDiscount(item.lineDiscount, quoted)) return item;
    const share = lineShare(item);
    if (share >= 1 - EPSILON) return item;
    changed = true;
    const discount = sharedDiscount(quoted, share, currency);
    if (discount) return { ...item, lineDiscount: discount };
    const { lineDiscount: _omit, ...rest } = item;
    void _omit;
    return rest;
  });
  return changed ? next : cart;
}

/** What is sold of the whole quotation, by its lines' amounts (0–1): an amount off the whole is shared by it. */
export function quotationSoldShare(cart: POSCartItem[], quotation: Pick<POSSaleQuotation, "quotedAmount">): number {
  if (!(quotation.quotedAmount > 0)) return 1;
  const sold = cart.reduce((sum, item) => (item.quotation ? sum + item.quotation.amount * lineShare(item) : sum), 0);
  return Math.min(1, sold / quotation.quotedAmount);
}

/** The sale discount as the server takes it: the quotation's own, an amount shared by the part sold (P10). */
export function saleDiscountForTotals<D extends POSLineDiscount>(
  discount: D | null,
  cart: POSCartItem[],
  quotation: Pick<POSSaleQuotation, "discount" | "quotedAmount"> | null,
  currency: string,
): D | null {
  if (!discount || !quotation?.discount || !sameDiscount(discount, quotation.discount)) return discount;
  return sharedDiscount(discount, quotationSoldShare(cart, quotation), currency);
}

/** Whether `discount` is the quotation's own sale discount, which stays on the sale (the server applies it, P8). */
export function isQuotedSaleDiscount(discount: POSLineDiscount | null | undefined, quotation: Pick<POSSaleQuotation, "discount"> | null): boolean {
  return Boolean(quotation?.discount) && sameDiscount(discount, quotation!.discount);
}

/**
 * The sale's lines with their quotation lines (`quotationLineId`). A quoted line whose quoted
 * discount was taken off sends a zero one: an absent one would be taken as "the quoted one".
 */
export function quotationSaleLines(cart: POSCartItem[]) {
  const lines = saleLinesFromCart(cart);
  return lines.map((line, index) => {
    const item = cart[index]!;
    if (!item.quotation) return line;
    return {
      ...line,
      quotationLineId: item.quotation.lineId,
      ...(item.quotation.discount && !line.lineDiscount ? { lineDiscount: { type: "amount" as const, value: 0 } } : {}),
    };
  });
}

/**
 * The cart priced for a customer (lib/customers/group-pricing.ts) with every line that keeps its
 * quoted price left as it is.
 */
export function repriceCart(cart: POSCartItem[], pricing: CustomerPricing | null | undefined, currency: string): POSCartItem[] {
  const next = repriceLines(cart, pricing, currency);
  if (next === cart) return cart;
  return next.map((line, index) => (cart[index]!.quotation?.locked ? cart[index]! : line));
}

/** The quotation's customer as a walk-in the sale names (found by phone or email, else made). */
export function quotationWalkIn(forSale: Pick<QuotationForSale, "customer">): { name: string; phone: string | null; email: string | null } | null {
  return forSale.customer ? { name: forSale.customer.name, phone: forSale.customer.phone, email: forSale.customer.email } : null;
}

/**
 * Whether a scanned code is a quotation's number: the prefix (Settings → Numbering, `QT-` by
 * default), maybe a branch code (`QT-MALL-000012`), then digits. Case does not matter.
 */
export function isQuotationNumber(code: string, prefix = "QT-"): boolean {
  const value = String(code ?? "").trim().toUpperCase();
  const head = String(prefix || "QT-").trim().toUpperCase();
  if (!head || !value.startsWith(head)) return false;
  return /^([A-Z0-9]{1,16}-)?\d{1,12}$/.test(value.slice(head.length));
}
