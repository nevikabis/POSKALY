import { quantizeToCurrency } from "./money";
import { packUnitPrice } from "./pack-units";

/**
 * CG-43 (D-496): a customer's contract prices, the rule every till and the server share (spec/vectors/contracts/
 * contract-price.json; the Android till ports it).
 *
 * A contract line prices a product (every variant without a line of its own), a variant, or a pack of the item, at a
 * price or a percent off the list price at the branch (before any group price), from an optional minimum quantity,
 * between two business days (`validTo` null: no end). For one sale line on a business day:
 *
 * 1. The lines that apply: the item's product; dated around the day; for a pack's sale line, the lines of that pack
 *    (naming no variant or the line's), its variant's and its product's; otherwise its variant's and its product's (a
 *    pack's line never prices the item's own unit); the minimum met (a pack's line counts packs, the others the item's
 *    own units: packs × factor).
 * 2. The most specific wins: pack, then variant, then product; then the higher minimum met; then the newest (the later
 *    `validFrom`, then the later line id, ids being time-sortable).
 * 3. Its price: a pack's line is one pack's price as is (a percent off the pack's list price: its own, else the list
 *    price × factor). A variant's or product's line prices one unit (a percent off the list price), and a pack sold
 *    under it is that × factor, at the currency's places, whatever the pack's own list price.
 *
 * The result is the item's price for the customer on that day: the group's price, the branch's and the pack's own price
 * give way to it. Options' changes go on top of it, as on any price. A gift card and a combo are never priced by contract.
 */

export interface ContractPriceLine {
  id: string;
  contractId: string;
  productId: string;
  variantId: string | null;
  packUnitId: string | null;
  /** One unit's (one pack's for a pack's line) agreed price; null: `percentOff` prices it. */
  price: number | null;
  percentOff: number | null;
  /** The least quantity of the sale line, in packs for a pack's line; null: any. */
  minQty: number | null;
  /** First business day it prices (YYYY-MM-DD). */
  validFrom: string;
  /** Last business day it prices; null: no end. */
  validTo: string | null;
}

export type ContractLevel = "pack" | "variant" | "product";

export interface ContractPricedItem {
  productId: string;
  variantId: string | null;
  /** The pack the sale line is in; null: the item's own unit. */
  pack: { id: string; factor: number; price?: number | null } | null;
  /** The sale line's quantity: packs for a pack's line. */
  qty: number;
  kind?: string | null;
}

export interface ContractMatch {
  line: ContractPriceLine;
  level: ContractLevel;
}

const LEVEL_RANK: Record<ContractLevel, number> = { pack: 3, variant: 2, product: 1 };
const lower = (value: string | null | undefined) => (value ? String(value).toLowerCase() : null);

/** Whether a line prices sales on `day` (YYYY-MM-DD strings compare as dates). */
export function contractLineInForce(line: Pick<ContractPriceLine, "validFrom" | "validTo">, day: string): boolean {
  return line.validFrom <= day && (line.validTo === null || line.validTo === undefined || line.validTo >= day);
}

function levelOf(line: ContractPriceLine, item: ContractPricedItem): ContractLevel | null {
  if (lower(line.productId) !== lower(item.productId)) return null;
  const variantId = lower(item.variantId);
  if (line.packUnitId) {
    if (!item.pack || lower(line.packUnitId) !== lower(item.pack.id)) return null;
    return line.variantId === null || lower(line.variantId) === variantId ? "pack" : null;
  }
  if (line.variantId) return lower(line.variantId) === variantId ? "variant" : null;
  return "product";
}

/** The contract line that prices the item on `day`, and how specific it is; null: none applies. */
export function contractLineFor(lines: readonly ContractPriceLine[] | null | undefined, item: ContractPricedItem, day: string): ContractMatch | null {
  if (!lines?.length || item.kind === "gift_card" || item.kind === "combo") return null;
  const factor = item.pack ? Number(item.pack.factor) || 0 : 1;
  let best: ContractMatch | null = null;
  for (const line of lines) {
    if (!contractLineInForce(line, day)) continue;
    const level = levelOf(line, item);
    if (!level) continue;
    const counted = level === "pack" || !item.pack ? item.qty : Math.round(item.qty * factor * 1e6) / 1e6;
    const min = line.minQty === null || line.minQty === undefined ? 0 : Number(line.minQty);
    if (counted + 1e-9 < min) continue;
    if (!best || better({ line, level }, best)) best = { line, level };
  }
  return best;
}

function better(a: ContractMatch, b: ContractMatch): boolean {
  if (LEVEL_RANK[a.level] !== LEVEL_RANK[b.level]) return LEVEL_RANK[a.level] > LEVEL_RANK[b.level];
  const minA = Number(a.line.minQty ?? 0);
  const minB = Number(b.line.minQty ?? 0);
  if (minA !== minB) return minA > minB;
  if (a.line.validFrom !== b.line.validFrom) return a.line.validFrom > b.line.validFrom;
  return a.line.id > b.line.id;
}

/** A price less a percent, to the currency (whole hundredths, as a group's discount: 10.00 less 10% is 9). */
function percentOffPrice(listPrice: number, percent: number, currency: string): number {
  return quantizeToCurrency((listPrice * (10_000 - Math.round(percent * 100))) / 10_000, currency);
}

/** One line's agreed price against a list price (per unit, or per pack for a pack's line). */
export function contractLinePrice(line: Pick<ContractPriceLine, "price" | "percentOff">, listPrice: number, currency: string): number {
  if (line.price !== null && line.price !== undefined) return quantizeToCurrency(Number(line.price), currency);
  return percentOffPrice(Number(listPrice) || 0, Number(line.percentOff) || 0, currency);
}

/**
 * What one unit (one pack for a pack's sale line) of the item costs the customer by contract on `day`, before any
 * options; null when no line applies. `shelfPrice` is one base unit's list price at the branch.
 */
export function contractPriceOf(input: {
  lines: readonly ContractPriceLine[] | null | undefined;
  item: ContractPricedItem;
  day: string;
  shelfPrice: number;
  currency: string;
}): (ContractMatch & { price: number }) | null {
  const match = contractLineFor(input.lines, input.item, input.day);
  if (!match) return null;
  const { pack } = input.item;
  if (!pack) return { ...match, price: contractLinePrice(match.line, input.shelfPrice, input.currency) };
  if (match.level === "pack") {
    const packList = packUnitPrice(input.shelfPrice, pack.factor, pack.price ?? null, input.currency);
    return { ...match, price: contractLinePrice(match.line, packList, input.currency) };
  }
  const unit = contractLinePrice(match.line, input.shelfPrice, input.currency);
  return { ...match, price: packUnitPrice(unit, pack.factor, null, input.currency) };
}
