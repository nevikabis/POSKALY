import "server-only";

import { ApiError, ValidationError } from "@/lib/api/errors";
import { addDays } from "@/lib/dates/business-time";
import { closeFiscalPeriodChecked, latestClosedPeriod, type PeriodActor } from "@/lib/accounting/periods";
import { statementContext } from "@/lib/accounting/statements/statement-context";
import { fiscalYearStartOf, monthsBetween, presetPeriod, type FiscalYearStart } from "@/lib/accounting/statements/statement-period";

/** One complete financial year, and the calendar-month closes which protect it. */
export interface FiscalYearClosePlan {
  from: string;
  to: string;
  /** The calendar months the financial year touches, oldest first. */
  months: string[];
}

/**
 * The statements and the close use the same business-day boundaries. A
 * month-close is a calendar month, so a financial year that starts mid-month
 * protects each calendar month it touches rather than inventing partial
 * fiscal-period rows.
 */
export function fiscalYearClosePlan(from: string, start: FiscalYearStart): FiscalYearClosePlan {
  if (fiscalYearStartOf(from, start) !== from) {
    throw new ValidationError({ fiscalYearStart: ["Choose the first day of a financial year"] });
  }
  const period = presetPeriod("this_year", from, start);
  return { from: period.from, to: period.to, months: monthsBetween(period.from, period.to) };
}

/** The most recently completed financial years, newest first, for the picker. */
export function completedFiscalYearClosePlans(today: string, start: FiscalYearStart, count = 3): FiscalYearClosePlan[] {
  const plans: FiscalYearClosePlan[] = [];
  let currentStart = fiscalYearStartOf(today, start);
  for (let index = 0; index < count; index += 1) {
    currentStart = fiscalYearStartOf(addDays(currentStart, -1), start);
    plans.push(fiscalYearClosePlan(currentStart, start));
  }
  return plans;
}

/** The months in a plan which have not already been closed by an earlier close. */
export function openFiscalYearMonths(plan: FiscalYearClosePlan, closedThrough: string | null): string[] {
  return plan.months.filter((month) => !closedThrough || month > closedThrough);
}

export interface FiscalYearCloseResult {
  financialYear: FiscalYearClosePlan;
  /** The periods this request actually locked, in order. */
  closed: string[];
}

/**
 * Locks the selected, already-finished financial year's open months in order.
 * There is deliberately no closing journal: the balance sheet calculates
 * retained earnings from the journals every time. A failure keeps the months
 * before it closed, stops immediately, and carries its month to the screen.
 */
export async function closeFiscalYearChecked(
  fiscalYearStart: string,
  actor: PeriodActor,
  { now = new Date() }: { now?: Date } = {},
): Promise<FiscalYearCloseResult> {
  const ctx = await statementContext(now);
  const financialYear = fiscalYearClosePlan(fiscalYearStart, ctx.fiscalYearStart);
  if (financialYear.to >= ctx.today) {
    throw new ValidationError({ fiscalYearStart: ["Choose a financial year that has ended"] });
  }

  const latest = await latestClosedPeriod();
  const openMonths = openFiscalYearMonths(financialYear, latest?.label ?? null);
  const closed: string[] = [];

  for (const month of openMonths) {
    try {
      await closeFiscalPeriodChecked(month, actor, { now });
      closed.push(month);
    } catch (error) {
      if (error instanceof ApiError) {
        error.details = { ...(error.details ?? {}), month, financialYear };
      }
      throw error;
    }
  }

  return { financialYear, closed };
}
