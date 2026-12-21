import { quantizeToCurrency } from "../../intl/money";

/**
 * BT W3 Wholesale (D-765): a supplier scheme's arithmetic, pure (no database), shared by the sale's accrual, the return's
 * reversal, the claim and the report. Quantities to 6 places (`numeric(20,6)`), money to the currency.
 *
 *   free goods   buy 10 get 1: the till's offer takes the free unit's price off the line, so the customer pays for 10 of
 *                the 11 that leave the shelf. The supplier owes its share of the free units AT COST:
 *                free units = what the offer took off ÷ the unit price; owed = free units × unit cost × supplier %.
 *   rate         a percent off the price at the till; the supplier owes its share of that discount (at the price).
 *
 * A return takes back its part of the line: cumulative, so returning a line in three parts reverses exactly what was
 * accrued, never a cent more (the last part takes the rest).
 */

export interface FreeGoodsHint {
  productId: string;
  productName: string;
  schemeName: string;
  freeQty: number;
}

export type SchemeKind = "free_goods" | "rate";

export interface SchemeTerms {
  kind: SchemeKind;
  buyQty: number | null;
  getQty: number | null;
  ratePercent: number | null;
  supplierSharePercent: number;
}

export const roundQty = (value: number) => Math.round((Number(value) || 0) * 1e6) / 1e6;

/** Free units missing from the cart's next buy X get Y set. */
export function freeUnitsToAdd(qty: number, buyQty: number, getQty: number): number {
  if (!(buyQty > 0 && getQty > 0 && qty >= buyQty)) return 0;
  const set = buyQty + getQty;
  const rest = roundQty(qty - Math.floor(qty / set) * set);
  return rest >= buyQty ? roundQty(set - rest) : 0;
}
const DAY = /^\d{4}-\d{2}-\d{2}$/;

export interface SchemeInput {
  name: string;
  supplierId: string;
  kind: SchemeKind;
  buyQty?: number | null;
  getQty?: number | null;
  ratePercent?: number | null;
  supplierSharePercent: number;
  startsOn: string;
  endsOn: string;
  productIds: readonly string[];
  note?: string | null;
}

/** Field errors of a scheme as typed (empty: valid). The shop's share is what the supplier's leaves. */
export function schemeInputProblems(input: SchemeInput): Record<string, string[]> {
  const errors: Record<string, string[]> = {};
  const add = (field: string, message: string) => (errors[field] ??= []).push(message);
  const name = String(input.name ?? "").trim();
  if (!name) add("name", "Name the scheme");
  else if (name.length > 120) add("name", "At most 120 characters");
  if (input.kind !== "free_goods" && input.kind !== "rate") add("kind", "Free goods or a rate");
  if (input.kind === "free_goods") {
    if (!(Number(input.buyQty) > 0)) add("buyQty", "How many to buy, above 0");
    if (!(Number(input.getQty) > 0)) add("getQty", "How many free, above 0");
  }
  if (input.kind === "rate" && !(Number(input.ratePercent) > 0 && Number(input.ratePercent) <= 100)) add("ratePercent", "A percent above 0, at most 100");
  const share = Number(input.supplierSharePercent);
  if (!Number.isFinite(share) || share < 0 || share > 100) add("supplierSharePercent", "The supplier's share: 0 to 100 percent");
  if (!DAY.test(String(input.startsOn ?? ""))) add("startsOn", "Choose a day");
  if (!DAY.test(String(input.endsOn ?? ""))) add("endsOn", "Choose a day");
  else if (DAY.test(String(input.startsOn ?? "")) && input.endsOn < input.startsOn) add("endsOn", "On or after the first day");
  if (!input.productIds?.length) add("productIds", "Choose at least one product");
  else if (new Set(input.productIds).size !== input.productIds.length) add("productIds", "A product is named twice");
  if (input.note && input.note.length > 500) add("note", "At most 500 characters");
  return errors;
}

/** The shop's share: 100 − the supplier's, to 4 places (`numeric(9,4)`). */
export function shopShareOf(supplierSharePercent: number): number {
  return Math.round((100 - Number(supplierSharePercent)) * 1e4) / 1e4;
}

/**
 * The offer the till applies for a scheme: buy X get Y at 100 % off, or a percent off; stacked on the shop's own offers
 * (`stack`), so the supplier's free unit is given whatever else the line gets. Runs from the first day's start to the day
 * after the last (the business's midnight is close enough to UTC's for a period of days; the claim reads business days).
 */
export function schemeOfferOf(terms: SchemeTerms): { type: "buy_x_get_y"; rules: { buyQty: number; getQty: number; percentOff: number } } | { type: "price"; rules: { percentOff: number } } {
  if (terms.kind === "free_goods") return { type: "buy_x_get_y", rules: { buyQty: Number(terms.buyQty), getQty: Number(terms.getQty), percentOff: 100 } };
  return { type: "price", rules: { percentOff: Number(terms.ratePercent) } };
}

export function offerWindowOf(startsOn: string, endsOn: string): { startsAt: Date; endsAt: Date } {
  const endsAt = new Date(`${endsOn}T00:00:00.000Z`);
  endsAt.setUTCDate(endsAt.getUTCDate() + 1);
  return { startsAt: new Date(`${startsOn}T00:00:00.000Z`), endsAt };
}

/** What one offer took off a sale line: its part when offers stacked, else the line's discount when it is the offer's. */
export function offerAmountOnLine(
  discount: { amount?: number; source?: string; promotionId?: string; parts?: ReadonlyArray<{ promotionId: string; amount: number }> } | null | undefined,
  promotionId: string,
): number {
  if (!discount) return 0;
  if (discount.parts?.length) return discount.parts.filter((part) => part.promotionId === promotionId).reduce((sum, part) => sum + (Number(part.amount) || 0), 0);
  return discount.source === "promotion" && discount.promotionId === promotionId ? Number(discount.amount) || 0 : 0;
}

export interface LineAccrual {
  freeQty: number;
  givenValue: number;
  costValue: number;
  /** The supplier's part (0: nothing to accrue). */
  amount: number;
}

/**
 * What a sale line accrues under a scheme. `given` is what the scheme's offer took off the line (sale money). A free
 * unit whose cost is unknown accrues nothing at cost (never a guess); a rate needs no cost.
 */
export function lineAccrual(
  line: { qty: number; unitPrice: number; unitCost?: number | null },
  given: number,
  terms: SchemeTerms,
  currency: string,
): LineAccrual {
  const q = (value: number) => quantizeToCurrency(value, currency);
  const givenValue = q(Math.max(0, given));
  if (!(givenValue > 0) || !(line.qty > 0)) return { freeQty: 0, givenValue: 0, costValue: 0, amount: 0 };
  const share = Math.min(100, Math.max(0, Number(terms.supplierSharePercent) || 0)) / 100;
  if (terms.kind === "rate") return { freeQty: 0, givenValue, costValue: givenValue, amount: q(givenValue * share) };
  const freeQty = line.unitPrice > 0 ? Math.min(roundQty(line.qty), roundQty(givenValue / line.unitPrice)) : 0;
  const unitCost = Number(line.unitCost);
  const costValue = Number.isFinite(unitCost) && unitCost > 0 ? q(freeQty * unitCost) : 0;
  return { freeQty, givenValue, costValue, amount: q(costValue * share) };
}

export interface AccruedOnLine {
  qty: number;
  freeQty: number;
  givenValue: number;
  costValue: number;
  amount: number;
}

/**
 * The part of an accrual a return takes back (positive figures; the entry stores the amount below zero): the share of
 * the line returned so far, less what earlier returns took. A full return reverses exactly the accrual.
 */
export function returnReversal(
  accrued: AccruedOnLine,
  returnedBefore: number,
  returnedNow: number,
  reversedBefore: Omit<AccruedOnLine, "qty">,
  currency: string,
): Omit<AccruedOnLine, "qty"> {
  const q = (value: number) => quantizeToCurrency(value, currency);
  if (!(accrued.qty > 0) || !(returnedNow > 0)) return { freeQty: 0, givenValue: 0, costValue: 0, amount: 0 };
  const share = Math.min(1, roundQty(returnedBefore + returnedNow) / accrued.qty);
  const upTo = (total: number, rounder: (value: number) => number) => rounder(total * share);
  const part = (total: number, before: number, rounder: (value: number) => number) => Math.max(0, Math.min(rounder(total - before), rounder(upTo(total, rounder) - before)));
  return {
    freeQty: part(accrued.freeQty, reversedBefore.freeQty, roundQty),
    givenValue: part(accrued.givenValue, reversedBefore.givenValue, q),
    costValue: part(accrued.costValue, reversedBefore.costValue, q),
    amount: part(accrued.amount, reversedBefore.amount, q),
  };
}

/** What a void takes back: what the accrual still holds after the returns. */
export function voidReversal(accrued: Omit<AccruedOnLine, "qty">, reversedBefore: Omit<AccruedOnLine, "qty">, currency: string): Omit<AccruedOnLine, "qty"> {
  const q = (value: number) => quantizeToCurrency(value, currency);
  return {
    freeQty: Math.max(0, roundQty(accrued.freeQty - reversedBefore.freeQty)),
    givenValue: Math.max(0, q(accrued.givenValue - reversedBefore.givenValue)),
    costValue: Math.max(0, q(accrued.costValue - reversedBefore.costValue)),
    amount: Math.max(0, q(accrued.amount - reversedBefore.amount)),
  };
}

export type ClaimStatus = "open" | "partly_settled" | "settled" | "cancelled";

/** A claim's status from what was recovered of it. */
export function claimStatusOf(amount: number, recovered: number, currency: string): Exclude<ClaimStatus, "cancelled"> {
  const left = quantizeToCurrency(amount - recovered, currency);
  if (!(recovered > 0)) return "open";
  return left > 0 ? "partly_settled" : "settled";
}

/** Whether a settlement of `value` fits what the claim has left; the message when not. */
export function settlementProblem(amount: number, recovered: number, value: number, currency: string): string | null {
  const q = (n: number) => quantizeToCurrency(n, currency);
  if (!(q(value) > 0)) return "A settlement recovers something";
  const left = q(amount - recovered);
  if (!(left > 0)) return "Nothing is left to recover on this claim";
  if (q(value) > left) return `At most ${left} is left to recover`;
  return null;
}

/** The scheme report's row from its sums: what was given, claimed, recovered and is still owed. */
export function schemeFigures(
  sums: { accrued: number; reversed: number; claimed: number; recovered: number; freeQty: number; givenValue: number },
  currency: string,
): { freeQty: number; givenValue: number; accrued: number; claimed: number; recovered: number; outstanding: number; unclaimed: number } {
  const q = (n: number) => quantizeToCurrency(n, currency);
  const accrued = q(sums.accrued - sums.reversed);
  return {
    freeQty: roundQty(sums.freeQty),
    givenValue: q(sums.givenValue),
    accrued,
    claimed: q(sums.claimed),
    recovered: q(sums.recovered),
    outstanding: q(accrued - sums.recovered),
    unclaimed: q(accrued - sums.claimed),
  };
}
