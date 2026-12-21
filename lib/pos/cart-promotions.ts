import { applyPromotions, type AppliedPromotions, type PromotionLine } from "@/lib/marketing/promotions/apply-promotions";
import type { POSPromotionsCatalog } from "@/lib/pos/offline-catalog";
import type { POSCartItem, POSCustomer } from "@/lib/pos/pos-types";
import type { ReceiptLineInput } from "@/lib/pos/receipt-figures";
import { cartPromotionLines } from "@/lib/pos/sale-math";

/**
 * The automatic offers on the till's cart (docs/CRM_PLAN.md P39, P42): the
 * offer catalogue the till keeps with its snapshot (`POSSnapshot.promotions`)
 * worked out by the one `applyPromotions` the server's `priceSaleLines` also
 * calls, online and offline alike. The till never sends what it worked out:
 * the sale goes up as rung, and the server works the same offers in again.
 *
 * No catalogue (promotions switched off, or a snapshot from before them) or
 * an empty cart: null, and the till prices exactly as it did before offers.
 * Client-safe.
 */

/** The customer as an offer's eligibility reads them: their tier by name, their group. */
export function promotionShopperOf(customer: Pick<POSCustomer, "tier" | "groupId"> | null | undefined) {
  return customer ? { tierName: customer.tier?.name ?? null, groupId: customer.groupId ?? null } : null;
}

/** The offers worked into the cart now; null when none is on it. */
export function cartPromotions(params: {
  cart: POSCartItem[];
  catalog: POSPromotionsCatalog | null | undefined;
  locationId: string;
  currency: string;
  customer: Pick<POSCustomer, "tier" | "groupId"> | null | undefined;
  now: Date;
}): AppliedPromotions | null {
  const { catalog } = params;
  if (!catalog || catalog.promotions.length === 0 || params.cart.length === 0 || !params.locationId) return null;
  const applied = applyPromotions(
    {
      lines: cartPromotionLines(params.cart, catalog.items ?? {}),
      locationId: params.locationId,
      currency: params.currency,
      timeZone: catalog.timeZone ?? "UTC",
    },
    catalog.promotions,
    params.now,
    promotionShopperOf(params.customer),
  );
  return applied.saving > 0 ? applied : null;
}

/** By cart line id: the offer on it, for the line's own figures. */
export function promotionByLine(cart: POSCartItem[], applied: AppliedPromotions | null): Map<string, PromotionLine> {
  const byLine = new Map<string, PromotionLine>();
  if (!applied) return byLine;
  cart.forEach((item, index) => {
    const line = applied.lines[index];
    if (line) byLine.set(item.id, line);
  });
  return byLine;
}

/**
 * The receipt's lines from the cart (`receiptLinesFromCart`, one per cart line) with each offer
 * on its line: what it took off, and its name for the receipt's own offer lines (P42).
 */
export function promotedReceiptLines(lines: ReceiptLineInput[], applied: AppliedPromotions | null): ReceiptLineInput[] {
  if (!applied) return lines;
  return lines.map((line, index) => {
    const offer = applied.lines[index];
    return offer ? { ...line, discount: offer.amount, promotion: { id: offer.promotionId, label: offer.label } } : line;
  });
}
