import { currencyMinorUnitExponent, quantizeToCurrency } from "@/lib/intl/money";
import type { LoyaltySettings, LoyaltyTier } from "@/lib/settings/sections/loyalty";

/**
 * The loyalty rules with no database in sight (main-app's lib/customers/
 * loyalty.ts, grown into a programme that spends as well as earns). The
 * server's services, the till's points dialog and the settings tab's preview
 * read these functions, so what the till shows is what the server books.
 * Client-safe: no `server-only`, no models.
 */

/**
 * The tenders whose part of a sale earns no points (PLAN §4.3-ক). Gym & Club fixes (B8): store credit too: that money earned its
 * points when it first came in (a plan change gives the unused days back as store credit).
 */
export const NON_EARNING_TENDERS = ["loyalty", "gift_card", "store_credit"] as const;

/**
 * Whole points in a raw number. Trimmed the way `roundMoney` trims (main-app's
 * `wholePoints`), so 0.3 at 10 points per unit is 3 points rather than the 2
 * that binary floating point would floor it to.
 */
export function wholePoints(raw: number, rounding: LoyaltySettings["rounding"] = "floor"): number {
  if (!Number.isFinite(raw) || raw <= 0) return 0;
  const trimmed = Number(raw.toPrecision(12));
  return Math.max(0, rounding === "nearest" ? Math.round(trimmed) : Math.floor(trimmed));
}

/** An amount down to the currency's smallest unit: points never pay a fraction more than they are worth. */
export function floorToCurrency(amount: number, currency: string): number {
  const scale = 10 ** currencyMinorUnitExponent(currency);
  return Math.floor(Number((amount * scale).toPrecision(12))) / scale;
}

/** What `points` pay at the till. */
export function valueOfPoints(points: number, valuePerPoint: number, currency: string): number {
  if (!Number.isFinite(points) || points <= 0) return 0;
  return floorToCurrency(points * valuePerPoint, currency);
}

/** The fewest whole points that pay at least `amount` (the dialog's "pay this much"). */
export function pointsForAmount(amount: number, valuePerPoint: number, currency: string): number {
  if (!(amount > 0) || !(valuePerPoint > 0)) return 0;
  let points = Math.ceil(Number((amount / valuePerPoint).toPrecision(12)));
  // The value is floored to the currency; one more point if that fell short.
  while (valueOfPoints(points, valuePerPoint, currency) < quantizeToCurrency(amount, currency)) points += 1;
  return points;
}

/** The most whole points whose value fits in `amount` (a part of a redemption given back). */
export function pointsWorthAtMost(amount: number, valuePerPoint: number, currency: string): number {
  if (!(amount > 0) || !(valuePerPoint > 0)) return 0;
  let points = Math.floor(Number((amount / valuePerPoint).toPrecision(12)));
  while (points > 0 && valueOfPoints(points, valuePerPoint, currency) > quantizeToCurrency(amount, currency) + 1e-9) points -= 1;
  return Math.max(0, points);
}

/** The tier a customer with `lifetime` earned points is in (the highest threshold reached). */
export function tierFor(lifetime: number, tiers: readonly LoyaltyTier[]): LoyaltyTier | null {
  let current: LoyaltyTier | null = null;
  for (const tier of [...tiers].sort((a, b) => a.threshold - b.threshold)) {
    if (lifetime >= tier.threshold) current = tier;
  }
  return current;
}

/** The next tier up and the points still to earn for it, or null at the top. */
export function nextTierFor(lifetime: number, tiers: readonly LoyaltyTier[]): { tier: LoyaltyTier; pointsToGo: number } | null {
  const next = [...tiers].sort((a, b) => a.threshold - b.threshold).find((tier) => tier.threshold > lifetime);
  return next ? { tier: next, pointsToGo: next.threshold - Math.max(0, lifetime) } : null;
}

/** What a sale's line and tender look like to the earning rule. */
export interface EarnLine {
  _id: string;
  kind: "stock" | "service" | "gift_card";
  /** `unitPrice × qty − lineDiscount`, net of tax. */
  amount: number;
  /** The line's share of the sale-wide discount (still tax-inclusive on a tax-inclusive sale). */
  saleDiscount: number;
  /** The line's tax snapshot base, when it carries tax: its net after both discounts. */
  taxable?: number;
}

export interface EarnSaleInput {
  total: number;
  currency: string;
  lines: readonly EarnLine[];
  tenders: ReadonlyArray<{ method: string; amount: number }>;
}

/** Whether a line earns points under the settings: never a gift card; a service only when the business says so. */
export function lineEarns(kind: EarnLine["kind"], settings: Pick<LoyaltySettings, "earnOnServices">): boolean {
  if (kind === "gift_card") return false;
  if (kind === "service") return settings.earnOnServices;
  return true;
}

/**
 * The part of a sale that earns, per line: each earning line's net amount
 * (after its discount and its share of the sale discount, before tax), less
 * the share of the sale paid with points or gift cards. Each line's figure
 * is kept so a return can take back exactly what its units earned.
 */
export function earnBasis(
  sale: EarnSaleInput,
  settings: Pick<LoyaltySettings, "earnOnServices">,
): { basis: number; lines: Array<{ saleLineId: string; basis: number }> } {
  const share = earningShareOf(sale);
  const lines = sale.lines
    .filter((line) => lineEarns(line.kind, settings))
    .map((line) => ({ saleLineId: String(line._id), basis: lineBasis(sale, line, share) }))
    .filter((line) => line.basis > 0);
  const basis = quantizeToCurrency(lines.reduce((sum, line) => sum + line.basis, 0), sale.currency);
  return { basis, lines };
}

/** The share of a sale paid with money that earns: points and gift cards pay only for the goods (never a gift card line). */
function earningShareOf(sale: EarnSaleInput): number {
  const giftCardLines = sale.lines.filter((line) => line.kind === "gift_card").reduce((sum, line) => sum + line.amount - (line.saleDiscount || 0), 0);
  const total = Math.max(0, (Number(sale.total) || 0) - giftCardLines);
  const nonEarningPaid = sale.tenders
    .filter((tender) => (NON_EARNING_TENDERS as readonly string[]).includes(tender.method))
    .reduce((sum, tender) => sum + Math.max(0, Number(tender.amount) || 0), 0);
  return total > 0 ? Math.max(0, Math.min(1, 1 - nonEarningPaid / total)) : 0;
}

/** A line's part of what earns: its net (after both discounts, before tax) times the sale's earning share. */
function lineBasis(sale: EarnSaleInput, line: EarnLine, share: number): number {
  // A line's net is its taxable base when it carries tax: on a tax-inclusive sale `saleDiscount`
  // still includes tax while `amount` does not (as postings.ts and return-sale.ts read it).
  const net = typeof line.taxable === "number" ? line.taxable : line.amount - (line.saleDiscount || 0);
  return quantizeToCurrency(Math.max(0, net * share), sale.currency);
}

/** One earning line of a sale's plan: its basis, its own %, and what it earns before the tier's multiplier. */
export interface EarnPlanLine {
  saleLineId: string;
  basis: number;
  percent: number;
  /** `basis` × the line's points for each 1 of the currency; not rounded (whole points come once, for the sale). */
  points: number;
}

/**
 * What a sale earns, line by line (2026-10-19: a product or its category may
 * give back its own %, lib/loyalty/earn-rates.ts): each earning line's basis
 * (as `earnBasis`) at its own rate from `rates` (by sale line id), else at
 * `pointsPerUnit` when its kind earns (`lineEarns`). The lines' points are
 * summed, scaled by the tier's multiplier and made whole once. Each line keeps
 * its points, so a return takes back what its own units earned.
 */
export function earnPlan(
  sale: EarnSaleInput,
  settings: Pick<LoyaltySettings, "earnOnServices" | "earnPercent" | "pointsPerUnit" | "rounding">,
  options: { multiplier?: number; rates?: ReadonlyMap<string, { percent: number; pointsPerUnit: number }> } = {},
): { basis: number; rawPoints: number; points: number; lines: EarnPlanLine[] } {
  const share = earningShareOf(sale);
  const lines: EarnPlanLine[] = [];
  for (const line of sale.lines) {
    if (line.kind === "gift_card") continue;
    const own = options.rates?.get(String(line._id));
    const rate = own ?? (lineEarns(line.kind, settings) ? { percent: settings.earnPercent, pointsPerUnit: settings.pointsPerUnit } : null);
    if (!rate || !(rate.pointsPerUnit > 0)) continue;
    const basis = lineBasis(sale, line, share);
    if (!(basis > 0)) continue;
    lines.push({ saleLineId: String(line._id), basis, percent: rate.percent, points: Number((basis * rate.pointsPerUnit).toPrecision(12)) });
  }
  const basis = quantizeToCurrency(lines.reduce((sum, line) => sum + line.basis, 0), sale.currency);
  const rawPoints = Number(lines.reduce((sum, line) => sum + line.points, 0).toPrecision(12));
  const multiplier = typeof options.multiplier === "number" && Number.isFinite(options.multiplier) && options.multiplier >= 0 ? options.multiplier : 1;
  return { basis, rawPoints, points: wholePoints(rawPoints * multiplier, settings.rounding), lines };
}

/** The points an amount earns at the business's rate and the tier's multiplier. */
export function pointsEarned(basis: number, settings: Pick<LoyaltySettings, "pointsPerUnit" | "rounding">, multiplier = 1): number {
  const rate = settings.pointsPerUnit * (Number.isFinite(multiplier) && multiplier >= 0 ? multiplier : 1);
  return wholePoints(basis * rate, settings.rounding);
}

/**
 * How many of a sale's earned points its returns should have taken back by
 * now: the earned points in proportion to what the returned units earned
 * (each line's points × returned / sold; its basis for a sale from before
 * lines kept their points, when every line earned at one rate), rounded down
 * so a part return never takes more than its share — and exactly all of them
 * once everything is back.
 */
export function pointsToHaveReversed(params: {
  earned: number;
  basisLines: ReadonlyArray<{ saleLineId: string; basis: number; points?: number }>;
  soldLines: ReadonlyArray<{ _id: string; qty: number; returnedQty: number }>;
}): number {
  const earned = Math.max(0, Math.floor(params.earned));
  const sold = new Map(params.soldLines.map((line) => [String(line._id), line]));
  let total = 0;
  let returned = 0;
  for (const entry of params.basisLines) {
    // A line weighs what it earned: lines at different rates take back their own points.
    const weight = typeof entry.points === "number" && entry.points >= 0 ? entry.points : entry.basis;
    total += weight;
    const line = sold.get(String(entry.saleLineId));
    if (!line || !(line.qty > 0)) continue;
    returned += weight * Math.max(0, Math.min(1, line.returnedQty / line.qty));
  }
  if (!(total > 0) || earned === 0) return 0;
  const ratio = Math.max(0, Math.min(1, Number((returned / total).toPrecision(12))));
  return ratio >= 1 ? earned : Math.min(earned, Math.floor(Number((earned * ratio).toPrecision(12))));
}

/**
 * How much of what a credit or deposit sale's customer still keeps is paid
 * with money that earns (owner, 2026-10-19: points come as the money comes,
 * not on the due): 1 once nothing is owed. `potential` is the goods kept,
 * less gift card lines, less the share paid with points or gift cards; the
 * due is what of it is still unpaid.
 */
export function earningPaidShare(params: {
  due: number;
  /** The sale's total less the value of its returns. */
  keptTotal: number;
  /** The gift card lines the customer still keeps (net). */
  keptGiftCardLines: number;
  /** The sale's total less all its gift card lines: what points and gift cards may pay. */
  payable: number;
  /** Paid with points or gift cards, at the sale and since. */
  nonEarningPaid: number;
}): number {
  if (!(params.due > 0)) return 1;
  const share = params.payable > 0 ? Math.max(0, Math.min(1, 1 - params.nonEarningPaid / params.payable)) : 0;
  const potential = Math.max(0, params.keptTotal - params.keptGiftCardLines) * share;
  if (!(potential > 0)) return 0;
  return Math.max(0, Math.min(1, Number((1 - params.due / potential).toPrecision(12))));
}

/**
 * The points a sale should hold now: what its plan earns on the goods still
 * kept (the returns' proportional rule), times the share of them paid. With
 * nothing owed this is exactly what a return leaves (`pointsToHaveReversed`).
 */
export function pointsToHold(params: {
  planPoints: number;
  basisLines: ReadonlyArray<{ saleLineId: string; basis: number; points?: number }>;
  soldLines: ReadonlyArray<{ _id: string; qty: number; returnedQty: number }>;
  paidShare: number;
}): number {
  const planPoints = Math.max(0, Math.floor(params.planPoints));
  const kept = planPoints - pointsToHaveReversed({ earned: planPoints, basisLines: params.basisLines, soldLines: params.soldLines });
  if (params.paidShare >= 1) return kept;
  return Math.max(0, Math.floor(Number((kept * Math.max(0, params.paidShare)).toPrecision(12))));
}

export type RedemptionProblem =
  | { code: "disabled" }
  | { code: "not_whole" }
  | { code: "below_minimum"; minimum: number }
  | { code: "over_balance"; balance: number }
  | { code: "over_share"; maxValue: number }
  | { code: "over_remaining"; remaining: number }
  | { code: "amount_mismatch"; value: number };

/**
 * Whether `points` may pay toward a sale, and what they pay. The rules (PLAN
 * §4.3-ক): whole points, at least the minimum, no more than the customer
 * holds, worth at most `maxRedeemPercent` of what points may pay for (the
 * sale less its gift card lines), and no more than is left to pay.
 */
export function checkRedemption(params: {
  points: number;
  balance: number;
  /** The sale's total less its gift card lines. */
  payable: number;
  /** What is still to pay when the points are applied (absent = the payable). */
  remaining?: number;
  /** The amount the till put on the tender, to be checked against the points' value. */
  amount?: number;
  settings: Pick<LoyaltySettings, "enabled" | "valuePerPoint" | "minRedeemPoints" | "maxRedeemPercent">;
  currency: string;
}): { value: number; problem: RedemptionProblem | null } {
  const { settings, currency } = params;
  const points = Number(params.points);
  const value = valueOfPoints(points, settings.valuePerPoint, currency);
  if (!settings.enabled) return { value, problem: { code: "disabled" } };
  if (!Number.isInteger(points) || points <= 0) return { value: 0, problem: { code: "not_whole" } };
  if (points < settings.minRedeemPoints) return { value, problem: { code: "below_minimum", minimum: settings.minRedeemPoints } };
  if (points > Math.max(0, params.balance)) return { value, problem: { code: "over_balance", balance: Math.max(0, params.balance) } };
  const maxValue = maxRedeemValue(params.payable, settings.maxRedeemPercent, currency);
  if (value > maxValue + 1e-9) return { value, problem: { code: "over_share", maxValue } };
  const remaining = params.remaining ?? params.payable;
  if (value > quantizeToCurrency(remaining, currency) + 1e-9) {
    return { value, problem: { code: "over_remaining", remaining: quantizeToCurrency(remaining, currency) } };
  }
  if (params.amount !== undefined && Math.abs(quantizeToCurrency(params.amount, currency) - value) > 1e-9) {
    return { value, problem: { code: "amount_mismatch", value } };
  }
  return { value, problem: null };
}

/** The most points may pay toward `payable`. */
export function maxRedeemValue(payable: number, maxRedeemPercent: number, currency: string): number {
  return floorToCurrency((Math.max(0, payable) * Math.min(100, Math.max(0, maxRedeemPercent))) / 100, currency);
}

/** The most points a customer could spend on `payable` now: their balance, the share and what is left, at whole points. */
export function maxRedeemablePoints(params: {
  balance: number;
  payable: number;
  remaining: number;
  settings: Pick<LoyaltySettings, "valuePerPoint" | "maxRedeemPercent">;
  currency: string;
}): number {
  const cap = Math.min(maxRedeemValue(params.payable, params.settings.maxRedeemPercent, params.currency), Math.max(0, params.remaining));
  if (!(params.settings.valuePerPoint > 0) || cap <= 0) return 0;
  let points = Math.min(Math.max(0, Math.floor(params.balance)), Math.floor(Number((cap / params.settings.valuePerPoint).toPrecision(12))));
  while (points > 0 && valueOfPoints(points, params.settings.valuePerPoint, params.currency) > cap + 1e-9) points -= 1;
  return points;
}

/** The refusal in English (the till words its own from the code). */
export function redemptionMessage(problem: RedemptionProblem, currency: string): string {
  switch (problem.code) {
    case "disabled":
      return "Loyalty points are not switched on";
    case "not_whole":
      return "Enter a whole number of points";
    case "below_minimum":
      return `At least ${problem.minimum} points are spent at a time`;
    case "over_balance":
      return `The customer has ${problem.balance} points`;
    case "over_share":
      return `Points may pay at most ${problem.maxValue} ${currency} of this sale`;
    case "over_remaining":
      return `Only ${problem.remaining} ${currency} is left to pay`;
    case "amount_mismatch":
      return `Those points are worth ${problem.value} ${currency}`;
  }
}
