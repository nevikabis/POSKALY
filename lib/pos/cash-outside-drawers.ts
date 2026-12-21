import "server-only";

import { and, eq, gte, inArray, isNull, lt, ne, sql, type SQL } from "drizzle-orm";
import { idOf } from "@/lib/accounting/books-db";
import { quantizeToCurrency } from "@/lib/intl/money";
import { db } from "@/lib/pg/client";
import { sales, saleTenders } from "@/lib/pg/schema";

/**
 * Cash the tills took with no drawer open (shift audit R1, G3): a till sale
 * sold "without a shift" tags none of its tenders with a session, so its cash
 * is in no drawer's expected figure and no Z count checks it. The till report
 * shows it beside the drawers, so the money is still seen.
 */
export interface CashOutsideDrawers {
  /** Till sales with cash in no drawer. */
  salesCount: number;
  /** That cash (amounts paid; change already left out). */
  cash: number;
}

export interface CashOutsideDrawersQuery {
  /** The branches read: these, or (null / absent) every one. */
  locationIds?: readonly string[] | null;
  registerId?: string | null;
  cashierId?: string | null;
  start: Date;
  end: Date;
}

/** The tenders counted: cash at a till sale in the period, not voided, tagged with no drawer. Apart so a unit test reads it without a database. */
export function cashOutsideDrawersCondition(query: CashOutsideDrawersQuery): SQL {
  const { locationIds, registerId, cashierId } = query;
  return and(
    locationIds ? (locationIds.length ? inArray(sales.locationId, locationIds.map(idOf)) : sql`false`) : undefined,
    registerId ? eq(sales.registerId, idOf(registerId)) : undefined,
    cashierId ? eq(sales.cashierId, idOf(cashierId)) : undefined,
    eq(sales.channel, "pos"),
    ne(sales.status, "voided"),
    gte(sales.soldAt, query.start),
    lt(sales.soldAt, query.end),
    eq(saleTenders.method, "cash"),
    isNull(saleTenders.sessionId),
  )!;
}

export async function cashOutsideDrawers(params: CashOutsideDrawersQuery & { currency: string }): Promise<CashOutsideDrawers> {
  const [row] = await db
    .select({
      // One count per sale, however many cash tenders it had.
      salesCount: sql<number>`count(distinct ${sales._id})`.mapWith(Number),
      cash: sql<number>`coalesce(sum(${saleTenders.amount}), 0)`.mapWith(Number),
    })
    .from(saleTenders)
    .innerJoin(sales, eq(sales._id, saleTenders.saleId))
    .where(cashOutsideDrawersCondition(params));
  return { salesCount: row?.salesCount ?? 0, cash: quantizeToCurrency(row?.cash ?? 0, params.currency) };
}
