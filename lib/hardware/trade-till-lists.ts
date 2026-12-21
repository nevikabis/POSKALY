import { and, asc, eq, inArray, isNotNull } from "drizzle-orm";
import { getDb } from "@/lib/pg/client";
import { customers, MAX_SNAPSHOT_PRICE_LIST_ITEMS, priceListItems, priceLists, tradeTypeTerms } from "@/lib/pg/schema";
import type { Executor } from "@/lib/pg/transaction";
import { tradeTypesOn } from "@/lib/customers/trade-types";
import type { TillPriceList } from "@/lib/price-lists/price-list-pricing";

/**
 * BT HF (D-761; 08-hardware.md "Contractor, Builder, Engineer"): the trade's price list (D-750 `tradePriceListIdOf`) in the
 * till's offline price lists, so an offline sale to a Contractor gets the price the server gives them online.
 *
 * Online the server adds the trade's list to the customer's at the channel level (price-list-pricing.ts `withTradeList`).
 * The till's lists match a customer by id only, so offline the trade's customers are named on their trade's list
 * (`customerIds`). A customer who has a list of their own or their group's among the carried lists is left off (the server
 * prices them by that one first); the rest have no list above the channel's, where the trade's list stands online. A trade
 * list the till does not carry yet is added whole (its rows count against the snapshot's budget; past it, the list is
 * priced online only, `onlineListIds`, as any list too big to carry).
 *
 * Pure past the reads (`withTradeCustomers`) so the web and the pg tests check the same rule.
 */

export interface TradeCustomerRow {
  customerId: string;
  groupId: string | null;
  listId: string;
}

/** The carried lists with each trade customer named on their trade's list (pure). */
export function withTradeCustomers(lists: readonly TillPriceList[], trade: readonly TradeCustomerRow[], extra: readonly TillPriceList[] = []): TillPriceList[] {
  const lower = (value: string) => value.toLowerCase();
  const all = [...lists, ...extra.filter((list) => !lists.some((carried) => carried.id === list.id))];
  const byList = new Map<string, string[]>();
  for (const row of trade) {
    const own = all.some((list) => list.id !== row.listId && list.customerIds.some((id) => lower(id) === lower(row.customerId)));
    const group = row.groupId !== null && all.some((list) => list.id !== row.listId && list.groupIds.some((id) => lower(id) === lower(row.groupId!)));
    if (own || group) continue;
    byList.set(row.listId, [...(byList.get(row.listId) ?? []), row.customerId]);
  }
  return all.flatMap((list) => {
    const named = byList.get(list.id);
    const isExtra = !lists.some((carried) => carried.id === list.id);
    if (!named) return isExtra ? [] : [list];
    const customerIds = [...list.customerIds];
    for (const id of named) if (!customerIds.some((have) => lower(have) === lower(id))) customerIds.push(id);
    return [{ ...list, customerIds }];
  });
}

const dec = (value: unknown, places: number) => (value === null || value === undefined ? null : Number(value).toFixed(places));

/** The trade's customers among `customerIds` and their trade's active list (none while trade types are off). */
export async function tradeCustomerRows(customerIds: readonly string[], executor: Executor = getDb()): Promise<TradeCustomerRow[]> {
  const ids = [...new Set(customerIds.map((id) => String(id).toLowerCase()))];
  if (ids.length === 0 || !(await tradeTypesOn())) return [];
  const rows = await executor
    .select({ customerId: customers._id, groupId: customers.groupId, listId: tradeTypeTerms.priceListId })
    .from(customers)
    .innerJoin(tradeTypeTerms, eq(tradeTypeTerms.tradeType, customers.tradeType))
    .innerJoin(priceLists, eq(priceLists._id, tradeTypeTerms.priceListId))
    .where(and(inArray(customers._id, ids), isNotNull(customers.tradeType), eq(priceLists.status, "active")));
  return rows.filter((row) => row.listId).map((row) => ({ customerId: String(row.customerId), groupId: row.groupId ? String(row.groupId) : null, listId: String(row.listId) }));
}

/** A trade list the till does not carry, whole, with no targets of its own (the trade's customers are named on it). */
async function tillListsOf(listIds: readonly string[], executor: Executor): Promise<TillPriceList[]> {
  if (listIds.length === 0) return [];
  const [rows, items] = await Promise.all([
    executor.select().from(priceLists).where(and(inArray(priceLists._id, [...listIds]), eq(priceLists.status, "active"))),
    executor
      .select()
      .from(priceListItems)
      .where(inArray(priceListItems.priceListId, [...listIds]))
      .orderBy(asc(priceListItems.priceListId), asc(priceListItems.productId), asc(priceListItems.minQty)),
  ]);
  return rows.map((row) => ({
    id: String(row._id),
    currency: row.currency,
    validFrom: row.validFrom ? String(row.validFrom) : null,
    validTo: row.validTo ? String(row.validTo) : null,
    windows: (row.windows ?? []).map((window) => ({ days: [...window.days], from: window.from, to: window.to })),
    rulePercentOff: dec(row.rulePercentOff, 4),
    roundTo: dec(row.roundTo, 4),
    customerIds: [],
    groupIds: [],
    channels: [],
    branchIds: [],
    items: items
      .filter((item) => item.priceListId === row._id)
      .map((item) => ({
        id: String(item._id),
        productId: String(item.productId),
        variantId: item.variantId ? String(item.variantId) : null,
        minQty: dec(item.minQty, 6)!,
        price: dec(item.price, 4),
        percentOff: dec(item.percentOff, 4),
      })),
  }));
}

/** The till snapshot's price lists with the trades' lists in them (pos-snapshot.ts, one call). */
export async function withTradeTillLists(
  base: { lists: TillPriceList[]; onlineListIds: string[] },
  input: { customerIds: readonly string[]; executor?: Executor },
): Promise<{ lists: TillPriceList[]; onlineListIds: string[] }> {
  const executor = input.executor ?? getDb();
  const trade = await tradeCustomerRows(input.customerIds, executor);
  if (trade.length === 0) return base;
  const missing = [...new Set(trade.map((row) => row.listId))].filter((id) => !base.lists.some((list) => list.id === id) && !base.onlineListIds.includes(id));
  const fetched = await tillListsOf(missing, executor);
  let room = MAX_SNAPSHOT_PRICE_LIST_ITEMS - base.lists.reduce((sum, list) => sum + list.items.length, 0);
  const extra: TillPriceList[] = [];
  const online = [...base.onlineListIds];
  for (const list of fetched) {
    if (list.items.length > room) online.push(list.id);
    else {
      room -= list.items.length;
      extra.push(list);
    }
  }
  const carried = trade.filter((row) => !online.includes(row.listId));
  return { lists: withTradeCustomers(base.lists, carried, extra), onlineListIds: online };
}
