import "server-only";

import { and, eq, gte, inArray, sql } from "drizzle-orm";
import { unstable_cache } from "next/cache";
import { storedId } from "@/lib/catalog/db-helpers";
import { db } from "@/lib/pg/client";
import { products, saleLines, sales } from "@/lib/pg/schema";

/** How far back the till looks to rank its categories. */
const USE_WINDOW_DAYS = 90;
/** How long a branch's ranking stands before it is read again. */
const USE_REFRESH_SECONDS = 600;

/**
 * How often each category's products were sold at a branch lately: sale
 * lines of sales that stand (not voided, not wholly returned) over the last
 * USE_WINDOW_DAYS, by the product's category. Lines, not units, so a product
 * sold by the kilo does not outrank one sold by the piece.
 */
async function readCategoryUse(locationId: string): Promise<Array<[string, number]>> {
  const since = new Date(Date.now() - USE_WINDOW_DAYS * 86_400_000);
  const rows = await db
    .select({ categoryId: products.categoryId, lines: sql<number>`count(*)::int` })
    .from(saleLines)
    .innerJoin(sales, eq(saleLines.saleId, sales._id))
    .innerJoin(products, eq(saleLines.productId, products._id))
    .where(and(eq(sales.locationId, storedId(locationId)), inArray(sales.status, ["completed", "partially_returned"]), gte(sales.soldAt, since)))
    .groupBy(products.categoryId);
  return rows.filter((row) => row.categoryId).map((row) => [String(row.categoryId), Number(row.lines)]);
}

/** The same, read again at most every USE_REFRESH_SECONDS per branch: every grid read asks for it. */
export const categoryUseAt = unstable_cache(readCategoryUse, ["pos-category-use"], { revalidate: USE_REFRESH_SECONDS });
