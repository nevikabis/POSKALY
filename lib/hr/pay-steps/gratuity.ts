import { gratuityAmount, monthlyBasicOf } from "@/lib/hr/gratuity-rules";
import type { PayRateLike } from "@/lib/hr/pay-rules";
import { rateOn } from "@/lib/hr/pay-rules";
import { serviceSpan, settlesOnRun } from "@/lib/hr/pf-rules";
import { quantizeToCurrency } from "@/lib/intl/money";
import { NO_PAY_STEP_LINES, type PayStepApply, type PayStepLoad } from "./types";

/**
 * The monthly gratuity provision (docs/HRM2_PLAN.md §4.9, Q20): a pay step,
 * filled by W1-E. `calculatePay` runs it after the provident fund. See
 * ./types.ts and the rules in lib/hr/gratuity-rules.ts.
 *
 * - With the provision switched on, each regular run adds the business's
 *   line `gratuity_provision`: what has built up to the period's last day
 *   under the rate of that day, less what the ledger already holds (Dr the
 *   salary expense, Cr Gratuity provision; lib/accounting/payroll-postings.ts).
 * - On the regular run whose period holds their last day, the gratuity End
 *   employment put on it (a one-off booked to the provision) is matched to
 *   what is provided: the shortfall is provided now, anything over is
 *   released (a negative line). So the payout comes out of the provision
 *   first and the rest is an expense. No monthly provision on that run.
 */

/** One person's share of what `load` reads. */
export interface GratuityStepData {
  rates: readonly PayRateLike[];
  /** What the ledger holds for them. */
  provided: number;
  /** Gratuity provision, the account a payout from the provision is booked to. */
  provisionAccountId: string | null;
}

export const GRATUITY_LINE_NAMES = {
  provision: "Gratuity provision",
  release: "Gratuity provision released",
  payout: "Gratuity",
} as const;

/** Reads, once per pay run, what the step needs for everyone on it (./gratuity-load.ts, kept out of the screens' bundle). */
export const load: PayStepLoad<GratuityStepData> = async (ctx) => (await import("./gratuity-load")).loadGratuityStep(ctx);

/** The lines the step adds to one person's pay, from what is already on it. Pure. */
export const apply: PayStepApply<GratuityStepData> = (ctx, items) => {
  const { hr, data, currency, period, employee } = ctx;
  if (!hr.featureEnabled || !hr.gratuity.enabled || !data || ctx.runKind !== "regular") return NO_PAY_STEP_LINES;
  const q = (value: number) => quantizeToCurrency(value, currency);
  if (settlesOnRun(employee, { kind: ctx.runKind, period })) {
    const fromProvision = items
      .filter((item) => item.kind === "gratuity" && data.provisionAccountId !== null && item.accountId === data.provisionAccountId)
      .reduce((total, item) => total + item.amount, 0);
    const gap = q(fromProvision - data.provided);
    if (gap === 0) return NO_PAY_STEP_LINES;
    return { items: [{ section: "employer", kind: "gratuity_provision", name: gap > 0 ? GRATUITY_LINE_NAMES.provision : GRATUITY_LINE_NAMES.release, amount: gap }], warnings: [] };
  }
  if (!hr.gratuity.provision) return NO_PAY_STEP_LINES;
  const basic = monthlyBasicOf(rateOn(data.rates, period.to), { weeklyHours: ctx.settings.weeklyHours, workDaysPerWeek: employee.workDays.length });
  const builtUp = gratuityAmount(serviceSpan(employee.hireDate, period.to), basic, hr.gratuity, currency, { ignoreMinimum: true });
  const due = q(builtUp - data.provided);
  if (due <= 0) return NO_PAY_STEP_LINES;
  return { items: [{ section: "employer", kind: "gratuity_provision", name: GRATUITY_LINE_NAMES.provision, amount: due }], warnings: [] };
};
