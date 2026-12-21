import type { TaxRateKind, TaxTreatment } from "@/lib/tax/tax-constants";
import { componentPortions, effectiveRate, fixedPerUnit, fractionToPercent, percentToFraction } from "@/lib/tax/tax-groups";

/**
 * Settings → Tax as the browser holds it: the rows `/api/tax/rates` and
 * `/api/tax/groups` answer (lib/tax/tax-admin.ts), and the arithmetic the
 * dialogs preview with — the engine's own (lib/tax/tax-groups.ts), so the
 * total a group dialog shows is the one a sale charges.
 */

export interface TaxRateItem {
  _id: string;
  name: string;
  code?: string;
  /** G4/G16: a percent, a fixed amount per unit, or a withholding rate. Absent: percent. */
  kind?: TaxRateKind;
  /** Percent, up to four decimals (0 for a fixed rate). */
  rate: number;
  /** A fixed rate's amount per unit. */
  amount?: number;
  /** A change set ahead: the new percent… */
  scheduledRate?: number;
  /** …or a fixed rate's new amount… */
  scheduledAmount?: number;
  /** …from the start of this business day ("YYYY-MM-DD")… */
  scheduledDay?: string;
  /** …until the end of this one (G20), when it is temporary. */
  scheduledUntilDay?: string;
  /** The temporary change is being charged now (G20). */
  scheduledActive?: boolean;
  description?: string;
  isActive: boolean;
  /** Groups that charge this rate. */
  groupCount: number;
}

/** A business day ("YYYY-MM-DD") as the page's language writes it: 1 Jul 2026. */
export function formatDay(day: string, locale: string): string {
  const [y, m, d] = day.split("-").map(Number);
  const date = new Date(Date.UTC(y!, (m ?? 1) - 1, d ?? 1));
  const options = { dateStyle: "medium" as const, timeZone: "UTC" };
  try {
    return new Intl.DateTimeFormat(locale, options).format(date);
  } catch {
    return new Intl.DateTimeFormat("en", options).format(date);
  }
}

export interface TaxGroupComponentItem {
  rateId: string;
  compound: boolean;
  name: string;
  rate: number;
  kind?: TaxRateKind;
  /** A fixed rate's amount per unit. */
  amount?: number;
  /** The rate is switched off (G9: still charged by this group). */
  isActive?: boolean;
}

export interface TaxGroupItem {
  _id: string;
  name: string;
  code?: string;
  description?: string;
  /** G8: how its sales are reported. Absent: standard. */
  treatment?: TaxTreatment;
  isActive: boolean;
  components: TaxGroupComponentItem[];
  /** The group's total rate in percent, compound rates included. */
  effectiveRate: number;
  /** What its fixed rates take per unit (G4). */
  fixedPerUnit?: number;
  productCount: number;
  categoryCount: number;
  isDefault: boolean;
}

/** The most rates one group charges (the TaxGroup model's limit). */
export const MAX_GROUP_RATES = 5;
/** The decimals a rate is kept to (the TaxRate model's limit). */
export const RATE_DECIMALS = 4;

/** Rounds a typed rate to the four decimals the API accepts. */
export function roundRate(value: number): number {
  const scale = 10 ** RATE_DECIMALS;
  return Math.round(value * scale) / scale;
}

/** A percent as the page's language writes it: 15%, 15.5%, 7.125%. */
export function formatPercent(percent: number, locale: string): string {
  const options = { style: "percent" as const, maximumFractionDigits: RATE_DECIMALS };
  try {
    return new Intl.NumberFormat(locale, options).format(percent / 100);
  } catch {
    return new Intl.NumberFormat("en", options).format(percent / 100);
  }
}

type ComponentLike = { rate: number; compound: boolean; kind?: TaxRateKind; amount?: number };

function asEngineGroup(components: ReadonlyArray<ComponentLike>) {
  return {
    components: components.map((component, index) => ({
      rateId: String(index),
      name: "",
      rate: component.kind === "fixed" ? 0 : percentToFraction(component.rate),
      // The first rate has nothing before it to compound on.
      compound: index > 0 && component.compound,
      ...(component.kind === "fixed" ? { fixed: component.amount ?? 0 } : {}),
    })),
  };
}

/** The total percent a list of rates charges, in order (10% then 5% compound is 15.5%). */
export function totalPercent(components: ReadonlyArray<ComponentLike>): number {
  return fractionToPercent(effectiveRate(asEngineGroup(components)));
}

/** What a list of rates charges per unit whatever the price (G4: its fixed rates, and compound rates on them). */
export function totalPerUnit(components: ReadonlyArray<ComponentLike>): number {
  return Math.round(fixedPerUnit(asEngineGroup(components)) * 10_000) / 10_000;
}

/** What each rate adds to the total, in percent of the price. */
export function portionPercents(components: ReadonlyArray<ComponentLike>): number[] {
  return componentPortions(asEngineGroup(components)).map(fractionToPercent);
}

/** An amount per unit as the page's language writes it (no currency sign: the business's). */
export function formatAmount(amount: number, locale: string): string {
  try {
    return new Intl.NumberFormat(locale, { maximumFractionDigits: 4 }).format(amount);
  } catch {
    return String(amount);
  }
}
