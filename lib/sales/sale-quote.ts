import "server-only";

import { inArray } from "drizzle-orm";
import { db } from "@/lib/pg/client";
import { priceLists } from "@/lib/pg/schema";
import { computeLineDiscountAmount } from "@/lib/tax/sale-totals";
import { findCustomerForSale } from "@/lib/customers/customers";
import { quantizeToCurrency } from "@/lib/intl/money";
import type { AppliedPromotions } from "@/lib/marketing/promotions/apply-promotions";
import { priceSaleLines, type PriceSaleLineInput } from "@/lib/sales/sale-pricing";
import { roundSaleForCash } from "@/lib/sales/sale-rounding";
import { normalizeTenderSettings } from "@/lib/settings/sections/tenders";
import { getSettingsLean } from "@/lib/settings/settings-store";

export interface SaleQuoteLine extends PriceSaleLineInput {
  productId: string;
  variantId?: string | null;
  qty: number;
  /** A changed price; null = the shelf price. */
  price?: number | null;
  /** The line's own discount: a quotation's form, and what a coupon is judged after (CRM §4.10). */
  lineDiscount?: { type: "percent" | "amount"; value: number } | null;
}

export interface SaleQuote {
  currency: string;
  /** The total createSale charges for these lines (tax, a tax-exempt customer and its rounding included). */
  total: number;
  /** The least the total can come to once cash rounding works on a cash part (= total with none). */
  lowestTotal: number;
  /** The total paid all in cash, rounded as Settings → Payments rounds cash (a quotation's form starts a cash payment from it). */
  cashTotal: number;
  /** The gift card lines' part of the total: points never pay for it. */
  giftCardLines: number;
  /** As a sale stores them (net of tax when prices include it), for a quotation's form. */
  subtotal: number;
  discount: number;
  tax: number;
  /** CRM §4.10: the coupon asked for and what it takes off; null without one. */
  coupon: { id: string; name: string; code: string; discount: { type: "percent" | "amount"; value: number }; amount: number } | null;
  /** CRM 2 P42: automatic offers included in this preview. */
  promotions: AppliedPromotions["offers"];
  /** Posmic CG-37 (D-490): a line in a pack is priced per pack (`unitPrice`), its `pack` beside it. */
  lines: Array<{ unitPrice: number; amount: number; priceListName: string | null; pack?: { packUnitId: string; name: string; symbol: string; factor: number; qty: number } }>;
}

/**
 * What the server will charge for an invoice's lines (review V2), so the
 * back-office form caps points the way lib/loyalty/tender.ts checks them,
 * not on its shelf-price subtotal. createSale's own pricing, as a preview
 * (lib/sales/sale-pricing.ts): the items at the branch, the tax tables, the
 * customer's own tax exemption, and a coupon (CRM §4.10, checked as the
 * sale checks it: `CouponRefusedError`). The sale form sends no discount; a
 * quotation's form sends its own (docs/QUOTATION_PLAN.md §4.7). It only
 * reads: who may change a price, discount or sell the items is checked on
 * save (createSale, the quotation service), and a coupon's use is taken
 * only when the sale is saved.
 */
export async function quoteSaleTotal(params: {
  locationId: string;
  channel?: "pos" | "backoffice";
  customerId?: string | null;
  lines: readonly SaleQuoteLine[];
  discount?: { type: "percent" | "amount"; value: number } | null;
  permissions: readonly string[];
  couponCode?: string | null;
  /** Whose misses a code that matches nothing counts against (lib/marketing/coupons). */
  lookupActorId?: string | null;
}): Promise<SaleQuote> {
  const settings = await getSettingsLean();
  const customer = params.customerId ? await findCustomerForSale(params.customerId) : null;
  const couponCode = params.couponCode?.trim() || null;
  const { currency, priced, sold, saleItems, totals, stored, coupon, promotions } = await priceSaleLines({
    channel: params.channel ?? "backoffice",
    locationId: params.locationId,
    customer,
    lines: params.lines,
    discount: params.discount ?? null,
    coupon: couponCode ? { code: couponCode, lookupActorId: params.lookupActorId ?? null } : null,
    // A preview reads no seat: only the keys, for the customer's tax exemption.
    operator: { id: "", isOwner: false, permissions: [...params.permissions] },
    settings,
    now: new Date(),
    preview: true,
  });
  const listIds = [...new Set(priced.flatMap((line) => line.priceListId ? [line.priceListId] : []))];
  const namedLists = listIds.length
    ? await db.select({ id: priceLists._id, name: priceLists.name }).from(priceLists).where(inArray(priceLists._id, listIds))
    : [];
  const listNames = new Map(namedLists.map((list) => [list.id, list.name]));
  const cartAmounts = priced.map(() => 0);
  sold.forEach((line, index) => {
    const item = saleItems[index]!;
    const amount = Math.max(0, item.price * item.quantity - computeLineDiscountAmount(item.price, item.quantity, item.lineDiscount, currency));
    cartAmounts[line.cartIndex] = (cartAmounts[line.cartIndex] ?? 0) + amount;
  });
  const lines = priced.map((line, index) => {
    const amount = quantizeToCurrency(cartAmounts[index] ?? 0, currency);
    return {
      unitPrice: line.item.kind === "combo" ? quantizeToCurrency(amount / line.line.qty, currency) : line.pack ? quantizeToCurrency(line.price * line.pack.factor, currency) : line.price,
      amount,
      priceListName: line.priceListId ? listNames.get(line.priceListId) ?? null : null,
      ...(line.pack ? { pack: line.pack } : {}),
    };
  });
  const { cashRounding } = normalizeTenderSettings(settings.tenders);
  const exact = roundSaleForCash({ exactTotal: totals.total, nonCashPaid: 0, hasCash: false, rounding: cashRounding, currency }).total;
  // The gift card lines are the cart's own: a combo never holds one.
  const giftCardLines = quantizeToCurrency(
    sold.reduce((sum, line) => sum + (line.item.kind === "gift_card" ? line.price * line.qty : 0), 0),
    currency,
  );
  return {
    currency,
    total: exact,
    lines,
    // Rounding moves the total by less than one increment, whichever way it rounds.
    lowestTotal: cashRounding.increment > 0 ? quantizeToCurrency(Math.max(0, exact - cashRounding.increment), currency) : exact,
    cashTotal: roundSaleForCash({ exactTotal: totals.total, nonCashPaid: 0, hasCash: true, rounding: cashRounding, currency }).total,
    giftCardLines,
    subtotal: stored.subtotal,
    discount: stored.discount,
    tax: totals.tax,
    coupon: coupon ? { id: coupon.couponId, name: coupon.name, code: coupon.code, discount: coupon.discount, amount: totals.discountAmount } : null,
    promotions: promotions?.offers ?? [],
  };
}
