import "server-only";

import { eq } from "drizzle-orm";
import { resolveTimeZone } from "@/lib/dates/business-time";
import { quantizeToCurrency } from "@/lib/intl/money";
import { tierView } from "@/lib/loyalty/tier-view";
import { promotionsSwitchedOn } from "@/lib/marketing/promotion-switch";
import { db } from "@/lib/pg/client";
import { customers } from "@/lib/pg/schema";
import type { Executor } from "@/lib/pg/transaction";
import { computeLineDiscountAmount, computeSaleTotals, type SaleItemInput } from "@/lib/tax/sale-totals";
import { applyPromotions, promotionLineDiscount, type AppliedPromotions, type PromotionShopper } from "./apply-promotions";
import type { PromotionDefinition } from "./promotion-rules";
import { livePromotions, promotionItemFacts } from "./promotions";

/**
 * The automatic offers in a sale and a quote (docs/CRM_PLAN.md P39–P41, D7),
 * X1-D's part of `createSale` (lib/sales/create-sale.ts) and `quoteSaleTotal`
 * (lib/sales/sale-quote.ts): the lines as the server priced them go through
 * the till's own `applyPromotions`, and each line an offer took gets its
 * saving as an amount off (`source` "promotion"). The tax, the stored net
 * sale, the journal (`discounts_given`, as any line discount) and the
 * returns (`returnLineMoney`) read it as they read any line discount.
 *
 * With Settings → Marketing → Promotions off nothing here runs past the
 * switch: the lines come back as they went in, the same array.
 *
 * An offline sale is worked out at the moment it was rung up (`at`), on the
 * offers as they stand now: an offer switched off or changed meanwhile moves
 * the total, as a price changed meanwhile does (today's offline pricing).
 */

/** What the server knows of one sale line beyond its money. */
export interface SalePromotionLineFacts {
  productId: string;
  kind: string;
  /** A combo's part (it takes no offer). */
  combo: boolean;
}

/** The offers worked into a sale's lines. */
export interface SalePromotions {
  items: SaleItemInput[];
  applied: AppliedPromotions | null;
}

/** The customer as an offer's eligibility reads them: their tier from their lifetime points, their group. */
async function shopperOf(
  customer: { id: string; groupId: string | null } | null,
  offers: readonly PromotionDefinition[],
  loyalty: unknown,
  executor: Executor,
): Promise<PromotionShopper | null> {
  if (!customer) return null;
  let tierName: string | null = null;
  if (offers.some((offer) => "tiers" in offer.eligibility)) {
    const [row] = await executor.select({ lifetime: customers.loyaltyLifetimePoints }).from(customers).where(eq(customers._id, customer.id)).limit(1);
    tierName = tierView(Number(row?.lifetime ?? 0), loyalty)?.name ?? null;
  }
  return { tierName, groupId: customer.groupId };
}

/**
 * `priceSaleLines`' offer part: the sale's lines (`items`, one per `facts`)
 * with the offers that hold for this branch, customer and moment worked in.
 * A line the cashier discounted, a combo's part and a gift card take none (P40).
 */
export async function priceSaleLines(params: {
  items: SaleItemInput[];
  facts: readonly SalePromotionLineFacts[];
  settings: { marketing?: unknown; loyalty?: unknown; general?: { timezone?: unknown } | null };
  locationId: string;
  customer: { id: string; groupId: string | null } | null;
  at: Date;
  currency: string;
  executor?: Executor;
}): Promise<SalePromotions> {
  if (!(await promotionsSwitchedOn(params.settings))) return { items: params.items, applied: null };
  const executor = params.executor ?? db;
  const offers = await livePromotions({ locationId: params.locationId, at: params.at, executor });
  if (offers.length === 0) return { items: params.items, applied: null };
  const shopper = await shopperOf(params.customer, offers, params.settings.loyalty, executor);
  const known = await promotionItemFacts(
    offers,
    params.facts.map((fact) => fact.productId),
    executor,
  );
  const applied = applyPromotions(
    {
      lines: params.items.map((item, index) => {
        const fact = params.facts[index]!;
        return {
          productId: fact.productId,
          categoryIds: known[fact.productId]?.categoryIds ?? null,
          brandId: known[fact.productId]?.brandId ?? null,
          price: item.price,
          qty: item.quantity,
          kind: fact.kind,
          combo: fact.combo || item.lineDiscount?.source === "combo",
          lineDiscount: item.lineDiscount ?? null,
        };
      }),
      locationId: params.locationId,
      currency: params.currency,
      timeZone: resolveTimeZone(params.settings.general?.timezone),
    },
    offers,
    params.at,
    shopper,
  );
  if (applied.saving <= 0) return { items: params.items, applied: null };
  return {
    items: params.items.map((item, index) => {
      const line = applied.lines[index];
      return line ? { ...item, lineDiscount: promotionLineDiscount(line) } : item;
    }),
    applied,
  };
}

const promoted = (item: SaleItemInput) => item.lineDiscount?.source === "promotion";

/** What the offers took off the lines: an offer, not a discount anyone gave (no limit counts it, as a combo's saving). */
export function promotionSavingOf(items: readonly SaleItemInput[], currency: string): number {
  return quantizeToCurrency(
    items.reduce((sum, item) => sum + (promoted(item) ? computeLineDiscountAmount(item.price, item.quantity, item.lineDiscount, currency) : 0), 0),
    currency,
  );
}

/**
 * What a coupon kept off offers (D7) is judged on: the lines no offer took,
 * after their own discounts, a combo's parts left out. Undefined when no line
 * took an offer: every coupon is then judged as before.
 */
export function unpromotedCouponBase(items: readonly SaleItemInput[], currency: string): number | undefined {
  if (!items.some(promoted)) return undefined;
  return computeSaleTotals({ items: items.filter((item) => item.takesSaleDiscount !== false && !promoted(item)), currency }).discountedSubtotal;
}

/** The lines a coupon comes off: one kept off offers takes no share on a line an offer took (D7). */
export function couponSaleItems(items: SaleItemInput[], coupon: { excludePromoted: boolean } | null): SaleItemInput[] {
  if (!coupon?.excludePromoted || !items.some(promoted)) return items;
  return items.map((item) => (promoted(item) ? { ...item, takesSaleDiscount: false } : item));
}
