import { addDays, addMonths } from "@/lib/dates/business-time";
import { daysBetween, monthlyStandardHours } from "@/lib/hr/hr-time";
import {
  EMPLOYMENT_TYPES,
  TAX_DECLARATION_KINDS,
  type EmploymentType,
  type PayFrequency,
  type PayItemSection,
  type PayRunItemKind,
  type PayRunKind,
  type TaxDeclarationKind,
  type TaxYearRules,
} from "@/lib/hr/hr-values";
import { itemsIn, rateOn, type PayItemLike, type PayRateLike } from "@/lib/hr/pay-rules";
import { quantizeToCurrency } from "@/lib/intl/money";

/**
 * Income tax's rules (docs/HRM2_PLAN.md §4.7, E1, Q17, Q18), pure and
 * client-safe: the pay step (lib/hr/pay-steps/tax.ts), the tax service
 * (lib/hr/tax.ts), the screens and the tests read tax the same way.
 *
 * posify ships no country's tax (E1): a tax year is the owner's slabs and
 * rules, typed in or imported from a file. For one person and one pay run:
 *
 *   1. taxable income so far   the approved runs of the year, their taxable lines
 *   2. periods left            this frequency's runs still to come in the year
 *   3. the year's income       so far + this run + this run's regular part × periods left
 *                              (one-offs, bonuses and arrears count once)
 *   4. the year's tax          less the exemption → the slabs → less the rebate → the minimum
 *   5. this run's tax          (the year's tax − kept so far) ÷ (periods left + 1), never below 0
 *   6. a bonus run             tax(the year + the bonus) − tax(the year): the bonus's own share
 *
 * A line is taxable income when it is an earning and nothing marks it out
 * (Q18): a recurring line, a one-off or a variable pay type with "taxable"
 * off, a bonus from a template with it off, and a claim paid back (never).
 */

// ---------------------------------------------------------------------------
// The tax year

export interface TaxSlab {
  /** Income up to here (from the slab before) is taxed at `rate`; none on the last slab. */
  upTo: number | null;
  /** A percent, 0–100. */
  rate: number;
}

export interface TaxYearShape {
  name: string;
  fromDay: string;
  toDay: string;
  slabs: readonly TaxSlab[];
  rules: TaxYearRules;
}

export const TAX_LIMITS = { name: 80, slabs: 20, amount: 1_000_000_000_000, declarationName: 120, declarations: 50, yearDays: 400 } as const;

const DAY = /^\d{4}-\d{2}-\d{2}$/;
const isDay = (value: unknown): value is string => typeof value === "string" && DAY.test(value) && !Number.isNaN(Date.parse(`${value}T00:00:00Z`));
const isNumber = (value: unknown): value is number => typeof value === "number" && Number.isFinite(value);
const percentOk = (value: unknown) => isNumber(value) && value >= 0 && value <= 100;
const amountOk = (value: unknown) => isNumber(value) && value >= 0 && value <= TAX_LIMITS.amount;

/** What is wrong with a year's slabs: none, or the first problem by field. Rising limits, the last one open. */
export function slabProblems(slabs: readonly TaxSlab[]): Record<string, string> {
  if (slabs.length === 0) return { slabs: "Add at least one slab" };
  if (slabs.length > TAX_LIMITS.slabs) return { slabs: `At most ${TAX_LIMITS.slabs} slabs` };
  let before = 0;
  for (const [index, slab] of slabs.entries()) {
    if (!percentOk(slab.rate)) return { [`slabs.${index}.rate`]: "A rate from 0 to 100" };
    const last = index === slabs.length - 1;
    if (last) {
      if (slab.upTo !== null) return { [`slabs.${index}.upTo`]: "The last slab has no upper limit" };
      continue;
    }
    if (slab.upTo === null || !amountOk(slab.upTo) || slab.upTo <= 0) return { [`slabs.${index}.upTo`]: "Enter the income this slab goes up to" };
    if (slab.upTo <= before) return { [`slabs.${index}.upTo`]: "Each slab goes higher than the one before" };
    before = slab.upTo;
  }
  return {};
}

/** What is wrong with a year's rules: none, or the first problem by field. */
export function rulesProblems(rules: TaxYearRules): Record<string, string> {
  const { exemption, rebate, minimumTax, exemptEmploymentTypes } = rules;
  if (exemption) {
    if (!percentOk(exemption.percentOfIncome)) return { "rules.exemption.percentOfIncome": "A percent from 0 to 100" };
    if (exemption.cap !== null && !amountOk(exemption.cap)) return { "rules.exemption.cap": "Enter an amount, or leave it empty for no cap" };
  }
  if (rebate) {
    if (!percentOk(rebate.percentOfInvestment)) return { "rules.rebate.percentOfInvestment": "A percent from 0 to 100" };
    if (rebate.capPercentOfTaxable !== null && !percentOk(rebate.capPercentOfTaxable)) return { "rules.rebate.capPercentOfTaxable": "A percent from 0 to 100" };
    if (rebate.capAmount !== null && !amountOk(rebate.capAmount)) return { "rules.rebate.capAmount": "Enter an amount, or leave it empty for no cap" };
  }
  if (minimumTax !== null && minimumTax !== undefined && !amountOk(minimumTax)) return { "rules.minimumTax": "Enter an amount, or leave it empty" };
  if (exemptEmploymentTypes && !exemptEmploymentTypes.every((type) => (EMPLOYMENT_TYPES as readonly string[]).includes(type))) {
    return { "rules.exemptEmploymentTypes": "Choose from the employment types" };
  }
  return {};
}

/** What is wrong with a whole tax year: its name, its days, its slabs and its rules. */
export function taxYearProblems(year: TaxYearShape): Record<string, string> {
  const name = String(year.name ?? "").trim();
  if (!name) return { name: "Name the tax year" };
  if (name.length > TAX_LIMITS.name) return { name: `At most ${TAX_LIMITS.name} characters` };
  if (!isDay(year.fromDay)) return { fromDay: "Choose the first day" };
  if (!isDay(year.toDay)) return { toDay: "Choose the last day" };
  if (year.toDay < year.fromDay) return { toDay: "The last day comes after the first" };
  if (daysBetween(year.fromDay, year.toDay).length > TAX_LIMITS.yearDays) return { toDay: "A tax year is at most a year long" };
  const slabs = slabProblems(year.slabs);
  if (Object.keys(slabs).length) return slabs;
  return rulesProblems(year.rules);
}

/** The rules as stored: empty parts dropped, numbers as numbers. */
export function cleanRules(rules: TaxYearRules | null | undefined): TaxYearRules {
  const out: TaxYearRules = {};
  if (rules?.exemption) out.exemption = { percentOfIncome: Number(rules.exemption.percentOfIncome), cap: rules.exemption.cap ?? null };
  if (rules?.rebate) {
    out.rebate = {
      percentOfInvestment: Number(rules.rebate.percentOfInvestment),
      capPercentOfTaxable: rules.rebate.capPercentOfTaxable ?? null,
      capAmount: rules.rebate.capAmount ?? null,
    };
  }
  if (rules?.minimumTax !== null && rules?.minimumTax !== undefined) out.minimumTax = Number(rules.minimumTax);
  if (rules?.exemptEmploymentTypes?.length) out.exemptEmploymentTypes = [...new Set(rules.exemptEmploymentTypes)];
  return out;
}

// ---------------------------------------------------------------------------
// The file a tax year is exported to and imported from (E1, §10): slabs and rules only, nobody's data.

export const TAX_YEAR_FILE_FORMAT = "posify.tax-year";
export const TAX_YEAR_FILE_VERSION = 1;

export interface TaxYearFile extends TaxYearShape {
  format: typeof TAX_YEAR_FILE_FORMAT;
  version: number;
}

export function taxYearFile(year: TaxYearShape): TaxYearFile {
  return {
    format: TAX_YEAR_FILE_FORMAT,
    version: TAX_YEAR_FILE_VERSION,
    name: year.name,
    fromDay: year.fromDay,
    toDay: year.toDay,
    slabs: year.slabs.map((slab) => ({ upTo: slab.upTo, rate: slab.rate })),
    rules: cleanRules(year.rules),
  };
}

const numberOrNull = (value: unknown): number | null => (value === null || value === undefined || value === "" ? null : Number(value));

/** A file read back: the tax year it holds, or what is wrong with it. Unknown fields are left out. */
export function parseTaxYearFile(value: unknown): { year: TaxYearShape } | { problems: Record<string, string> } {
  if (!value || typeof value !== "object" || Array.isArray(value)) return { problems: { file: "This is not a tax year file" } };
  const file = value as Record<string, unknown>;
  if (file.format !== TAX_YEAR_FILE_FORMAT) return { problems: { file: "This is not a posify tax year file" } };
  if (!isNumber(file.version) || file.version > TAX_YEAR_FILE_VERSION) return { problems: { file: "This file is from a newer posify: update first" } };
  if (!Array.isArray(file.slabs)) return { problems: { slabs: "The file has no slabs" } };
  const rules = (file.rules && typeof file.rules === "object" ? file.rules : {}) as Record<string, Record<string, unknown> | unknown>;
  const exemption = rules.exemption as Record<string, unknown> | null | undefined;
  const rebate = rules.rebate as Record<string, unknown> | null | undefined;
  const year: TaxYearShape = {
    name: String(file.name ?? "").trim(),
    fromDay: String(file.fromDay ?? ""),
    toDay: String(file.toDay ?? ""),
    slabs: (file.slabs as unknown[]).map((slab) => {
      const entry = (slab ?? {}) as Record<string, unknown>;
      return { upTo: numberOrNull(entry.upTo), rate: Number(entry.rate) };
    }),
    rules: cleanRules({
      exemption: exemption ? { percentOfIncome: Number(exemption.percentOfIncome), cap: numberOrNull(exemption.cap) } : null,
      rebate: rebate
        ? { percentOfInvestment: Number(rebate.percentOfInvestment), capPercentOfTaxable: numberOrNull(rebate.capPercentOfTaxable), capAmount: numberOrNull(rebate.capAmount) }
        : null,
      minimumTax: numberOrNull(rules.minimumTax),
      exemptEmploymentTypes: Array.isArray(rules.exemptEmploymentTypes) ? (rules.exemptEmploymentTypes as EmploymentType[]) : [],
    }),
  };
  const problems = taxYearProblems(year);
  return Object.keys(problems).length ? { problems } : { year };
}

// ---------------------------------------------------------------------------
// The year's tax (step 4)

/** What a person declared for the year (`employee_tax_declarations`), by kind. */
export type TaxDeclared = Record<TaxDeclarationKind, number>;
export const NOTHING_DECLARED: TaxDeclared = Object.freeze({ investment: 0, other_income: 0, exemption: 0 });

export function declaredTotals(rows: ReadonlyArray<{ kind: TaxDeclarationKind; amount: number }>): TaxDeclared {
  const totals: TaxDeclared = { investment: 0, other_income: 0, exemption: 0 };
  for (const row of rows) if ((TAX_DECLARATION_KINDS as readonly string[]).includes(row.kind)) totals[row.kind] += Number(row.amount) || 0;
  return totals;
}

/** The tax the slabs give on a taxable income: each slab's rate on the part of the income inside it. */
export function slabTax(income: number, slabs: readonly TaxSlab[]): number {
  let tax = 0;
  let from = 0;
  for (const slab of slabs) {
    const to = slab.upTo ?? Number.POSITIVE_INFINITY;
    if (income > from) tax += ((Math.min(income, to) - from) * slab.rate) / 100;
    if (income <= to) break;
    from = to;
  }
  return tax;
}

export interface AnnualTax {
  /** The year's income: pay and other income declared. */
  income: number;
  exemption: number;
  taxable: number;
  /** What the slabs give, before the rebate. */
  slabTax: number;
  rebate: number;
  /** Whether the minimum tax raised it. */
  minimumApplied: boolean;
  tax: number;
}

/**
 * The year's tax on a year's pay (step 4): the exemption off (a percent of
 * income up to its cap, and what was declared as exempt), the slabs, the
 * rebate off (a percent of what was invested, up to a percent of the taxable
 * income and an amount), and the minimum tax once the slabs give any tax.
 */
export function annualTax(pay: number, declared: TaxDeclared, year: Pick<TaxYearShape, "slabs" | "rules">): AnnualTax {
  const { rules } = year;
  // To the cent at each step: a third of an income is not left as 350000.00000000006.
  const cents = (value: number) => Math.round(value * 100) / 100;
  const income = cents(Math.max(0, pay + declared.other_income));
  let exemption = 0;
  if (rules.exemption) {
    const share = (income * rules.exemption.percentOfIncome) / 100;
    exemption = rules.exemption.cap === null ? share : Math.min(share, rules.exemption.cap);
  }
  exemption = cents(Math.min(income, exemption + declared.exemption));
  const taxable = cents(Math.max(0, income - exemption));
  const bySlabs = cents(slabTax(taxable, year.slabs));
  let rebate = 0;
  if (rules.rebate && declared.investment > 0) {
    rebate = (declared.investment * rules.rebate.percentOfInvestment) / 100;
    if (rules.rebate.capPercentOfTaxable !== null) rebate = Math.min(rebate, (taxable * rules.rebate.capPercentOfTaxable) / 100);
    if (rules.rebate.capAmount !== null) rebate = Math.min(rebate, rules.rebate.capAmount);
    rebate = cents(Math.min(rebate, bySlabs));
  }
  const afterRebate = cents(bySlabs - rebate);
  const minimum = rules.minimumTax ?? 0;
  const minimumApplied = bySlabs > 0 && minimum > afterRebate;
  return { income, exemption, taxable, slabTax: bySlabs, rebate, minimumApplied, tax: minimumApplied ? minimum : afterRebate };
}

// ---------------------------------------------------------------------------
// Which lines are taxable income (Q18), and which recur (step 3)

/** A payslip line as the tax reads it. */
export interface TaxLineLike {
  section: PayItemSection;
  kind: PayRunItemKind;
  name: string;
  amount: number;
  oneOffId: string | null;
  source: "auto" | "manual";
}

/** What marks lines out of taxable income, read from where they came from. */
export interface TaxableLookups {
  /** One-off lines with "taxable" off. */
  untaxedOneOffIds: readonly string[];
  /** The person's recurring earnings with "taxable" off, by name. */
  untaxedLineNames: readonly string[];
  /** Variable pay types with "taxable" off, by name. */
  untaxedVariableNames: readonly string[];
}

/** Never taxable income, whatever a flag says: a claim paid back (Q18). */
const NEVER_TAXABLE: ReadonlySet<PayRunItemKind> = new Set(["reimbursement"]);
/** The lines that come every period: projected over the rest of the year. Everything else counts once. */
const REGULAR: ReadonlySet<PayRunItemKind> = new Set(["basic", "paid_leave", "allowance", "variable"]);

/** A line's share of taxable income: its amount when it is a taxable earning, else 0. `untaxedBonus`: the run's bonus template has "taxable" off. */
export function taxableAmountOf(item: TaxLineLike, lookups: TaxableLookups, untaxedBonus = false): number {
  if (item.section !== "earning" || NEVER_TAXABLE.has(item.kind)) return 0;
  if (item.oneOffId && lookups.untaxedOneOffIds.includes(item.oneOffId)) return 0;
  if (item.kind === "allowance" && item.source === "auto" && !item.oneOffId && lookups.untaxedLineNames.includes(item.name)) return 0;
  if (item.kind === "variable" && lookups.untaxedVariableNames.includes(item.name)) return 0;
  if (item.kind === "festival_bonus" && untaxedBonus) return 0;
  return item.amount;
}

/** A run's taxable income, and the part of it that recurs every period (step 3). */
export function taxableIncomeOf(items: readonly TaxLineLike[], lookups: TaxableLookups, untaxedBonus = false): { total: number; regular: number } {
  let total = 0;
  let regular = 0;
  for (const item of items) {
    const amount = taxableAmountOf(item, lookups, untaxedBonus);
    total += amount;
    if (amount !== 0 && REGULAR.has(item.kind) && item.source === "auto" && !item.oneOffId) regular += amount;
  }
  return { total, regular };
}

// ---------------------------------------------------------------------------
// Periods (step 2)

export interface TaxPeriod {
  from: string;
  to: string;
}

export interface TaxPeriodSettings {
  monthlyPeriodStartDay: number;
  weeklyPeriodStart: string | null;
}

const sameDayNextMonth = (day: string) => `${addMonths(day.slice(0, 7), 1)}-${day.slice(8, 10)}`;

/** The period of a frequency that follows one. */
export function nextPeriod(frequency: PayFrequency, period: TaxPeriod): TaxPeriod {
  const from = addDays(period.to, 1);
  if (frequency === "monthly") return { from, to: addDays(sameDayNextMonth(from), -1) };
  return { from, to: addDays(from, frequency === "weekly" ? 6 : 13) };
}

/** The pay period a day falls in, as Settings → HR sets periods (the same answer as pay-calc.ts `payPeriodOf`). */
export function regularPeriodOf(frequency: PayFrequency, day: string, settings: TaxPeriodSettings): TaxPeriod | null {
  if (frequency === "monthly") {
    const start = String(Math.min(Math.max(Math.trunc(settings.monthlyPeriodStartDay) || 1, 1), 28)).padStart(2, "0");
    const month = day.slice(0, 7);
    const from = day.slice(8, 10) >= start ? `${month}-${start}` : `${addMonths(month, -1)}-${start}`;
    return { from, to: addDays(sameDayNextMonth(from), -1) };
  }
  if (!settings.weeklyPeriodStart) return null;
  const length = frequency === "weekly" ? 7 : 14;
  const dayNumber = (value: string) => Math.round(Date.parse(`${value}T00:00:00Z`) / 86_400_000);
  const steps = Math.floor((dayNumber(day) - dayNumber(settings.weeklyPeriodStart)) / length);
  const from = addDays(settings.weeklyPeriodStart, steps * length);
  return { from, to: addDays(from, length - 1) };
}

/** How many periods of a frequency come after `period` and end in the year (by `yearTo`). */
export function periodsLeft(frequency: PayFrequency, period: TaxPeriod, yearTo: string): number {
  let count = 0;
  let next = nextPeriod(frequency, period);
  while (next.to <= yearTo && count < 400) {
    count += 1;
    next = nextPeriod(frequency, next);
  }
  return count;
}

/**
 * For a bonus run: how many of the person's regular periods are still to be
 * paid in the year. After the last regular run approved in the year; with
 * none yet, every period from the one the year (or their hiring) starts in.
 */
export function regularPeriodsLeft(
  frequency: PayFrequency,
  lastPaid: TaxPeriod | null,
  year: { fromDay: string; toDay: string },
  hireDate: string,
  settings: TaxPeriodSettings,
): number {
  if (lastPaid) return periodsLeft(frequency, lastPaid, year.toDay);
  const first = regularPeriodOf(frequency, hireDate > year.fromDay ? hireDate : year.fromDay, settings);
  if (!first || first.to > year.toDay) return 0;
  return 1 + periodsLeft(frequency, first, year.toDay);
}

const PERIODS_A_YEAR: Record<PayFrequency, number> = { monthly: 12, biweekly: 26, weekly: 52 };

/**
 * For a bonus run with no regular run approved in the year yet: one period's
 * regular taxable pay from the rate on `day` (a daily rate by the working
 * days, an hourly one by the standard hours) and the fixed taxable earnings
 * that hold then.
 */
export function regularPayFromRate(
  rates: readonly PayRateLike[],
  items: ReadonlyArray<PayItemLike & { name: string; taxable: boolean }>,
  input: { day: string; frequency: PayFrequency; workDaysPerWeek: number; weeklyHours: number },
): number {
  const rate = rateOn(rates, input.day);
  if (!rate) return 0;
  const monthly =
    rate.payType === "monthly"
      ? rate.amount
      : rate.payType === "daily"
        ? (rate.amount * input.workDaysPerWeek * 52) / 12
        : rate.amount * monthlyStandardHours(input.weeklyHours);
  const perPeriod = (monthly * 12) / PERIODS_A_YEAR[input.frequency];
  const fixed = itemsIn(items, input.day, input.day)
    .filter((item) => item.section === "earning" && item.taxable)
    .reduce((total, item) => total + (item.calc === "fixed" ? item.value : item.calc === "percent_of_basic" ? (perPeriod * item.value) / 100 : 0), 0);
  return perPeriod + fixed;
}

// ---------------------------------------------------------------------------
// One run's tax (steps 5 and 6)

export interface RunTaxInput {
  runKind: PayRunKind;
  currency: string;
  /** Settings → HR → Income tax "Round to": each run's tax to a multiple of it; 0 to the currency only. */
  roundTo: number;
  year: Pick<TaxYearShape, "slabs" | "rules">;
  declared: TaxDeclared;
  /** This run's taxable income, and its part that recurs. */
  thisRun: { total: number; regular: number };
  /** The approved runs of the year before this one. */
  soFar: { taxable: number; withheld: number };
  /** A regular run: this frequency's runs after it in the year. A bonus run: the person's regular periods still to be paid. */
  periodsLeft: number;
  /** A bonus run: one regular period's taxable pay. */
  regularPerPeriod?: number;
}

export interface RunTax {
  /** The year's income as projected, without and (a bonus run) with this run. */
  projected: number;
  annual: AnnualTax;
  /** This run's tax, rounded, never below 0. */
  amount: number;
}

/** Rounds a run's tax to Settings' "Round to" (to the nearest multiple), then to the currency. */
export function roundTax(amount: number, roundTo: number, currency: string): number {
  const step = Number(roundTo) > 0 ? Number(roundTo) : 0;
  const rounded = step > 0 ? Math.round(amount / step) * step : amount;
  return Math.max(0, quantizeToCurrency(rounded, currency));
}

/** This run's tax for one person (steps 3–6). */
export function runTax(input: RunTaxInput): RunTax {
  if (input.runKind === "bonus") {
    const base = input.soFar.taxable + (input.regularPerPeriod ?? 0) * input.periodsLeft;
    const without = annualTax(base, input.declared, input.year);
    const withBonus = annualTax(base + input.thisRun.total, input.declared, input.year);
    return { projected: base + input.thisRun.total, annual: withBonus, amount: roundTax(withBonus.tax - without.tax, input.roundTo, input.currency) };
  }
  const projected = input.soFar.taxable + input.thisRun.total + input.thisRun.regular * input.periodsLeft;
  const annual = annualTax(projected, input.declared, input.year);
  const amount = (annual.tax - input.soFar.withheld) / (input.periodsLeft + 1);
  return { projected, annual, amount: roundTax(amount, input.roundTo, input.currency) };
}
