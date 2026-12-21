import { hasPermission } from "@/lib/access/permissions";
import { addDays, monthDays } from "@/lib/dates/business-time";

/**
 * The dashboard of someone who works the till (cashier dashboard audit,
 * 2026-10-18): who gets it, a drawer that is not today's, when money figures
 * stay hidden under a blind close, and how far a sales target has come.
 * Runtime-free, so the server sections and the tests share one definition.
 */

/**
 * The till view: someone who may open the POS but not read the business's
 * sales. They get their shift, their own work and quick ways back to the
 * till instead of the owner's figures (G1, G2).
 */
export function isTillFocused(permissions: readonly string[]): boolean {
  return hasPermission(permissions, "pos.access") && !hasPermission(permissions, "reports.sales");
}

/**
 * A drawer open now that is not plainly this person's shift today: opened on
 * an earlier business day, or by someone else (shift audit R5's rule, on
 * business days rather than the browser's).
 */
export type DrawerStaleness = "earlierDay" | "otherCashier" | null;

export function drawerStaleness(params: { openedDay: string; today: string; openedById: string; userId: string }): DrawerStaleness {
  if (params.openedDay < params.today) return "earlierDay";
  if (params.openedById !== params.userId) return "otherCashier";
  return null;
}

/**
 * G9: under Settings → POS "Blind close", someone without
 * `pos.view_expected_cash` must not work out what their drawer should hold
 * before they count it. Their own money figures stay hidden while a drawer
 * of theirs is open; counts (sales, items) still show.
 */
export function hidesShiftMoney(params: { blindClose: boolean; permissions: readonly string[]; hasOpenShift: boolean }): boolean {
  return params.blindClose && params.hasOpenShift && !hasPermission(params.permissions, "pos.view_expected_cash");
}

// ---------------------------------------------------------------- targets

export const SALES_TARGET_PERIODS = ["daily", "weekly", "monthly"] as const;
export type SalesTargetPeriod = (typeof SALES_TARGET_PERIODS)[number];

/** R5: what one person should sell (net, before tax) a day, a week (Monday on) and a month; null for none. */
export type SalesTargets = Record<SalesTargetPeriod, number | null>;

export const NO_SALES_TARGETS: SalesTargets = { daily: null, weekly: null, monthly: null };

/** Stored targets as the screens read them: a positive amount, or null. */
export function normalizeSalesTargets(raw: unknown): SalesTargets {
  const source = raw && typeof raw === "object" ? (raw as Record<string, unknown>) : {};
  const read = (value: unknown) => (typeof value === "number" && Number.isFinite(value) && value > 0 ? value : null);
  return { daily: read(source.daily), weekly: read(source.weekly), monthly: read(source.monthly) };
}

export function hasSalesTargets(targets: SalesTargets): boolean {
  return SALES_TARGET_PERIODS.some((period) => targets[period] !== null);
}

/** "2026-10-18" (a Sunday) → "2026-10-12", the Monday that week started. */
export function weekStartOf(day: string): string {
  const weekday = new Date(`${day}T00:00:00.000Z`).getUTCDay();
  return addDays(day, -((weekday + 6) % 7));
}

/** The business days each target covers, up to and including today. */
export function targetWindows(today: string): Record<SalesTargetPeriod, { from: string; to: string }> {
  return {
    daily: { from: today, to: today },
    weekly: { from: weekStartOf(today), to: today },
    monthly: { from: monthDays(today.slice(0, 7)).first, to: today },
  };
}

/**
 * How much of the period has gone, today counted whole: the mark a steady
 * pace would have reached. Null for a day, where the bar alone says it.
 */
export function periodElapsed(period: SalesTargetPeriod, today: string): number | null {
  if (period === "daily") return null;
  if (period === "weekly") return ((new Date(`${today}T00:00:00.000Z`).getUTCDay() + 6) % 7 + 1) / 7;
  const { last } = monthDays(today.slice(0, 7));
  return Number(today.slice(8, 10)) / Number(last.slice(8, 10));
}

export interface TargetProgress {
  /** Achieved over target, in percent; above 100 once beaten, below 0 after a day of returns. */
  percent: number;
  reached: boolean;
  /** What is left to sell; 0 once reached. */
  remaining: number;
}

export function targetProgress(achieved: number, target: number): TargetProgress {
  const percent = target > 0 ? (achieved / target) * 100 : 0;
  return { percent, reached: achieved >= target, remaining: Math.max(0, target - achieved) };
}
