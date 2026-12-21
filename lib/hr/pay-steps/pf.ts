import { pfBaseOf, pfMemberIn, pfSettlement, pfShares, pfVestedPercent, serviceSpan, settlesOnRun } from "@/lib/hr/pf-rules";
import { quantizeToCurrency } from "@/lib/intl/money";
import { NO_PAY_STEP_LINES, type PayStepApply, type PayStepItem, type PayStepLine, type PayStepLoad } from "./types";

/**
 * The provident fund's two shares (docs/HRM2_PLAN.md §4.8, Q19): a pay step,
 * filled by W1-E. `calculatePay` runs it after every earning and the regular
 * deductions. See ./types.ts and the rules in lib/hr/pf-rules.ts.
 *
 * For a member: their share kept back (`pf_employee`) and the business's
 * share added (`pf_employer`), both on the base Settings → HR names, both owed
 * to Provident fund payable (lib/accounting/payroll-postings.ts). Approving
 * the run writes them into the fund's ledger (lib/hr/provident-fund.ts).
 *
 * On the regular run whose period holds their last day, a fund the business
 * holds is settled on the payslip: whatever "Provident fund paid out" lines
 * leaving already put on it (one-offs made by End employment, from the
 * balance as it stood then) are topped up or trimmed to the whole balance,
 * this period's shares included, with only the vested part of the business's
 * share; the rest of the business's share comes back to it as a negative
 * `pf_employer` line. A separate fund pays its members itself: nothing is
 * added, and the ledger records the settlement at approval.
 */

/** One person's share of what `load` reads. */
export interface PfStepData {
  /** Their first day as a member, set by hand or by the rule; null while none. */
  memberFrom: string | null;
  /** Their pending one-offs marked "counts for the provident fund". */
  markedOneOffIds: readonly string[];
  /** The names of their recurring earnings so marked. */
  markedNames: readonly string[];
  /** The names of the variable pay types so marked. */
  markedVariableNames: readonly string[];
  /** Their balance from the ledger (approved runs, opening balances), by share. */
  balance: { employee: number; employer: number };
  /** Provident fund payable, where both shares are owed. */
  accountId: string | null;
}

export const PF_LINE_NAMES = {
  employee: "Provident fund",
  employer: "Provident fund (business's share)",
  payout: "Provident fund paid out",
  forfeit: "Provident fund forfeited (not vested)",
} as const;

/** Reads, once per pay run, what the step needs for everyone on it (./pf-load.ts, kept out of the screens' bundle). */
export const load: PayStepLoad<PfStepData> = async (ctx) => (await import("./pf-load")).loadPfStep(ctx);

/** Whether a line is marked to count for the fund. */
function markedBy(data: PfStepData) {
  const oneOffs = new Set(data.markedOneOffIds);
  const names = new Set(data.markedNames);
  return (item: PayStepItem) =>
    (item.oneOffId !== null && oneOffs.has(item.oneOffId)) ||
    (item.kind === "allowance" && names.has(item.name)) ||
    (item.kind === "variable" && data.markedVariableNames.some((name) => item.name === name || item.name.startsWith(`${name} `)));
}

/** The lines the step adds to one person's pay, from what is already on it. Pure. */
export const apply: PayStepApply<PfStepData> = (ctx, items) => {
  const { hr, data, currency, period, employee } = ctx;
  if (!hr.featureEnabled || !hr.pf.enabled || !data) return NO_PAY_STEP_LINES;
  const q = (value: number) => quantizeToCurrency(value, currency);
  const lines: PayStepLine[] = [];
  const member = pfMemberIn(data.memberFrom, period);
  const shares = member
    ? pfShares(pfBaseOf(items, { base: hr.pf.base, runKind: ctx.runKind, marked: markedBy(data) }), { employee: hr.pf.employeePercent, employer: hr.pf.employerPercent }, currency)
    : { employee: 0, employer: 0 };
  if (shares.employee > 0) lines.push({ section: "deduction", kind: "pf_employee", name: PF_LINE_NAMES.employee, amount: shares.employee, accountId: data.accountId });
  if (shares.employer > 0) lines.push({ section: "employer", kind: "pf_employer", name: PF_LINE_NAMES.employer, amount: shares.employer });

  if (hr.pf.heldBy === "business" && settlesOnRun(employee, { kind: ctx.runKind, period })) {
    const vested = pfVestedPercent(hr.pf.vesting, serviceSpan(employee.hireDate, employee.endDate!).totalYears);
    const due = pfSettlement({ employee: data.balance.employee + shares.employee, employer: data.balance.employer + shares.employer }, vested, currency);
    const already = items.filter((item) => item.kind === "pf_payout").reduce((total, item) => total + item.amount, 0);
    const topUp = q(due.payout - already);
    if (topUp !== 0) lines.push({ section: "earning", kind: "pf_payout", name: PF_LINE_NAMES.payout, amount: topUp, accountId: data.accountId });
    if (due.forfeit !== 0) lines.push({ section: "employer", kind: "pf_employer", name: PF_LINE_NAMES.forfeit, amount: -due.forfeit });
  }
  return lines.length ? { items: lines, warnings: [] } : NO_PAY_STEP_LINES;
};
