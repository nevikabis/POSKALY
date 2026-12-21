import { bestPriceListPerLevel, priceListCandidates, type PriceListMatch, type PriceListMoment, type PriceListRule } from "@/lib/till-core/pricing/price-list";
import { quantizeToCurrency } from "@/lib/intl/money";
import { contractPriceOf, type ContractPriceLine } from "@/lib/till-core/contract-prices";

/**
 * BT port wave 2: posmic's catalog/line-price, cut to what Posify has. One line's price for its customer: the customer's
 * own list, their group's list, the group's price or discount, the channel's list, the branch's list, then the base
 * price (posmic's Q39 order). Per level the lowest list price wins; a list prices only inside its dates and schedule,
 * and by the highest tier the line's quantity reaches (till-core's `priceListCandidates`).
 *
 * BT port wave 3: a B2B contract line for the item on the document's day wins over every list (till-core's
 * `contractPriceOf`, a percent off coming off the item's own price), as in posmic.
 *
 * Left out (Posify has none): membership benefits (wave 6), pack units, restaurant
 * channel prices, branch prices.
 */

export type PriceSource = "base" | "group_price" | "group_discount" | "price_list" | "contract" | "member";

/** The lists that may price one document and the business's clock at it (`priceListPricingFor`). */
export interface PriceListPricing {
  at: PriceListMoment;
  lists: readonly PriceListRule[];
  member?: unknown;
}

export interface LinePriceInput {
  item: {
    productId: string;
    variantId: string | null;
    kind?: string | null;
    /** The product's (or variant's) own price. */
    basePrice: number;
    groupPrices?: ReadonlyArray<{ groupId: string; price: number }> | null;
  };
  qty: number;
  context: { channel: string; source?: string; customerId: string | null; locationId: string };
  customer?: { groupId: string | null; discountPercent?: number | null } | null;
  contract?: { day: string; lines: readonly ContractPriceLine[] } | null;
  currency: string;
  priceLists?: PriceListPricing | null;
}

export interface LinePrice {
  price: number;
  source: PriceSource;
  listPrice: number;
  contract: { contractId: string; lineId: string } | null;
  priceList?: { listId: string; level: PriceListMatch["level"]; via: PriceListMatch["via"]; minQty: number | null } | null;
}

/** The base stage: the group's price, else the group's discount off the item's price, else the item's price. */
function chainOf(input: LinePriceInput): { unitPrice: number; source: PriceSource } {
  const groupId = input.customer?.groupId ?? null;
  const groupPrice = groupId ? input.item.groupPrices?.find((entry) => entry.groupId === groupId) : undefined;
  if (groupPrice) return { unitPrice: groupPrice.price, source: "group_price" };
  const percent = Number(input.customer?.discountPercent ?? 0);
  if (groupId && percent > 0) return { unitPrice: quantizeToCurrency((input.item.basePrice * (100 - percent)) / 100, input.currency), source: "group_discount" };
  return { unitPrice: input.item.basePrice, source: "base" };
}

/** Every price list that prices the line, the winner (by Q39's order alone) first: the "Check a price" preview's rows. */
export function linePriceListCandidates(input: LinePriceInput): PriceListMatch[] {
  if (!input.priceLists?.lists.length) return [];
  return priceListCandidates({
    lists: input.priceLists.lists,
    item: { productId: input.item.productId, variantId: input.item.variantId, pack: null, qty: input.qty, kind: input.item.kind ?? null },
    context: { customerId: input.context.customerId, groupId: input.customer?.groupId ?? null, channel: input.context.channel, branchId: input.context.locationId },
    at: input.priceLists.at,
    shelfPrice: input.item.basePrice,
    currency: input.currency,
  });
}

export function linePriceFor(input: LinePriceInput): LinePrice {
  const chain = chainOf(input);
  const best = bestPriceListPerLevel(linePriceListCandidates(input));
  const groupHeld = chain.source === "group_price" || chain.source === "group_discount";
  const listed = best.customer ?? best.group ?? (groupHeld ? null : (best.channel ?? best.branch ?? null));
  const listPrice = listed ? listed.price : chain.unitPrice;
  const priceList = listed ? { listId: listed.listId, level: listed.level, via: listed.via, minQty: listed.minQty } : null;
  if (input.contract?.lines.length) {
    const priced = contractPriceOf({
      lines: input.contract.lines,
      item: { productId: input.item.productId, variantId: input.item.variantId, pack: null, qty: input.qty, kind: input.item.kind ?? null },
      day: input.contract.day,
      shelfPrice: input.item.basePrice,
      currency: input.currency,
    });
    if (priced) return { price: priced.price, source: "contract", listPrice, contract: { contractId: priced.line.contractId, lineId: priced.line.id }, priceList: null };
  }
  return { price: listPrice, source: listed ? "price_list" : chain.source, listPrice, contract: null, priceList };
}
