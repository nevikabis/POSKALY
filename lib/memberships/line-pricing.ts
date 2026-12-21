import { inArray } from "drizzle-orm";
import { getDb } from "@/lib/pg/client";
import { membershipPlans, products } from "@/lib/pg/schema";
import { hasFeature } from "@/lib/business-type";
import { quantizeToCurrency } from "@/lib/intl/money";
import { registerLinePricing } from "@/lib/sales/sale-hooks";
import { activeMemberBenefit } from "./holding-store";
import { memberDiscountPercent } from "./membership-rules";

/**
 * BT port wave 6: posmic's member step of `linePriceFor` (catalog/line-price.ts `withMemberBenefit`) and the till's
 * "Use package" price, as a line-pricing hook (lib/sales/sale-hooks.ts `registerLinePricing`) while Settings → POS
 * "Memberships and packages" is on:
 *
 * - a line the till marked `packageUse` sells at 0: the sale hook (sale-hooks.ts) takes the use in the sale's
 *   transaction and refuses a package that does not cover the line;
 * - a member with a `discount` benefit gets its percent off the catalogue price, inside its scope, never on a line that
 *   sells a membership plan. A `price_list` benefit is the price lists' own hook. A line another module priced first
 *   (a price list) keeps that price.
 */
registerLinePricing({
  name: "bt-memberships",
  async prices(context) {
    const marked = context.lines.filter((line) => line.packageUse?.packageId);
    if (!context.customerId && marked.length === 0) return null;
    if (!(await hasFeature("memberships"))) return null;
    const out = new Map<number, number>();
    for (const line of marked) out.set(line.index, 0);
    if (!context.customerId) return out;
    const member = await activeMemberBenefit(context.customerId);
    if (!member || member.benefits.benefitKind !== "discount" || !member.benefits.discountPercent) return out;
    const rest = context.lines.filter((line) => !out.has(line.index) && line.kind !== "gift_card" && line.kind !== "combo" && line.basePrice > 0);
    if (rest.length === 0) return out;
    const ids = [...new Set(rest.map((line) => line.productId))];
    const [categoryRows, planRows] = await Promise.all([
      getDb().select({ id: products._id, categoryId: products.categoryId }).from(products).where(inArray(products._id, ids)),
      getDb().select({ productId: membershipPlans.productId }).from(membershipPlans).where(inArray(membershipPlans.productId, ids)),
    ]);
    const categoryOf = new Map(categoryRows.map((row) => [row.id, row.categoryId ?? null]));
    const planProducts = new Set(planRows.map((row) => row.productId));
    for (const line of rest) {
      if (planProducts.has(line.productId)) continue;
      const percent = memberDiscountPercent(member.benefits, { kind: line.kind, categoryId: categoryOf.get(line.productId) ?? null });
      if (!(percent > 0)) continue;
      const price = quantizeToCurrency((line.basePrice * (10_000 - Math.round(percent * 100))) / 10_000, context.currency);
      if (price < line.basePrice) out.set(line.index, price);
    }
    return out;
  },
});
