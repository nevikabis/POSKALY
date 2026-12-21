/**
 * BT W1 Wholesale (D-763; docs/business-types/04-wholesale.md "Customer type & terms"): the dealer network's pure rules,
 * shared by the store (`customer-network.ts`), the report (`network-reports.ts`) and their unit tests.
 *
 * The hierarchy: a Sub-dealer or a Retailer buys under a Dealer or a Distributor (its parent); a Dealer may buy under a
 * Distributor. A parent is any customer whose trade type may hold others (`PARENT_TRADES`); the chain never loops back.
 *
 * The price a wholesale customer pays, first that holds (written once here, applied by pricing):
 *
 *   1. contract   a customer contract's line for the product (till-core `contractPriceOf`, D-496): over everything;
 *   2. trade      the price list of the customer's trade type's terms (D-774 `trade_type_terms`, D-750): with
 *                 `wholesale.network` the list rides at the customer's own level (`placeTradeList`), so it is over the
 *                 group's list and price; without it, at the channel's level as D-750 placed it;
 *   3. group      the customer group's list, else its price or discount (CG3 Q39);
 *   4. list       the channel's list, the branch's list, else the product's base price.
 *
 * `pickNetworkPrice` is that order as a pure function, for the tests and the screens that explain a price.
 */

export const PARENT_TRADES: readonly string[] = Object.freeze(["dealer", "distributor"]);
export const CHILD_TRADES: readonly string[] = Object.freeze(["sub_dealer", "retailer", "dealer"]);

/** The deepest chain the network follows (a guard against bad data; a real network is 2 or 3 deep). */
export const MAX_NETWORK_DEPTH = 12;

/** Whether a customer of trade `parentTrade` may be the parent of one of trade `childTrade` (null: no trade given). */
export function parentAllowed(childTrade: string | null, parentTrade: string | null): { ok: true } | { ok: false; reason: string } {
  if (!parentTrade || !PARENT_TRADES.includes(parentTrade)) return { ok: false, reason: "The parent must be a Dealer or a Distributor" };
  if (childTrade === "distributor") return { ok: false, reason: "A Distributor buys under no one" };
  if (childTrade === "dealer" && parentTrade !== "distributor") return { ok: false, reason: "A Dealer buys only under a Distributor" };
  return { ok: true };
}

/**
 * Whether giving `customerId` the parent `parentId` would make a loop: walks up from the parent through `parentOf` (the
 * network as it is now) and fails on meeting the customer, or on a chain deeper than `MAX_NETWORK_DEPTH`.
 */
export function wouldCycle(parentOf: ReadonlyMap<string, string | null>, customerId: string, parentId: string | null): boolean {
  if (!parentId) return false;
  if (parentId === customerId) return true;
  let at: string | null | undefined = parentId;
  for (let depth = 0; at; depth += 1) {
    if (at === customerId || depth > MAX_NETWORK_DEPTH) return true;
    at = parentOf.get(at) ?? null;
  }
  return false;
}

/** The chain from a customer up to the top (the customer first). Stops on a loop or past the depth guard. */
export function chainOf(parentOf: ReadonlyMap<string, string | null>, customerId: string): string[] {
  const chain = [customerId];
  let at = parentOf.get(customerId) ?? null;
  while (at && !chain.includes(at) && chain.length <= MAX_NETWORK_DEPTH) {
    chain.push(at);
    at = parentOf.get(at) ?? null;
  }
  return chain;
}

/**
 * The customer a sale rolls up to in the report by dealer: the first in its chain (itself included) whose trade is
 * `trade`; null when none is. A Sub-dealer's sales count under its Dealer, a Dealer's under itself.
 */
export function rollUpTo(parentOf: ReadonlyMap<string, string | null>, tradeOf: ReadonlyMap<string, string | null>, customerId: string, trade: string): string | null {
  return chainOf(parentOf, customerId).find((id) => tradeOf.get(id) === trade) ?? null;
}

export type NetworkPriceSource = "contract" | "trade" | "group" | "list";

export interface NetworkPriceCandidates {
  contract?: number | null;
  trade?: number | null;
  group?: number | null;
  list: number;
}

/** The order above, pure: the first price given, with where it came from. */
export function pickNetworkPrice(candidates: NetworkPriceCandidates): { price: number; source: NetworkPriceSource } {
  const given = (value: number | null | undefined): value is number => typeof value === "number" && Number.isFinite(value) && value >= 0;
  if (given(candidates.contract)) return { price: candidates.contract, source: "contract" };
  if (given(candidates.trade)) return { price: candidates.trade, source: "trade" };
  if (given(candidates.group)) return { price: candidates.group, source: "group" };
  return { price: candidates.list, source: "list" };
}

export const NETWORK_PRICE_PRECEDENCE: readonly NetworkPriceSource[] = Object.freeze(["contract", "trade", "group", "list"]);
