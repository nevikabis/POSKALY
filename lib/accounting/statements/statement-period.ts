import { addDays, isDay } from "@/lib/dates/business-time";

/**
 * The periods a statement reads (PLAN §4.7), as business days.
 *
 * Every statement buckets by `Journal.day`, the calendar day an event fell
 * on where the business is, so a period here is a pair of those days,
 * inclusive, never two instants. The presets count from the business's
 * fiscal year start (`settings.general.fiscalYearStart`, a month and a day):
 * a business whose year starts on 1 July reads "this year" as 1 July to
 * 30 June and its quarters as July–September, October–December, …
 *
 * A start day the month does not have (30 February) is that month's last
 * day. A quarter keeps the start's day of the month: a year starting on
 * 6 April has quarters starting 6 April, 6 July, 6 October and 6 January.
 *
 * Runtime-free: the screens and the routes resolve the same URL to the
 * same days.
 */

export const STATEMENT_PRESETS = [
  "this_month",
  "last_month",
  "this_quarter",
  "last_quarter",
  "this_year",
  "last_year",
] as const;

export type StatementPreset = (typeof STATEMENT_PRESETS)[number];
export type StatementPeriodKey = StatementPreset | "custom";

/** The "as of" days a balance sheet offers: today and the ends of the last month, quarter and year. */
export const AS_OF_PRESETS = ["today", "last_month_end", "last_quarter_end", "last_year_end"] as const;
export type AsOfPreset = (typeof AS_OF_PRESETS)[number];

export interface FiscalYearStart {
  /** 1–12. */
  month: number;
  /** 1–31, clamped to the month's length. */
  day: number;
}

export interface StatementPeriod {
  key: StatementPeriodKey;
  /** First business day, inclusive. */
  from: string;
  /** Last business day, inclusive. */
  to: string;
}

export const DEFAULT_FISCAL_YEAR_START: FiscalYearStart = { month: 1, day: 1 };

const pad = (value: number, width = 2) => String(value).padStart(width, "0");

function daysInMonth(year: number, month: number): number {
  return new Date(Date.UTC(year, month, 0)).getUTCDate();
}

/** A fiscal year start the settings may hold, made safe (anything odd reads as 1 January). */
export function normalizeFiscalYearStart(value: unknown): FiscalYearStart {
  const raw = (value ?? {}) as { month?: unknown; day?: unknown };
  const month = Number(raw.month);
  const day = Number(raw.day);
  return {
    month: Number.isInteger(month) && month >= 1 && month <= 12 ? month : 1,
    day: Number.isInteger(day) && day >= 1 && day <= 31 ? day : 1,
  };
}

/** The day `months` whole months after `year-month`, on `day` (clamped to the month). */
function monthDay(year: number, month: number, months: number, day: number): string {
  const index = year * 12 + (month - 1) + months;
  const y = Math.floor(index / 12);
  const m = (index % 12) + 1;
  return `${pad(y, 4)}-${pad(m)}-${pad(Math.min(day, daysInMonth(y, m)))}`;
}

const parts = (day: string) => day.split("-").map(Number) as [number, number, number];

/** The first day of the fiscal year `day` falls in. */
export function fiscalYearStartOf(day: string, start: FiscalYearStart = DEFAULT_FISCAL_YEAR_START): string {
  const [year] = parts(day);
  const candidate = monthDay(year, start.month, 0, start.day);
  return candidate <= day ? candidate : monthDay(year - 1, start.month, 0, start.day);
}

/** The first day of the fiscal quarter `day` falls in. */
function fiscalQuarterStartOf(day: string, start: FiscalYearStart): string {
  const yearStart = fiscalYearStartOf(day, start);
  const [y, m] = parts(yearStart);
  let quarter = monthDay(y, m, 0, start.day);
  for (let i = 1; i < 4; i += 1) {
    const next = monthDay(y, m, i * 3, start.day);
    if (next > day) break;
    quarter = next;
  }
  return quarter;
}

/** The day a span starting on `first` and lasting `months` months ends on. */
function spanEnd(first: string, months: number, start: FiscalYearStart): string {
  const [y, m] = parts(first);
  return addDays(monthDay(y, m, months, start.day), -1);
}

/** A calendar month: months are calendar months whatever the fiscal year. */
function monthOf(day: string, months = 0): { from: string; to: string } {
  const [y, m] = parts(day);
  const from = monthDay(y, m, months, 1);
  const [fy, fm] = parts(from);
  return { from, to: `${pad(fy, 4)}-${pad(fm)}-${pad(daysInMonth(fy, fm))}` };
}

/** A named period, resolved against today (a business day). */
export function presetPeriod(
  key: StatementPreset,
  today: string,
  start: FiscalYearStart = DEFAULT_FISCAL_YEAR_START,
): StatementPeriod {
  switch (key) {
    case "this_month":
      return { key, ...monthOf(today) };
    case "last_month":
      return { key, ...monthOf(today, -1) };
    case "this_quarter": {
      const from = fiscalQuarterStartOf(today, start);
      return { key, from, to: spanEnd(from, 3, start) };
    }
    case "last_quarter": {
      const from = fiscalQuarterStartOf(addDays(fiscalQuarterStartOf(today, start), -1), start);
      return { key, from, to: spanEnd(from, 3, start) };
    }
    case "this_year": {
      const from = fiscalYearStartOf(today, start);
      return { key, from, to: spanEnd(from, 12, start) };
    }
    case "last_year": {
      const from = fiscalYearStartOf(addDays(fiscalYearStartOf(today, start), -1), start);
      return { key, from, to: spanEnd(from, 12, start) };
    }
  }
}

export function isStatementPreset(value: unknown): value is StatementPreset {
  return typeof value === "string" && (STATEMENT_PRESETS as readonly string[]).includes(value);
}

/**
 * The period a statement's URL asks for: picked days win (`from`/`to`,
 * a real pair in order), then a named preset, then `fallback`. A hand-edited
 * URL reads as the fallback rather than an error.
 */
export function resolveStatementPeriod(
  search: { period?: string | null; from?: string | null; to?: string | null },
  today: string,
  start: FiscalYearStart = DEFAULT_FISCAL_YEAR_START,
  fallback: StatementPreset = "this_month",
): StatementPeriod {
  const from = search.from ?? "";
  const to = search.to ?? "";
  if (isDay(from) && isDay(to) && from <= to) return { key: "custom", from, to };
  const key = isStatementPreset(search.period) ? search.period : fallback;
  return presetPeriod(key, today, start);
}

/** The day an "as of" preset stands for. */
export function asOfPresetDay(key: AsOfPreset, today: string, start: FiscalYearStart = DEFAULT_FISCAL_YEAR_START): string {
  switch (key) {
    case "today":
      return today;
    case "last_month_end":
      return addDays(monthOf(today).from, -1);
    case "last_quarter_end":
      return addDays(fiscalQuarterStartOf(today, start), -1);
    case "last_year_end":
      return addDays(fiscalYearStartOf(today, start), -1);
  }
}

/** The "as of" day a balance sheet's URL asks for: a picked day, else a preset, else today. */
export function resolveAsOf(
  search: { asOf?: string | null; preset?: string | null },
  today: string,
  start: FiscalYearStart = DEFAULT_FISCAL_YEAR_START,
): { key: AsOfPreset | "custom"; asOf: string } {
  if (isDay(search.asOf ?? "")) return { key: "custom", asOf: search.asOf! };
  const key = (AS_OF_PRESETS as readonly string[]).includes(search.preset ?? "") ? (search.preset as AsOfPreset) : "today";
  return { key, asOf: asOfPresetDay(key, today, start) };
}

/** The business months a period touches, oldest first ("2026-09", "2026-10"). */
export function monthsBetween(from: string, to: string): string[] {
  const out: string[] = [];
  let [y, m] = parts(from);
  const end = to.slice(0, 7);
  for (let guard = 0; guard < 1200; guard += 1) {
    const month = `${pad(y, 4)}-${pad(m)}`;
    if (month > end) break;
    out.push(month);
    m += 1;
    if (m > 12) {
      m = 1;
      y += 1;
    }
  }
  return out;
}

// ---------------------------------------------------------------------------
// Views: the total, a column per branch or month, or a comparison
// ---------------------------------------------------------------------------

/**
 * How a statement lays out its figures (the 2026-10-19 statements review,
 * gaps 2 and 3): the period's total; a column per branch or per month with
 * the total beside them; or the period beside the one just before it, or
 * beside the same days a year earlier, with the change.
 */
export const STATEMENT_VIEWS = ["total", "branches", "months", "previous", "last_year"] as const;
export type StatementView = (typeof STATEMENT_VIEWS)[number];
export type ComparisonView = Extract<StatementView, "previous" | "last_year">;

/** A column per month for at most this many months; a longer period reads as its total, and says so. */
export const MAX_MONTH_COLUMNS = 24;

export const isComparisonView = (view: StatementView): view is ComparisonView => view === "previous" || view === "last_year";

export function isStatementView(value: unknown): value is StatementView {
  return typeof value === "string" && (STATEMENT_VIEWS as readonly string[]).includes(value);
}

/**
 * The view a URL asks for, among those the statement offers. `byLocation=1`,
 * the profit and loss's earlier switch, still reads as "branches"; anything
 * else unknown reads as the total.
 */
export function resolveStatementView(
  search: { view?: string | null; byLocation?: string | boolean | null },
  offered: readonly StatementView[],
): StatementView {
  const asked = isStatementView(search.view)
    ? search.view
    : search.byLocation === true || search.byLocation === "1" || search.byLocation === "true"
      ? "branches"
      : "total";
  return offered.includes(asked) ? asked : "total";
}

const isMonthEnd = (day: string) => addDays(day, 1).endsWith("-01");

/** `day` moved by whole months: its day of the month clamped, and a month's last day kept its month's last day. */
export function shiftDay(day: string, months: number): string {
  const [y, m, d] = parts(day);
  return isMonthEnd(day) ? monthOf(day, months).to : monthDay(y, m, months, d);
}

const dayNumber = (day: string) => {
  const [y, m, d] = parts(day);
  return Date.UTC(y, m - 1, d) / 86_400_000;
};

/** How many whole months `from`…`to` spans, counted from `from`'s day (a month, a quarter, a fiscal year); null when it is not whole months. */
function wholeMonths(from: string, to: string): number | null {
  const [y, m, d] = parts(from);
  const startsMonth = d === 1;
  for (let n = 1; n <= 1200; n += 1) {
    const end = startsMonth ? monthOf(from, n - 1).to : addDays(monthDay(y, m, n, d), -1);
    if (end === to) return n;
    if (end > to) return null;
  }
  return null;
}

/**
 * The period a comparison sets beside `period`. "previous": as many whole
 * months just before it when it is whole months (last month for a month,
 * the quarter before for a quarter, the year before for a year), else as
 * many days just before it. "last_year": the same days a year earlier, a
 * month's last day kept a month's last day (29 February reads 28 February).
 */
export function comparisonPeriod(period: { from: string; to: string }, view: ComparisonView): { from: string; to: string } {
  if (view === "last_year") return { from: shiftDay(period.from, -12), to: shiftDay(period.to, -12) };
  const to = addDays(period.from, -1);
  const months = wholeMonths(period.from, period.to);
  if (months !== null) {
    const [y, m, d] = parts(period.from);
    return { from: d === 1 ? monthOf(period.from, -months).from : monthDay(y, m, -months, d), to };
  }
  // A month so far (the 1st to a day in it): the same days of the month before.
  if (period.from.endsWith("-01") && period.from.slice(0, 7) === period.to.slice(0, 7)) {
    const [ty, tm, td] = parts(period.to);
    return { from: shiftDay(period.from, -1), to: monthDay(ty, tm, -1, td) };
  }
  const days = dayNumber(period.to) - dayNumber(period.from) + 1;
  return { from: addDays(to, -(days - 1)), to };
}

/** The day a balance sheet's comparison reads: a month earlier ("previous") or a year earlier. */
export function comparisonDay(day: string, view: ComparisonView): string {
  return shiftDay(day, view === "last_year" ? -12 : -1);
}

/** The month columns of a period: each month it touches, its days clipped to the period. */
export function monthColumns(from: string, to: string): Array<{ month: string; from: string; to: string }> {
  return monthsBetween(from, to).map((month) => {
    const first = `${month}-01`;
    const last = monthOf(first).to;
    return { month, from: first < from ? from : first, to: last > to ? to : last };
  });
}
