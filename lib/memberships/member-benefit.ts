import { inArray } from "drizzle-orm";
import { products } from "@/lib/pg/schema";
import type { Tx } from "@/lib/pg/transaction";
import { quantizeToCurrency } from "../intl/money";
import type { SaleRecord } from "../sales/sale-record";
import { activeMemberBenefit, addMemberBenefitTotals } from "./holding-store";
import { memberDiscountPercent } from "./membership-rules";

/**
 * CG3 W3-T6 (SV26 "Saved so far"): what a sale at a member's discount saved them, added to their membership inside the
 * sale's transaction (the memberships sale hook calls it). `linePriceFor` (catalog/line-price.ts) gives the member's percent
 * off the price the chain made, so a line sold at `p` percent off was listed at `price / (1 - p)`: the saving is the gap.
 * A price-list benefit records no saving (the list price the line would have had is not kept on the sale), and neither
 * does a line the member's percent did not reach. The points a member earns are added by the loyalty accrual.
 */
export async function recordMemberSaving({ sale, tx }: { sale: SaleRecord; tx: Tx }): Promise<number> {
  if (!sale.customerId) return 0;
  const member = await activeMemberBenefit(sale.customerId, tx);
  if (!member || member.benefits.benefitKind !== "discount" || !member.benefits.discountPercent) return 0;
  const lines = (sale.lines as Array<SaleRecord["lines"][number] & { packageUse?: unknown }>).filter((line) => line.productId && !line.packageUse && line.unitPrice > 0);
  const categoryOf = new Map<string, string | null>();
  if (member.benefits.discountScope === "categories" && lines.length > 0) {
    const rows = await tx.select({ id: products._id, categoryId: products.categoryId }).from(products).where(inArray(products._id, [...new Set(lines.map((line) => line.productId))]));
    for (const row of rows) categoryOf.set(row.id, row.categoryId ?? null);
  }
  let saved = 0;
  for (const line of lines) {
    const percent = memberDiscountPercent(member.benefits, { kind: line.kind, categoryId: categoryOf.get(line.productId) ?? null });
    if (!(percent > 0) || percent >= 100) continue;
    const net = line.unitPrice * line.qty;
    saved += (net * percent) / (100 - percent);
  }
  saved = quantizeToCurrency(saved, sale.currency);
  if (saved > 0) await addMemberBenefitTotals(tx, member.membershipId, { saved });
  return saved;
}
