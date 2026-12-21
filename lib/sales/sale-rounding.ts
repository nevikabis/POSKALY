import { quantizeToCurrency } from "@/lib/intl/money";
import { applyCashRounding, type CashRounding } from "@/lib/settings/sections/tenders";
import { currencyMinorUnitExponent } from "@/lib/intl/money";

/**
 * Cash rounding on a sale (Settings → Tenders, M2's `applyCashRounding`):
 * only the part of the sale paid in cash is rounded, so a card pays the
 * exact total and a cash sale pays the rounded one. Client-safe: the till
 * shows the same figure the server stores.
 *
 * The cash part is `total − (what the other tenders pay)`; its rounding
 * adjustment moves the sale's total (`Sale.rounding.adjustment`, G1's
 * rounding line) and the cash tender pays the rounded part.
 */
export interface RoundedSale {
  /** The total after rounding (what the customer pays). */
  total: number;
  /** `total − exact total`; 0 when nothing was rounded. */
  adjustment: number;
  /** The rounded cash part, or null when no cash is on the sale. */
  cashPart: number | null;
}

export function roundSaleForCash(params: {
  exactTotal: number;
  /** Σ amount of every non-cash tender. */
  nonCashPaid: number;
  /** Whether a cash tender is on the sale at all. */
  hasCash: boolean;
  rounding: CashRounding;
  currency: string;
}): RoundedSale {
  const { currency } = params;
  const exact = quantizeToCurrency(Math.max(0, params.exactTotal), currency);
  if (!params.hasCash || params.rounding.increment <= 0) {
    return { total: exact, adjustment: 0, cashPart: params.hasCash ? quantizeToCurrency(Math.max(0, exact - params.nonCashPaid), currency) : null };
  }
  const cashPart = quantizeToCurrency(Math.max(0, exact - params.nonCashPaid), currency);
  const { rounded, adjustment } = applyCashRounding(cashPart, params.rounding, currencyMinorUnitExponent(currency));
  return {
    total: quantizeToCurrency(exact + adjustment, currency),
    adjustment: quantizeToCurrency(adjustment, currency),
    cashPart: quantizeToCurrency(rounded, currency),
  };
}
