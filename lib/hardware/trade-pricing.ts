import { eq } from "drizzle-orm";
import { db } from "@/lib/pg/client";
import { customers, priceLists, tradeTypeTerms } from "@/lib/pg/schema";
import type { Executor } from "@/lib/pg/transaction";
import { tradeTypesOn } from "@/lib/customers/trade-types";
import { isValidId } from "@/lib/ids";

/**
 * BT Wave 2 Lane HP2 (D-750): the price list of a customer's trade type (D-774 `trade_type_terms.price_list_id`), read by
 * the documents' price resolver (`price-lists/price-list-pricing.ts` `documentPriceLists`, one call): a Contractor or a
 * Garage is priced by their trade's list at the till, on a quotation and on a sales order, after their own list and their
 * group's (the trade's list rides at the channel level, as a membership's does).
 *
 * Null when the customer has no trade, the trade names no active list, or trade types are switched off.
 */
export async function tradePriceListIdOf(customerId: string | null | undefined, executor: Executor = db): Promise<string | null> {
  if (!customerId || !isValidId(customerId)) return null;
  const [row] = await executor
    .select({ tradeType: customers.tradeType, listId: tradeTypeTerms.priceListId, listStatus: priceLists.status })
    .from(customers)
    .innerJoin(tradeTypeTerms, eq(tradeTypeTerms.tradeType, customers.tradeType))
    .innerJoin(priceLists, eq(priceLists._id, tradeTypeTerms.priceListId))
    .where(eq(customers._id, customerId.toLowerCase()))
    .limit(1);
  if (!row?.listId || row.listStatus !== "active") return null;
  return (await tradeTypesOn()) ? String(row.listId) : null;
}
