import { quantizeToCurrency, roundHalfUp } from "../money";
import { packUnitPrice } from "../pack-units";

/**
 * CG3 W2-T4 (G3.3, G4.5, G6.5, Q39): price lists, the rule every till and the server share (spec/vectors/price-lists.json;
 * the Android till ports it).
 *
 * A list is one entity: a currency, a validity (dates and, optionally, weekday and hour windows), who it is for, and its
 * prices: rows per product (or variant) with quantity tiers, and a rule for every product with no row ("base less 10%,
 * rounded to 0.05"). For one sale line at one moment:
 *
 * 1. Lists that apply: on; in the line's currency; the day inside `validFrom`..`validTo`; the moment inside a window when
 *    the list has any; and the context matches who it is for (below).
 * 2. A list's level for the context: `customer` (the customer is named), `group` (their group is), `channel` (the sale's
 *    channel is, and the branch too when the list names branches), `branch` (the list names no channel and the branch is
 *    named). A list naming nobody applies to nobody. The highest level the list matches is its level.
 * 3. A list's price for the item: the item's own rows (a variant's rows first, else the product's); of those the highest
 *    tier whose `minQty` the line reaches (a pack's line counts packs × factor); a price as is, or a percent off the shelf
 *    price (the base stage's); with no row that fits, the list's rule. A gift card and a combo are never priced by a list.
 * 4. Per level the lowest price wins (then the smaller list id); across levels the order is Q39's: customer, group,
 *    channel, branch. `priceListCandidates` lists them in that order; the server's `linePriceFor` interleaves the group
 *    price and discount of the customer's group between group and channel (contract > customer list > group list > group
 *    price > channel list > branch list > base), then the best promotion goes on top.
 *
 * A pack's price is the unit's price × factor at the currency's places, whatever the pack's own price.
 */

export const PRICE_LIST_LEVELS = ["customer", "group", "channel", "branch"] as const;
export type PriceListLevel = (typeof PRICE_LIST_LEVELS)[number];

/** A weekday and hour window: ISO weekdays (Monday 1 to Sunday 7), minutes since midnight, `from` < `to` <= 1440 (`to` excluded). */
export interface PriceListWindow {
  days: readonly number[];
  from: number;
  to: number;
}

export interface PriceListItemRow {
  id: string;
  productId: string;
  /** Null: the product, every variant without a row of its own. */
  variantId: string | null;
  /** The least quantity of the sale line, in the item's own units; 1 for the first tier. */
  minQty: number;
  /** One unit's price; null: `percentOff` prices it. */
  price: number | null;
  /** Percent off the shelf price; null: `price` prices it. */
  percentOff: number | null;
}

/** One list as a till carries it and the resolver reads it. */
export interface PriceListRule {
  id: string;
  currency: string;
  /** Status `active` (a turned-off list is not carried, and prices nothing if it is). */
  on: boolean;
  validFrom: string | null;
  validTo: string | null;
  /** No windows: every day and hour. */
  windows: readonly PriceListWindow[];
  /** Products without a row: this percent off the shelf price; null: no rule (such a product is not on the list). */
  rulePercentOff: number | null;
  /** Round a rule's price to a multiple of this (0.05); null: the currency's places. */
  roundTo: number | null;
  customerIds: readonly string[];
  groupIds: readonly string[];
  channels: readonly string[];
  branchIds: readonly string[];
  items: readonly PriceListItemRow[];
}

/** The business's clock at the sale: its day (YYYY-MM-DD) and the minutes since midnight. */
export interface PriceListMoment {
  day: string;
  minute: number;
}

export interface PriceListContext {
  customerId: string | null;
  groupId: string | null;
  channel: string;
  branchId: string;
}

export interface PriceListItemInput {
  productId: string;
  variantId: string | null;
  /** The pack the line is in; null: the item's own unit. */
  pack: { factor: number } | null;
  /** The sale line's quantity: packs for a pack's line. */
  qty: number;
  kind?: string | null;
}

export interface PriceListMatch {
  /** One unit's (one pack's) price. */
  price: number;
  listId: string;
  level: PriceListLevel;
  via: "item" | "rule";
  /** The row that priced it; null for the rule. */
  itemId: string | null;
  /** The tier reached (the row's `minQty`); null for the rule. */
  minQty: number | null;
}

const LEVEL_RANK: Record<PriceListLevel, number> = { customer: 0, group: 1, channel: 2, branch: 3 };
const lower = (value: string | null | undefined) => (value ? String(value).toLowerCase() : null);
const has = (list: readonly string[], value: string | null | undefined) => {
  const wanted = lower(value);
  return wanted !== null && list.some((entry) => lower(entry) === wanted);
};

/** ISO weekday (Monday 1 to Sunday 7) of a business day. */
export function isoWeekdayOf(day: string): number {
  const weekday = new Date(`${day}T00:00:00Z`).getUTCDay();
  return weekday === 0 ? 7 : weekday;
}

/** Whether a list is on, dated and timed for the moment (not whether it is for the customer). */
export function priceListInForce(list: Pick<PriceListRule, "on" | "validFrom" | "validTo" | "windows">, moment: PriceListMoment): boolean {
  if (!list.on) return false;
  if (list.validFrom && list.validFrom > moment.day) return false;
  if (list.validTo && list.validTo < moment.day) return false;
  if (list.windows.length === 0) return true;
  const weekday = isoWeekdayOf(moment.day);
  return list.windows.some((window) => window.days.includes(weekday) && window.from <= moment.minute && moment.minute < window.to);
}

/** The highest level the list matches for the context; null: it is not for this customer, channel and branch. */
export function priceListLevelOf(list: Pick<PriceListRule, "customerIds" | "groupIds" | "channels" | "branchIds">, context: PriceListContext): PriceListLevel | null {
  if (has(list.customerIds, context.customerId)) return "customer";
  if (has(list.groupIds, context.groupId)) return "group";
  if (list.channels.length > 0) {
    const channelOk = list.channels.some((channel) => channel.toLowerCase() === context.channel.toLowerCase());
    return channelOk && (list.branchIds.length === 0 || has(list.branchIds, context.branchId)) ? "channel" : null;
  }
  return has(list.branchIds, context.branchId) ? "branch" : null;
}

/** A price less a percent, to the currency (whole hundredths, as a contract's and a group's). */
function percentOffPrice(price: number, percent: number, currency: string): number {
  return quantizeToCurrency((price * (10_000 - Math.round(percent * 100))) / 10_000, currency);
}

function roundedTo(price: number, step: number | null, currency: string): number {
  if (!step || !(step > 0)) return quantizeToCurrency(price, currency);
  return quantizeToCurrency(roundHalfUp(price / step, 0) * step, currency);
}

/** The tier of the rows for the item: the highest `minQty` the counted quantity reaches. */
function tierFor(rows: readonly PriceListItemRow[], counted: number): PriceListItemRow | null {
  let best: PriceListItemRow | null = null;
  for (const row of rows) {
    if (counted + 1e-9 < row.minQty) continue;
    if (!best || row.minQty > best.minQty || (row.minQty === best.minQty && row.id > best.id)) best = row;
  }
  return best;
}

/** What one list asks for one unit of the item (not yet × a pack's factor), or null: the item is not on the list. */
function unitPriceOnList(list: PriceListRule, item: PriceListItemInput, counted: number, shelfPrice: number, currency: string): Omit<PriceListMatch, "listId" | "level"> | null {
  const productId = lower(item.productId);
  const variantId = lower(item.variantId);
  const own = list.items.filter((row) => lower(row.productId) === productId);
  const variantRows = variantId ? own.filter((row) => lower(row.variantId) === variantId) : [];
  const productRows = own.filter((row) => row.variantId === null);
  const row = tierFor(variantRows, counted) ?? tierFor(productRows, counted);
  if (row) {
    const price = row.price !== null ? quantizeToCurrency(row.price, currency) : percentOffPrice(shelfPrice, row.percentOff ?? 0, currency);
    return { price, via: "item", itemId: row.id, minQty: row.minQty };
  }
  if (list.rulePercentOff !== null && list.rulePercentOff !== undefined) {
    return { price: roundedTo(percentOffPrice(shelfPrice, list.rulePercentOff, currency), list.roundTo, currency), via: "rule", itemId: null, minQty: null };
  }
  return null;
}

/**
 * Every list that prices the item for the context at the moment, one candidate each, the winner first: by level (customer,
 * group, channel, branch), then the lowest price, then the smaller list id. `shelfPrice` is one base unit's price at the
 * branch (the base stage's).
 */
export function priceListCandidates(input: {
  lists: readonly PriceListRule[] | null | undefined;
  item: PriceListItemInput;
  context: PriceListContext;
  at: PriceListMoment;
  shelfPrice: number;
  currency: string;
}): PriceListMatch[] {
  const { item } = input;
  if (!input.lists?.length || item.kind === "gift_card" || item.kind === "combo") return [];
  const factor = item.pack ? Number(item.pack.factor) || 0 : 1;
  const counted = item.pack ? Math.round(item.qty * factor * 1e6) / 1e6 : item.qty;
  const currency = input.currency.toUpperCase();
  const out: PriceListMatch[] = [];
  for (const list of input.lists) {
    if (list.currency.toUpperCase() !== currency || !priceListInForce(list, input.at)) continue;
    const level = priceListLevelOf(list, input.context);
    if (!level) continue;
    const unit = unitPriceOnList(list, item, counted, input.shelfPrice, input.currency);
    if (!unit) continue;
    const price = item.pack ? packUnitPrice(unit.price, factor, null, input.currency) : unit.price;
    out.push({ ...unit, price, listId: list.id, level });
  }
  return out.sort((a, b) => LEVEL_RANK[a.level] - LEVEL_RANK[b.level] || a.price - b.price || (a.listId < b.listId ? -1 : a.listId > b.listId ? 1 : 0));
}

/** The best candidate of each level (the lowest price there). */
export function bestPriceListPerLevel(candidates: readonly PriceListMatch[]): Partial<Record<PriceListLevel, PriceListMatch>> {
  const best: Partial<Record<PriceListLevel, PriceListMatch>> = {};
  for (const candidate of candidates) {
    const held = best[candidate.level];
    if (!held || candidate.price < held.price || (candidate.price === held.price && candidate.listId < held.listId)) best[candidate.level] = candidate;
  }
  return best;
}

/** The winning price list for the item by Q39's level order alone (no group price in between); null: none applies. */
export function priceListPriceOf(input: Parameters<typeof priceListCandidates>[0]): PriceListMatch | null {
  return priceListCandidates(input)[0] ?? null;
}
