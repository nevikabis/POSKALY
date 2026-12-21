import "server-only";

import { ValidationError } from "@/lib/api/errors";
import { balanceTendersFit } from "@/lib/gift-cards/gift-card-rules";

/**
 * Inside a sale's transaction (a `loyalty`, `gift_card` or `store_credit`
 * tender's settle, and a sale an exchange's refund pays toward): points, gift
 * cards, store credit and exchange credit together pay no more than the sale
 * less its gift card lines (R5). Returns that payable part.
 */
export function assertPaidByBalancesFits(
  sale: {
    total: number;
    lines: ReadonlyArray<{ kind: string; amount: number; saleDiscount?: number }>;
    tenders: ReadonlyArray<{ method: string; amount: number; meta?: Record<string, unknown> | null }>;
  },
  currency: string,
): number {
  const { payable, fits } = balanceTendersFit(
    { total: sale.total, lines: sale.lines, tenders: sale.tenders.map((tender) => ({ method: tender.method, amount: tender.amount, meta: tender.meta })) },
    currency,
  );
  if (!fits) {
    throw new ValidationError(
      payable > 0
        ? `Gift cards, points, store credit and exchange credit may pay at most ${payable} ${currency} of this sale: a gift card is not bought with them`
        : "A gift card is not bought with gift cards, points, store credit or exchange credit",
    );
  }
  return payable;
}
