import type { PayFrequency, PayItemSection, PayRunItemKind, PayRunKind, PayRunWarning } from "@/lib/hr/hr-values";
import type { PayCalcInput, PayCalcSettings, PayTime } from "@/lib/hr/pay-calc";
import type { Db } from "@/lib/pg/client";
import type { HrSettings } from "@/lib/settings/sections/hr";

/**
 * The HRM2 pay steps (docs/HRM2_PLAN.md §6.2): the places in `calculatePay`
 * (lib/hr/pay-calc.ts) where Wave 1 adds payslip lines, one file each, each
 * filled by one tab, so no tab touches pay-calc.ts or the pay run loader:
 *
 *   late.ts      W1-B  late and early deductions   after absence, before overtime
 *   variable.ts  W1-B  variable allowances         after the regular lines and one-offs
 *   pf.ts        W1-E  provident fund              after every earning
 *   gratuity.ts  W1-E  gratuity provision          after pf
 *   tax.ts       W1-D  income tax                  after pf, before advances
 *
 * Each file exports `load(ctx)`, which the pay run service (lib/hr/pay-runs.ts)
 * calls once per run, before the calculation, to read what the step needs for
 * everyone on it; and a pure `apply(ctx, items)`, which `calculatePay` calls
 * for each person with their share of what `load` read and the lines worked
 * out so far, and which returns the lines to add. Advances still come last,
 * never past net pay of 0.
 *
 * A step whose switch is off (Settings → HR) adds nothing, and an empty step
 * adds nothing: with every switch off a payslip is what it was before HRM2.
 *
 * Client-safe, as pay-calc.ts is (a screen imports it): a step file imports
 * no server-only module. `load` reads through `ctx.db`.
 */

export type PayStepName = "late" | "variable" | "pf" | "gratuity" | "tax";

/** What a step's `load` is handed: the run, the settings, and the people on it. */
export interface PayStepLoadContext {
  db: Db;
  run: {
    id: string;
    kind: PayRunKind;
    frequency: PayFrequency;
    period: { from: string; to: string };
    locationId: string | null;
  };
  hr: HrSettings;
  currency: string;
  timezone: string;
  /** The people the run pays, after who-is-in (§4.7 step 1). */
  employeeIds: readonly string[];
}

/** What `load` read for one run: each person's share, by employee id. A person missing from it gets `undefined`. */
export type PayStepLoaded<T> = ReadonlyMap<string, T>;

/** One line a step adds, as `calculatePay` writes it: rounded to the currency there, a zero dropped. */
export interface PayStepLine {
  section: PayItemSection;
  kind: PayRunItemKind;
  name: string;
  amount: number;
  quantity?: number | null;
  rate?: number | null;
  accountId?: string | null;
  oneOffId?: string | null;
}

/** A line already on the payslip, as a step reads it. */
export interface PayStepItem {
  section: PayItemSection;
  kind: PayRunItemKind;
  name: string;
  amount: number;
  quantity: number | null;
  rate: number | null;
  accountId: string | null;
  oneOffId: string | null;
  source: "auto" | "manual";
}

/** What `apply` is handed for one person. `data` is their share of what `load` read; a step's year-to-date figures come in it. */
export interface PayStepContext<T> {
  period: { from: string; to: string };
  currency: string;
  runKind: PayRunKind;
  hr: HrSettings;
  /** The calculation's own settings and facts, as pay-calc.ts holds them. */
  settings: PayCalcSettings;
  employee: PayCalcInput["employee"];
  /** The day-by-day facts the calculation read: hours, leave, holidays, absences. */
  time: PayTime;
  data: T | undefined;
}

export interface PayStepResult {
  items: PayStepLine[];
  warnings: PayRunWarning[];
}

/** The result of a step with nothing to add. */
export const NO_PAY_STEP_LINES: PayStepResult = Object.freeze({ items: [], warnings: [] }) as PayStepResult;

export type PayStepLoad<T> = (ctx: PayStepLoadContext) => Promise<PayStepLoaded<T>>;
export type PayStepApply<T> = (ctx: PayStepContext<T>, items: readonly PayStepItem[]) => PayStepResult;

/** Nothing read: an empty step's `load`, and any step's while its switch is off. */
export function nothingLoaded<T>(): PayStepLoaded<T> {
  return new Map<string, T>();
}
