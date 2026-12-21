import { addDays } from "@/lib/dates/business-time";
import type { PayItemSection, PayRunItemKind, PayRunKind, PfLedgerKind } from "@/lib/hr/hr-values";
import { quantizeToCurrency } from "@/lib/intl/money";
import type { HrPfBase, HrPfEligibility, HrVestingStep } from "@/lib/settings/sections/hr";

/**
 * The provident fund's rules (docs/HRM2_PLAN.md §4.8, Q19): who is a member
 * and from when, what the two shares are worked out on, how much of the
 * business's share is theirs after so many years, what a balance is, and
 * what is paid out and forfeited when they leave.
 *
 * Pure and client-safe: the pay step (./pay-steps/pf.ts), the ledgers
 * (lib/hr/provident-fund.ts), the screens and the tests read them the same way.
 *
 * - **Membership:** a date set by hand on the file (`employees.pf_member_from`)
 *   wins; without one, Settings → HR → Provident fund's rule gives it: the day
 *   they started, the day they were confirmed (`confirmed_on`, none until then),
 *   or so many months after they started. A member on the period's last day
 *   pays in for the whole period.
 * - **Base:** basic pay (with absences, unpaid leave and late days taken off)
 *   plus the lines marked "counts for the provident fund", or every earning.
 *   A bonus run counts only the marked lines (Q14: none, unless the owner says).
 * - **Vesting:** after `years` of service `percent` of the business's share is
 *   theirs; no steps at all means all of it from day one.
 */

/** Earnings that are never pay for the fund: money paid back to them, the fund itself and gratuity. */
export const PF_NOT_PAY_KINDS: ReadonlySet<PayRunItemKind> = new Set(["pf_payout", "gratuity", "gratuity_provision", "reimbursement"]);
/** The lines that make basic pay (as `calculatePay` reads basic for a percent line). */
export const PF_BASIC_KINDS: ReadonlySet<PayRunItemKind> = new Set(["basic", "unpaid_leave", "absence", "late", "early"]);

/** The share an opening balance belongs to, kept at the end of its entry key (`pf:opening:<employee>:employee`). */
export type PfShare = "employee" | "employer";
export const pfOpeningKey = (employeeId: string, share: PfShare) => `pf:opening:${employeeId}:${share}`;
export const gratuityOpeningKey = (employeeId: string) => `gratuity:opening:${employeeId}`;

/** A day `months` calendar months after `day`, the day of the month kept where the month has it (31 Jan + 1 → 28/29 Feb). */
export function addMonthsToDay(day: string, months: number): string {
  const [y, m, d] = day.split("-").map(Number) as [number, number, number];
  const index = y * 12 + (m - 1) + months;
  const year = Math.floor(index / 12);
  const month = (index % 12) + 1;
  const last = new Date(Date.UTC(year, month, 0)).getUTCDate();
  return `${String(year).padStart(4, "0")}-${String(month).padStart(2, "0")}-${String(Math.min(d, last)).padStart(2, "0")}`;
}

/** Service from the first day to the last, both counted: whole years, then months, then days. */
export interface ServiceSpan {
  years: number;
  months: number;
  days: number;
  /** All of it in years: whole years + months ÷ 12 + days ÷ 365. */
  totalYears: number;
}

export function serviceSpan(firstDay: string, lastDay: string): ServiceSpan {
  if (lastDay < firstDay) return { years: 0, months: 0, days: 0, totalYears: 0 };
  const end = addDays(lastDay, 1);
  const [fy, fm, fd] = firstDay.split("-").map(Number) as [number, number, number];
  const [ey, em, ed] = end.split("-").map(Number) as [number, number, number];
  let months = (ey - fy) * 12 + (em - fm);
  if (ed < fd) months -= 1;
  // A month-end start (31 Jan) reaches its month in a shorter month on its last day.
  while (months > 0 && addMonthsToDay(firstDay, months) > end) months -= 1;
  const anniversary = addMonthsToDay(firstDay, months);
  const days = Math.round((Date.UTC(ey, em - 1, ed) - Date.parse(`${anniversary}T00:00:00Z`)) / 86_400_000);
  const years = Math.floor(months / 12);
  const rest = months % 12;
  return { years, months: rest, days, totalYears: years + rest / 12 + days / 365 };
}

/** The settings the membership rule reads. */
export interface PfMembershipRule {
  eligible: HrPfEligibility;
  afterMonths: number;
}

/** The first day of membership: the date set by hand, else the rule's; null while the rule gives none yet (not confirmed). */
export function pfMemberFrom(
  employee: { hireDate: string; confirmedOn?: string | null; pfMemberFrom?: string | null },
  rule: PfMembershipRule,
): string | null {
  if (employee.pfMemberFrom) return employee.pfMemberFrom;
  if (rule.eligible === "from_hire") return employee.hireDate;
  if (rule.eligible === "after_confirmation") return employee.confirmedOn ?? null;
  return addMonthsToDay(employee.hireDate, rule.afterMonths);
}

/** Whether they pay in for a period: a member on its last day. */
export function pfMemberIn(memberFrom: string | null, period: { to: string }): boolean {
  return memberFrom !== null && memberFrom <= period.to;
}

/** A payslip line as the base reads it. */
export interface PfBaseItem {
  section: PayItemSection;
  kind: PayRunItemKind;
  amount: number;
}

/**
 * What the shares are worked out on: basic pay and the lines marked for the
 * fund, or every earning that is pay; a bonus run, only the marked lines.
 * Never below 0.
 */
export function pfBaseOf<T extends PfBaseItem>(items: readonly T[], options: { base: HrPfBase; runKind: PayRunKind; marked: (item: T) => boolean }): number {
  const earnings = items.filter((item) => item.section === "earning" && !PF_NOT_PAY_KINDS.has(item.kind));
  let total = 0;
  for (const item of earnings) {
    if (options.runKind === "bonus") {
      if (options.marked(item)) total += item.amount;
    } else if (options.base === "gross" || PF_BASIC_KINDS.has(item.kind) || options.marked(item)) {
      total += item.amount;
    }
  }
  return Math.max(0, total);
}

/** The two shares of a base, each rounded to the currency on its own. */
export function pfShares(base: number, percents: { employee: number | null; employer: number | null }, currency: string): { employee: number; employer: number } {
  const share = (percent: number | null) => (percent && percent > 0 ? quantizeToCurrency((base * percent) / 100, currency) : 0);
  return { employee: share(percents.employee), employer: share(percents.employer) };
}

/** How much of the business's share is theirs after `serviceYears`: the last step reached; no steps, all of it. */
export function pfVestedPercent(steps: readonly HrVestingStep[], serviceYears: number): number {
  if (steps.length === 0) return 100;
  let percent = 0;
  for (const step of [...steps].sort((a, b) => a.years - b.years)) {
    if (step.years <= serviceYears + 1e-9) percent = step.percent;
  }
  return percent;
}

/** A ledger line as a balance reads it. */
export interface PfLedgerLike {
  kind: PfLedgerKind;
  amount: number;
  entryKey: string;
}

/** Which share an opening line is: the end of its key says. */
export function openingShareOf(entryKey: string): PfShare {
  return entryKey.endsWith(":employer") ? "employer" : "employee";
}

/**
 * A member's balance, by share. Their own share holds what they paid in,
 * interest, adjustments and their opening balance; the business's share holds
 * what it paid in, its opening balance and what was forfeited. A payout comes
 * off their own share first.
 */
export function pfBalances(rows: readonly PfLedgerLike[], currency: string): { employee: number; employer: number; total: number } {
  let employee = 0;
  let employer = 0;
  let paid = 0;
  for (const row of rows) {
    if (row.kind === "payout") paid -= row.amount;
    else if (row.kind === "employer" || row.kind === "forfeit" || (row.kind === "opening" && openingShareOf(row.entryKey) === "employer")) employer += row.amount;
    else employee += row.amount;
  }
  const fromOwn = Math.min(Math.max(paid, 0), Math.max(employee, 0));
  const q = (value: number) => quantizeToCurrency(value, currency);
  const own = q(employee - fromOwn);
  const business = q(employer - (paid - fromOwn));
  return { employee: own, employer: business, total: q(own + business) };
}

/** What leaving settles: all of their own share and the vested part of the business's is paid out, the rest forfeited. */
export function pfSettlement(balance: { employee: number; employer: number }, vestedPercent: number, currency: string): { vested: number; payout: number; forfeit: number } {
  const q = (value: number) => quantizeToCurrency(value, currency);
  const vested = q((Math.max(0, balance.employer) * vestedPercent) / 100);
  return { vested, payout: q(balance.employee + vested), forfeit: q(balance.employer - vested) };
}

/** Whether a pay run settles someone's fund: a regular run whose period holds their last day. */
export function settlesOnRun(employee: { endDate: string | null }, run: { kind: PayRunKind; period: { to: string } }): boolean {
  return run.kind === "regular" && employee.endDate !== null && employee.endDate <= run.period.to;
}
