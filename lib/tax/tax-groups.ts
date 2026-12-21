import { allocateMoney, quantizeToCurrency } from "@/lib/intl/money";
import { MAX_TAX_PERCENT, type TaxTreatment } from "@/lib/tax/tax-constants";

/**
 * A tax group as the engine reads it: its rates as fractions, in order, each
 * simple (charged on the price) or compound (charged on the price plus the
 * taxes before it). Built from the TaxGroup and TaxRate documents by
 * lib/tax/tax-data.ts; client-safe, so the till prices with the very same
 * objects it got in its offline snapshot.
 *
 * A rate may also be a fixed amount per unit (G4, `fixed`): a bag levy, a
 * sugar tax per litre. It charges `fixed × quantity` whatever the price, and
 * a compound rate after it is charged on it too (VAT on the price plus the
 * duty). So a line's tax is `P × base + K`: `P` the group's percent part
 * (`effectiveRate`), `K` its fixed part (`fixedPerUnit × quantity`).
 */

export interface TaxComponent {
  rateId: string;
  name: string;
  code?: string;
  /** Fraction: 0.15 is 15%. 0 for a fixed rate. */
  rate: number;
  compound: boolean;
  /** A fixed rate (G4): the amount per unit, in the business currency. */
  fixed?: number;
  /**
   * A change set ahead (lib/tax/tax-schedule.ts): from `from` (an ISO
   * instant) the rate is `rate` (a fraction; `fixed` for a fixed rate), until
   * `until` when there is one (G20, a temporary rate), after which the
   * component's own rate is back. The engine charges the component's rate;
   * `taxGroupAt` swaps the change in while it lasts.
   */
  next?: { rate: number; fixed?: number; from: string; until?: string };
}

export interface ResolvedTaxGroup {
  id: string;
  name: string;
  code?: string;
  /** How its sales are reported (G8); absent is standard. */
  treatment?: TaxTreatment;
  components: TaxComponent[];
}

/** Percent as stored on a TaxRate → fraction, clamped to 0–MAX_TAX_PERCENT. */
export function percentToFraction(percent: unknown): number {
  const value = Number(percent);
  if (!Number.isFinite(value)) return 0;
  return Math.min(MAX_TAX_PERCENT, Math.max(0, value)) / 100;
}

/** Fraction → percent rounded to the four places a rate is kept to. */
export function fractionToPercent(fraction: number): number {
  return Math.round(fraction * 100 * 10_000) / 10_000;
}

const fixedOf = (component: Pick<TaxComponent, "fixed">): number | null => {
  if (typeof component.fixed !== "number") return null;
  return Number.isFinite(component.fixed) ? Math.max(0, component.fixed) : 0;
};

/** Whether the component is a fixed amount per unit (G4). */
export function isFixedComponent(component: Pick<TaxComponent, "fixed">): boolean {
  return fixedOf(component) !== null;
}

/**
 * What each rate takes per unit of price, in order. A simple rate takes its
 * rate; a compound one takes its rate on (1 + the taxes before it); a fixed
 * one takes nothing of the price. Linear in the price, so the percent part of
 * a group behaves like one rate: their sum.
 */
export function componentPortions(group: Pick<ResolvedTaxGroup, "components"> | null | undefined): number[] {
  const portions: number[] = [];
  let before = 0;
  for (const component of group?.components ?? []) {
    const rate = isFixedComponent(component) ? 0 : Math.max(0, Number(component.rate) || 0);
    const portion = component.compound ? (1 + before) * rate : rate;
    portions.push(portion);
    before += portion;
  }
  return portions;
}

/**
 * What each rate takes per unit sold whatever the price, in order: a fixed
 * rate its amount, a compound rate after it its rate on the fixed amounts
 * before it (G4). All zero for a group with no fixed rate.
 */
export function componentFixedPortions(group: Pick<ResolvedTaxGroup, "components"> | null | undefined): number[] {
  const portions: number[] = [];
  let before = 0;
  for (const component of group?.components ?? []) {
    const fixed = fixedOf(component);
    const portion = fixed !== null ? fixed : component.compound ? Math.max(0, Number(component.rate) || 0) * before : 0;
    portions.push(portion);
    before += portion;
  }
  return portions;
}

/**
 * The single rate (fraction) the group charges on the price: 10% + 5% simple
 * is 0.15; 10% then 5% compound is 0.155. Null or empty is 0 — tax-free. A
 * fixed rate is not in it (`fixedPerUnit`).
 */
export function effectiveRate(group: Pick<ResolvedTaxGroup, "components"> | null | undefined): number {
  return componentPortions(group).reduce((sum, portion) => sum + portion, 0);
}

/** The tax the group charges per unit sold whatever the price (G4); 0 without a fixed rate. */
export function fixedPerUnit(group: Pick<ResolvedTaxGroup, "components"> | null | undefined): number {
  return componentFixedPortions(group).reduce((sum, portion) => sum + portion, 0);
}

/** Whether the group charges anything at all. */
export function groupCharges(group: Pick<ResolvedTaxGroup, "components"> | null | undefined): boolean {
  return effectiveRate(group) > 0 || fixedPerUnit(group) > 0;
}

/**
 * Each rate's tax on one line, unrounded: `base` net of tax, `quantity` the
 * units (for a fixed rate). They add up to `effectiveRate × base + fixedPerUnit × quantity`.
 */
export function componentAmounts(
  base: number,
  quantity: number,
  group: Pick<ResolvedTaxGroup, "components"> | null | undefined,
): number[] {
  const portions = componentPortions(group);
  const fixed = componentFixedPortions(group);
  const units = Math.max(0, Number(quantity) || 0);
  return portions.map((portion, index) => portion * Math.max(0, base) + fixed[index]! * units);
}

/**
 * One line's tax shared over the group's rates, in what the currency can
 * hold; the shares add up to `tax`. `weights` are the rates' own amounts
 * (`componentAmounts`); without them the percent portions share it. A group
 * with no rate above zero gets nothing to share (the tax is 0 then anyway).
 */
export function splitTaxByComponent(
  tax: number,
  group: Pick<ResolvedTaxGroup, "components"> | null | undefined,
  currency: string,
  weights?: readonly number[],
): number[] {
  const portions = componentPortions(group);
  const fixed = componentFixedPortions(group);
  // The rates' own amounts; when they come to nothing (a base rounded to zero), their portions of a unit.
  const shares =
    weights && weights.length === (group?.components.length ?? 0) && weights.some((weight) => weight > 0)
      ? [...weights]
      : portions.map((portion, index) => portion + fixed[index]!);
  if (shares.length === 0) return [];
  if (!(tax > 0) || shares.every((share) => share <= 0)) return shares.map(() => 0);
  return allocateMoney(tax, shares, currency);
}

/**
 * What each rate is charged on, for one line whose price net of tax is
 * `base`: the price for a simple or a fixed rate, the price plus the taxes
 * before it for a compound one. What a tax return reports as "taxable" per
 * rate.
 */
export function componentTaxableAmounts(
  base: number,
  group: Pick<ResolvedTaxGroup, "components"> | null | undefined,
  currency: string,
  quantity = 0,
): number[] {
  const amounts = componentAmounts(base, quantity, group);
  let before = 0;
  return (group?.components ?? []).map((component, index) => {
    const taxable = component.compound && !isFixedComponent(component) ? base + before : base;
    before += amounts[index]!;
    return quantizeToCurrency(taxable, currency);
  });
}

/** A one-rate group, for callers holding a bare rate (and for tests). */
export function singleRateGroup(rate: number, name = "Tax"): ResolvedTaxGroup {
  return {
    id: `rate:${rate}`,
    name,
    components: rate > 0 ? [{ rateId: `rate:${rate}`, name, rate, compound: false }] : [],
  };
}

/**
 * A group rebuilt from a line's stored components (percent rates, a fixed
 * rate's amount per unit), so a stored sale is re-priced exactly as it was
 * charged: compound and fixed rates included.
 */
export function groupFromStoredComponents(
  components: ReadonlyArray<{ rateId?: unknown; name?: string; rate: number; compound?: boolean; fixedAmount?: number | null; fixed?: number | null }>,
  id = "stored",
): ResolvedTaxGroup {
  return {
    id,
    name: "",
    components: components.map((component, index) => {
      const fixed = typeof component.fixedAmount === "number" ? component.fixedAmount : typeof component.fixed === "number" ? component.fixed : null;
      return {
        rateId: String(component.rateId ?? `${id}-${index}`),
        name: component.name ?? "",
        rate: fixed !== null ? 0 : percentToFraction(component.rate),
        compound: Boolean(component.compound),
        ...(fixed !== null ? { fixed } : {}),
      };
    }),
  };
}
