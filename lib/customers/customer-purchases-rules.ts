import { addDays } from "@/lib/dates/business-time";
import { quantizeToCurrency } from "@/lib/intl/money";

/**
 * The arithmetic of a customer's Purchase history tab (T1), apart from the
 * database: what the summary's sums become on screen, and the link to the
 * same sales in Sales → All sales. Client-safe: the route and the tab both
 * read it.
 */

/** Two business days ("YYYY-MM-DD"), both counted; both empty is every date. */
export interface PurchaseDays {
  from: string;
  to: string;
}

/** What the aggregation adds up, before it is rounded and divided. */
export interface PurchaseSums {
  /** Sales rung up in the period, voided ones left out. */
  sales: number;
  /** Σ their totals: what the customer was charged. */
  spent: number;
  /** Sales voided in the period: listed below, never counted above. */
  voided: number;
  /** Returns taken in the period (whichever period the sale was in). */
  returns: number;
  /** Σ those returns' totals. */
  returnedAmount: number;
  firstAt: Date | null;
  lastAt: Date | null;
  /** What the customer owes now at the viewer's branches; undefined for someone who may not read dues. */
  owed?: number;
}

export interface PurchaseSummary {
  currency: string;
  sales: number;
  spent: number;
  /** `spent ÷ sales`; 0 with no sale. */
  average: number;
  voided: number;
  returns: number;
  returnedAmount: number;
  /** `spent − returnedAmount`: what they kept, in money. */
  net: number;
  firstAt: string | null;
  lastAt: string | null;
  /** Only for the dues readers (`customerDuesReadable`): absent, the tile is not drawn. */
  owed?: number;
}

/** One product (or variant) the customer bought, net of what they brought back. */
export interface PurchaseItemRow {
  productId: string;
  variantId: string | null;
  /** A combo (docs/COMBO_PLAN.md §4.5): one item as bought, in whole combos, its parts' value; never its parts. */
  combo: boolean;
  /** The line's name as last sold (variant included). */
  name: string;
  sku: string;
  unit: string;
  decimals: number;
  /** Units kept: sold less returned. */
  qty: number;
  /** What those units cost them, tax included (each line's share after its discounts). */
  amount: number;
  /** How many sale lines it was on: roughly how many times they bought it. */
  times: number;
}

/** What `GET /api/customers/{id}/purchases` answers. */
export interface CustomerPurchases {
  summary: PurchaseSummary;
  /** The top products both ways: what they spend most on, and what they take most of. */
  topItems: { byAmount: PurchaseItemRow[]; byQty: PurchaseItemRow[] };
  /**
   * The period as instants for the sales list (`GET /api/sales?from=&to=`,
   * `from` counted, `to` not): the business's days, so the list and the
   * tiles hold the same sales. Null ends are open.
   */
  window: { from: string | null; to: string | null };
  /** The business's day now: the period picker's last day. */
  today: string;
  /** Whether the viewer works at some branches only: the figures are those branches', not the business's. */
  scoped: boolean;
}

/** The sums as the tab shows them: in the currency's units, with the average and the net worked out. */
export function purchaseSummaryOf(sums: PurchaseSums, currency: string): PurchaseSummary {
  const money = (value: number) => quantizeToCurrency(value, currency);
  const spent = money(sums.spent);
  const returnedAmount = money(sums.returnedAmount);
  return {
    currency,
    sales: sums.sales,
    spent,
    average: sums.sales > 0 ? money(spent / sums.sales) : 0,
    voided: sums.voided,
    returns: sums.returns,
    returnedAmount,
    net: money(spent - returnedAmount),
    firstAt: sums.firstAt ? sums.firstAt.toISOString() : null,
    lastAt: sums.lastAt ? sums.lastAt.toISOString() : null,
    ...(sums.owed !== undefined ? { owed: money(sums.owed) } : {}),
  };
}

/**
 * The last twelve months up to `today`, both ends counted: from the day after
 * the same date a year ago (29 February, which a year back lacks, reads as 1 March).
 * The tab's own period beside the lists' named ones, the usual "a year of
 * custom" a shop looks at.
 */
export function lastTwelveMonths(today: string): PurchaseDays {
  const [y, m, d] = today.split("-").map(Number);
  const yearAgo = new Date(Date.UTC(y! - 1, m! - 1, d!));
  const day = `${String(yearAgo.getUTCFullYear()).padStart(4, "0")}-${String(yearAgo.getUTCMonth() + 1).padStart(2, "0")}-${String(yearAgo.getUTCDate()).padStart(2, "0")}`;
  return { from: addDays(day, 1), to: today };
}

/**
 * Sales → All sales narrowed to this customer and the tab's period: its
 * `customer` filter and its `date` filter (two days joined by `_`). Every
 * date leaves the date out, so the list opens on all of them.
 */
export function customerSalesHref(customerId: string, days: PurchaseDays): string {
  const params = new URLSearchParams({ customer: customerId });
  if (days.from && days.to) params.set("date", `${days.from}_${days.to}`);
  return `/sales?${params.toString()}`;
}
