import { and, asc, eq, gte, inArray, isNotNull, isNull, lte, or } from "drizzle-orm";
import { getDb } from "@/lib/pg/client";
import { MAX_SNAPSHOT_PRICE_LIST_ITEMS, priceListAssignments, priceListItems, priceLists } from "@/lib/pg/schema";
import type { Executor } from "@/lib/pg/transaction";
import { priceListLevelOf, type PriceListItemRow, type PriceListMoment, type PriceListRule } from "@/lib/till-core/pricing/price-list";
import { addDays, businessDay, businessMinuteOfDay, resolveTimeZone } from "@/lib/dates/business-time";
import { tenantHasFeature } from "@/lib/port-shims/entitlements";
import { isValidId } from "@/lib/ids";
import { placeTradeList } from "@/lib/wholesale/network/network-pricing"; // BT W1 (D-763)

/**
 * CG3 W2-T4 (Q39): what pricing reads of the business's price lists. A list prices a document while it is `active`, in
 * the document's currency, dated around its business day and for the customer, group, channel and branch (the rule that
 * picks among the lists is till-core's `priceListCandidates`, the same at every till). Their windows (weekday and hour)
 * are tested by that rule against `priceListMomentOf`'s clock.
 */

/** What `linePriceFor` takes: the lists that may apply to one document and the business's clock at it. */
export interface PriceListPricing {
  at: PriceListMoment;
  lists: readonly PriceListRule[];
  /** CG3 W3-T6: the customer's active membership benefit (`linePriceFor` applies a discount and names a member list "member"). */
  member?: null;
}

/** The business's day and minute of the day for an instant. */
export function priceListMomentOf(at: Date, timeZone: unknown): PriceListMoment {
  const zone = resolveTimeZone(timeZone);
  return { day: businessDay(at, zone), minute: businessMinuteOfDay(at, zone) };
}

type ListRow = typeof priceLists.$inferSelect;

async function ruleRows(listRows: readonly ListRow[], options: { productIds?: readonly string[] | null; executor: Executor }): Promise<PriceListRule[]> {
  if (listRows.length === 0) return [];
  const ids = listRows.map((row) => row._id);
  const productIds = options.productIds ? [...new Set(options.productIds.map((id) => String(id).toLowerCase()).filter(isValidId))] : null;
  const [assignments, items] = await Promise.all([
    options.executor
      .select({ listId: priceListAssignments.priceListId, kind: priceListAssignments.kind, target: priceListAssignments.target })
      .from(priceListAssignments)
      .where(and(inArray(priceListAssignments.priceListId, ids), isNull(priceListAssignments.removedAt))),
    productIds && productIds.length === 0
      ? Promise.resolve([])
      : options.executor
          .select({
            id: priceListItems._id,
            listId: priceListItems.priceListId,
            productId: priceListItems.productId,
            variantId: priceListItems.variantId,
            minQty: priceListItems.minQty,
            price: priceListItems.price,
            percentOff: priceListItems.percentOff,
          })
          .from(priceListItems)
          .where(and(inArray(priceListItems.priceListId, ids), ...(productIds ? [inArray(priceListItems.productId, productIds)] : [])))
          .orderBy(asc(priceListItems.priceListId), asc(priceListItems.productId), asc(priceListItems.minQty)),
  ]);
  const num = (value: unknown) => (value === null || value === undefined ? null : Number(value));
  return listRows.map((row) => {
    const own = assignments.filter((assignment) => assignment.listId === row._id);
    const targets = (kind: string) => own.filter((assignment) => assignment.kind === kind).map((assignment) => assignment.target);
    return {
      id: row._id,
      currency: row.currency,
      on: row.status === "active",
      validFrom: row.validFrom ? String(row.validFrom) : null,
      validTo: row.validTo ? String(row.validTo) : null,
      windows: (row.windows ?? []).map((window) => ({ days: [...window.days], from: window.from, to: window.to })),
      rulePercentOff: num(row.rulePercentOff),
      roundTo: num(row.roundTo),
      customerIds: targets("customer"),
      groupIds: targets("group"),
      channels: targets("channel"),
      branchIds: targets("branch"),
      items: items
        .filter((item) => item.listId === row._id)
        .map((item): PriceListItemRow => ({
          id: item.id,
          productId: item.productId,
          variantId: item.variantId ?? null,
          minQty: Number(item.minQty),
          price: num(item.price),
          percentOff: num(item.percentOff),
        })),
    };
  });
}

/**
 * The lists that may price one document, for `linePriceFor` (one read per document): active, in `currency`, dated around
 * `day`, and for this customer, their group, this channel and branch. `productIds` limits the rows read to the
 * document's products (null: every row of those lists). Empty `lists`: none applies.
 */
export async function priceListPricingFor(input: {
  customerId?: string | null;
  groupId?: string | null;
  channel: string;
  locationId: string;
  currency: string;
  at: PriceListMoment;
  productIds?: readonly string[] | null;
  executor?: Executor;
}): Promise<PriceListPricing> {
  const executor = input.executor ?? getDb();
  const listRows = await executor
    .select()
    .from(priceLists)
    .where(
      and(
        eq(priceLists.status, "active"),
        eq(priceLists.currency, input.currency.toUpperCase()),
        or(isNull(priceLists.validFrom), lte(priceLists.validFrom, input.at.day)),
        or(isNull(priceLists.validTo), gte(priceLists.validTo, input.at.day)),
      ),
    );
  // Read every row of a list only when it is for this document: the assignments decide.
  const withAssignments = await ruleRows(listRows, { productIds: [], executor });
  const context = { customerId: input.customerId ?? null, groupId: input.groupId ?? null, channel: input.channel, branchId: input.locationId };
  const mine = new Set(withAssignments.filter((list) => priceListLevelOf(list, context) !== null).map((list) => list.id));
  const lists = await ruleRows(listRows.filter((row) => mine.has(row._id)), { productIds: input.productIds ?? null, executor });
  return { at: input.at, lists };
}

/**
 * CG3 W3-T6 (SV26): a member's list as a rule at the channel level (after the customer's own and the group's lists, Q39), whoever it
 * is otherwise assigned to; null when the list is not active, not in this currency or gone.
 */
async function memberListRule(listId: string, input: { channel: string; currency: string; productIds?: readonly string[] | null; executor: Executor }): Promise<PriceListRule | null> {
  if (!isValidId(listId)) return null;
  const [row] = await input.executor
    .select()
    .from(priceLists)
    .where(and(eq(priceLists._id, listId.toLowerCase()), eq(priceLists.status, "active"), eq(priceLists.currency, input.currency.toUpperCase())))
    .limit(1);
  if (!row) return null;
  const [rule] = await ruleRows([row], { productIds: input.productIds ?? null, executor: input.executor });
  return rule ? { ...rule, customerIds: [], groupIds: [], branchIds: [], channels: [input.channel] } : null;
}

/** The plan feature the price lists sit behind (feature-catalogue.ts): a business without it prices as before. */
export const PRICE_LISTS_FEATURE = "sales.price_lists";

/**
 * What a document's callers (createSale, the quote, a draft, a restaurant tab) pass to `linePriceFor` as `priceLists`, once per
 * document before its line loop: the lists for the customer, group, channel and branch at `soldAt` (an offline sale's is when it
 * was rung up), or null while the plan does not have `sales.price_lists` (the pricing is then what it was). `timeZone` is the
 * business's (`settings.general.timezone`).
 */
export async function documentPriceLists(input: {
  customerId?: string | null;
  groupId?: string | null;
  channel: string;
  locationId: string;
  currency: string;
  soldAt: Date;
  timeZone: unknown;
  productIds?: readonly string[] | null;
  executor?: Executor;
}): Promise<PriceListPricing | null> {
  const { soldAt, timeZone, ...rest } = input;
  const at = priceListMomentOf(soldAt, timeZone);
  // BT port: no memberships in Posify (wave 6), so no member benefit rides with the lists.
  if (!(await tenantHasFeature(PRICE_LISTS_FEATURE))) return null;
  const listed = await priceListPricingFor({ ...rest, at });
  // BT HP2 (D-750): the customer's trade type's price list (hardware/trade-pricing.ts), at the channel level as a membership's.
  return withTradeList(listed, input, input.executor ?? getDb());
}

/** BT HP2 (D-750): the trade's list added to a document's lists (none: as they were). Loaded when needed, as the membership store is. */
async function withTradeList(pricing: PriceListPricing, input: { customerId?: string | null; channel: string; currency: string; productIds?: readonly string[] | null }, executor: Executor): Promise<PriceListPricing> {
  if (!input.customerId) return pricing;
  const listId = await (await import("../hardware/trade-pricing")).tradePriceListIdOf(input.customerId, executor);
  if (!listId || pricing.lists.some((list) => list.id === listId)) return pricing;
  const rule = await memberListRule(listId, { channel: input.channel, currency: input.currency, productIds: input.productIds ?? null, executor });
  // BT W1 (D-763): with the dealer network, the trade's list at the customer's own level (over the group's; contract over all).
  return rule ? { ...pricing, lists: [...pricing.lists, await placeTradeList(rule, input.customerId)] } : pricing;
}

/** One list on the wire a till reads: money, quantities and rates as decimal strings. */
export interface TillPriceList {
  id: string;
  currency: string;
  validFrom: string | null;
  validTo: string | null;
  windows: Array<{ days: number[]; from: number; to: number }>;
  rulePercentOff: string | null;
  roundTo: string | null;
  customerIds: string[];
  groupIds: string[];
  channels: string[];
  branchIds: string[];
  items: Array<{ id: string; productId: string; variantId: string | null; minQty: string; price: string | null; percentOff: string | null }>;
}

const dec = (value: number | null, places: number) => (value === null ? null : value.toFixed(places));

export function tillPriceListOf(rule: PriceListRule): TillPriceList {
  return {
    id: rule.id,
    currency: rule.currency,
    validFrom: rule.validFrom,
    validTo: rule.validTo,
    windows: rule.windows.map((window) => ({ days: [...window.days], from: window.from, to: window.to })),
    rulePercentOff: dec(rule.rulePercentOff, 4),
    roundTo: dec(rule.roundTo, 4),
    customerIds: [...rule.customerIds],
    groupIds: [...rule.groupIds],
    channels: [...rule.channels],
    branchIds: [...rule.branchIds],
    items: rule.items.map((item) => ({ id: item.id, productId: item.productId, variantId: item.variantId, minQty: item.minQty.toFixed(6), price: dec(item.price, 4), percentOff: dec(item.percentOff, 4) })),
  };
}

/**
 * The lists a till carries for its branch and channel, for the snapshot (online and offline): active lists not ended by
 * `today` less a day (the till's own clock may be a day behind), for the till's branch and channel, for any customer group,
 * or for one of the snapshot's customers (`customerIds`). Lists are carried whole, smallest first, until the budget of
 * rows is spent; the ids of those that did not fit come back in `onlineListIds`: a sale that wanted one is priced again on
 * the server and held for review when its total differs (as a contract customer past the budget is, D-496).
 */
export async function tillPriceListsFor(input: {
  locationId: string;
  channel: string;
  customerIds?: readonly string[];
  today: string;
  budget?: number;
  executor?: Executor;
}): Promise<{ lists: TillPriceList[]; onlineListIds: string[] }> {
  const executor = input.executor ?? getDb();
  const from = addDays(input.today, -1);
  const listRows = await executor
    .select()
    .from(priceLists)
    .where(and(eq(priceLists.status, "active"), or(isNull(priceLists.validTo), gte(priceLists.validTo, from))))
    .orderBy(asc(priceLists._id));
  if (listRows.length === 0) return { lists: [], onlineListIds: [] };
  const customerIds = new Set((input.customerIds ?? []).map((id) => String(id).toLowerCase()));
  const shell = await ruleRows(listRows, { productIds: [], executor });
  const wanted = shell.filter(
    (list) =>
      list.groupIds.length > 0 ||
      list.customerIds.some((id) => customerIds.has(id.toLowerCase())) ||
      list.channels.some((channel) => channel.toLowerCase() === input.channel.toLowerCase()) ||
      list.branchIds.some((id) => id.toLowerCase() === input.locationId.toLowerCase()),
  );
  if (wanted.length === 0) return { lists: [], onlineListIds: [] };
  const counts = await executor
    .select({ listId: priceListItems.priceListId })
    .from(priceListItems)
    .where(inArray(priceListItems.priceListId, wanted.map((list) => list.id)));
  const size = new Map<string, number>();
  for (const row of counts) size.set(row.listId, (size.get(row.listId) ?? 0) + 1);
  let room = input.budget ?? MAX_SNAPSHOT_PRICE_LIST_ITEMS;
  const carried: string[] = [];
  const online: string[] = [];
  for (const list of [...wanted].sort((a, b) => (size.get(a.id) ?? 0) - (size.get(b.id) ?? 0) || (a.id < b.id ? -1 : 1))) {
    const rows = size.get(list.id) ?? 0;
    if (rows > room) online.push(list.id);
    else {
      room -= rows;
      carried.push(list.id);
    }
  }
  const full = await ruleRows(listRows.filter((row) => carried.includes(row._id)), { productIds: null, executor });
  return { lists: full.map(tillPriceListOf), onlineListIds: online };
}
