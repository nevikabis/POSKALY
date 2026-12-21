import type { EmploymentType } from "@/lib/hr/hr-values";
import { countedDays, dailyOfMonthly, hourlyValue, rateOn, type PayRateLike } from "@/lib/hr/pay-rules";
import type { HrLateRule, HrLateTier, HrProrateBy } from "@/lib/settings/sections/hr";

/**
 * The late and early rule (docs/HRM2_PLAN.md §4.4, Q12, Q13), pure: from the
 * days someone came late (or left early) past the grace, forgiven days already
 * left out, what comes off their pay.
 *
 *   days     every `latesPerDeduction` late days past the free ones cost
 *            `deductDays` days of pay, at the rate of the day that completes them
 *   minutes  every late minute at a minute's pay (a month's standard hours)
 *   fixed    `fixedAmount` a late day
 *   tiers    each late day costs the days of the tier its minutes fall in
 *
 * The first `freeLates` late days of the period cost nothing, in every mode.
 * `maxDaysPerPeriod` stops it: in days and tiers at that many days, by the
 * minute or fixed at that many days' pay. A day's pay is the attendance
 * deduction's (a monthly rate over the period's days, a daily rate, an hourly
 * rate over a working day's hours); a minute's is an hour's (lib/hr/pay-rules.ts
 * `hourlyValue`) over 60. Client-safe: the pay step and the tests read it.
 */

/** A day late (or gone early) past the grace, with its minutes. */
export interface LateDay {
  day: string;
  minutes: number;
}

/** What a day's and a minute's pay are read from. */
export interface LateValueFacts {
  period: { from: string; to: string };
  prorateBy: HrProrateBy;
  workDays: readonly number[];
  weeklyHours: number;
  rates: readonly PayRateLike[];
}

/** Values of one day and one minute of someone's pay on a day; null with no rate that day. */
export function lateValuesOn(day: string, facts: LateValueFacts): { day: number; minute: number } | null {
  const rate = rateOn(facts.rates, day);
  if (!rate) return null;
  const workDaysPerWeek = facts.workDays.length;
  const dayHours = workDaysPerWeek > 0 ? facts.weeklyHours / workDaysPerWeek : 0;
  const minute = hourlyValue(rate, { weeklyHours: facts.weeklyHours, workDaysPerWeek }) / 60;
  if (rate.payType === "monthly") {
    const periodDays = countedDays(facts.period.from, facts.period.to, facts.prorateBy, facts.workDays);
    return { day: dailyOfMonthly(rate.amount, periodDays), minute };
  }
  return { day: rate.payType === "daily" ? rate.amount : rate.amount * dayHours, minute };
}

/** Whether someone's department or employment type keeps them out of the rule. */
export function lateRuleExempt(rule: Pick<HrLateRule, "exemptDepartmentIds" | "exemptEmploymentTypes">, person: { departmentId: string | null; employmentType: EmploymentType }): boolean {
  return (person.departmentId !== null && rule.exemptDepartmentIds.includes(person.departmentId)) || rule.exemptEmploymentTypes.includes(person.employmentType);
}

/** The tier a day late by `minutes` falls in: from its first minute, up to (not including) its last; none when no tier holds it. */
export function lateTierOf(tiers: readonly HrLateTier[], minutes: number): HrLateTier | null {
  return tiers.find((tier) => minutes >= tier.fromMinutes && (tier.toMinutes === null || minutes < tier.toMinutes)) ?? null;
}

export interface LateDeduction {
  /** Late days counted (forgiven ones were never handed in). */
  lateDays: number;
  /** Of them, past the free ones. */
  chargedDays: number;
  /** Minutes on the charged days. */
  minutes: number;
  /** Days of pay taken (days and tiers); null by the minute or fixed. */
  daysTaken: number | null;
  /** What comes off, before rounding; 0 when nothing does. */
  amount: number;
  /** The line's quantity and rate: days at a day's pay, minutes at a minute's, late days at the fixed amount. */
  quantity: number | null;
  rate: number | null;
  /** The cap held it back. */
  capped: boolean;
}

/** What the rule takes off for these late (or early) days (see the file comment). */
export function lateDeduction(rule: HrLateRule, lateDays: readonly LateDay[], valueOn: (day: string) => { day: number; minute: number } | null): LateDeduction {
  const counted = [...lateDays].filter((entry) => entry.minutes > 0).sort((a, b) => a.day.localeCompare(b.day));
  const charged = counted.slice(Math.max(0, Math.trunc(rule.freeLates)));
  const minutes = charged.reduce((total, entry) => total + entry.minutes, 0);
  const result: LateDeduction = { lateDays: counted.length, chargedDays: charged.length, minutes, daysTaken: null, amount: 0, quantity: null, rate: null, capped: false };
  if (charged.length === 0) return result;
  const cap = rule.maxDaysPerPeriod;
  const dayRates = new Set<number>();

  if (rule.mode === "days" || rule.mode === "tiers") {
    let days = 0;
    let amount = 0;
    const take = (wanted: number, day: string) => {
      if (wanted <= 0) return;
      const value = valueOn(day);
      if (!value) return;
      const room = cap === null ? wanted : Math.max(0, cap - days);
      const taken = Math.min(wanted, room);
      if (taken < wanted) result.capped = true;
      if (taken <= 0) return;
      days += taken;
      amount += taken * value.day;
      dayRates.add(value.day);
    };
    if (rule.mode === "days") {
      const per = Math.max(1, Math.trunc(rule.latesPerDeduction));
      charged.forEach((entry, index) => {
        if ((index + 1) % per === 0) take(rule.deductDays, entry.day);
      });
    } else {
      for (const entry of charged) take(lateTierOf(rule.tiers, entry.minutes)?.days ?? 0, entry.day);
    }
    result.daysTaken = days;
    result.amount = amount;
    result.quantity = days > 0 ? days : null;
    result.rate = dayRates.size === 1 ? [...dayRates][0]! : null;
    return result;
  }

  let amount = 0;
  const minuteRates = new Set<number>();
  for (const entry of charged) {
    const value = valueOn(entry.day);
    if (!value) continue;
    if (rule.mode === "minutes") {
      amount += entry.minutes * value.minute;
      minuteRates.add(value.minute);
    } else {
      amount += rule.fixedAmount ?? 0;
    }
  }
  if (cap !== null) {
    const last = valueOn(charged[charged.length - 1]!.day);
    const most = last ? cap * last.day : amount;
    if (amount > most) {
      amount = most;
      result.capped = true;
    }
  }
  result.amount = amount;
  if (!result.capped) {
    result.quantity = rule.mode === "minutes" ? minutes : charged.length;
    result.rate = rule.mode === "minutes" ? (minuteRates.size === 1 ? [...minuteRates][0]! : null) : (rule.fixedAmount ?? null);
  }
  return result;
}
