/**
 * The period the admin dashboard's stat cards are reading.
 *
 * Runtime-free so the server loader and the client picker share one definition
 * of "the last 7 days" instead of each doing the arithmetic. Held in the URL
 * (`?period=` or `?from=&to=`) like the Finance screens, so a figure can be
 * linked to and a named span keeps meaning itself tomorrow.
 *
 * Days are UTC days, the same bucket the dashboard's month aggregation and
 * Finance's `parseDayStart` already use.
 */

/**
 * One list of named periods for every picker — the dashboard, the lists' Date
 * filter and Sales History (which offers all but `all`) — so a shop reads the
 * same choices, in the same order and words, wherever it picks a period.
 */
export const DASHBOARD_PERIODS = [
  "today",
  "yesterday",
  "week",
  "last30",
  "month",
  "all",
] as const;

export type DashboardPeriodKey = (typeof DASHBOARD_PERIODS)[number];

/** English names for the periods, for when a locale has no `…period.<key>` yet. */
export const DASHBOARD_PERIOD_FALLBACK_LABELS: Record<DashboardPeriodKey, string> =
  {
    today: "Today",
    yesterday: "Yesterday",
    week: "Last 7 days",
    last30: "Last 30 days",
    month: "This month",
    all: "All time",
  };

/** `from`/`to` are inclusive UTC bounds: 00:00:00.000 and 23:59:59.999. */
export interface DashboardRange {
  from: Date;
  to: Date;
}

const DAY_MS = 24 * 60 * 60 * 1000;

function utcDayStart(date: Date): Date {
  return new Date(
    Date.UTC(date.getUTCFullYear(), date.getUTCMonth(), date.getUTCDate()),
  );
}

/** The same day at its last instant, so a range ending "today" includes today. */
function utcDayEnd(dayStart: Date): Date {
  return new Date(dayStart.getTime() + DAY_MS - 1);
}

/** "2026-08-27", the form the URL and date-filter's `parseDay` agree on. */
export function toDayString(date: Date): string {
  return date.toISOString().slice(0, 10);
}

/** Named spans resolved against a clock. `all` has no range. */
export function resolveNamedPeriod(
  key: DashboardPeriodKey,
  now = new Date(),
): DashboardRange | null {
  const today = utcDayStart(now);
  switch (key) {
    case "today":
      return { from: today, to: utcDayEnd(today) };
    case "yesterday": {
      const yesterday = new Date(today.getTime() - DAY_MS);
      return { from: yesterday, to: utcDayEnd(yesterday) };
    }
    case "week":
      // The last 7 days, today included — not the calendar week. A week that
      // starts on Monday is only today on a Monday, so the period read as
      // empty one day in seven, and its trend badge compared it with Sunday.
      return {
        from: new Date(today.getTime() - 6 * DAY_MS),
        to: utcDayEnd(today),
      };
    case "last30":
      // The last 30 days, today included, as "week" is the last 7.
      return {
        from: new Date(today.getTime() - 29 * DAY_MS),
        to: utcDayEnd(today),
      };
    case "month":
      return {
        from: new Date(
          Date.UTC(today.getUTCFullYear(), today.getUTCMonth(), 1),
        ),
        to: utcDayEnd(today),
      };
    default:
      return null;
  }
}

/**
 * The dashboard's period as business days: a named one, or a range picked on
 * the calendar ("custom"). `all` has no days (both empty) until the server
 * finds the first sale.
 */
export interface DashboardDays {
  key: DashboardPeriodKey | "custom";
  from: string;
  to: string;
}

function isDayString(value: unknown): value is string {
  return typeof value === "string" && /^\d{4}-\d{2}-\d{2}$/.test(value) && !Number.isNaN(Date.parse(`${value}T00:00:00.000Z`));
}

function shiftDay(day: string, days: number): string {
  const date = new Date(`${day}T00:00:00.000Z`);
  date.setUTCDate(date.getUTCDate() + days);
  return date.toISOString().slice(0, 10);
}

/** The days a named period covers, counted back from `today` (a business day). */
export function dashboardPeriodDays(key: DashboardPeriodKey, today: string): DashboardDays {
  switch (key) {
    case "today":
      return { key, from: today, to: today };
    case "yesterday":
      return { key, from: shiftDay(today, -1), to: shiftDay(today, -1) };
    case "week":
      return { key, from: shiftDay(today, -6), to: today };
    case "last30":
      return { key, from: shiftDay(today, -29), to: today };
    case "month":
      return { key, from: `${today.slice(0, 8)}01`, to: today };
    default:
      return { key: "all", from: "", to: "" };
  }
}

/**
 * The period a dashboard URL asks for: `?from=&to=` (two days, ending no later
 * than today), else `?period=`, else today. An odd URL reads as today, never
 * as an error; a picked range that is a named period's days is that period.
 */
export function dashboardPeriodOf(
  params: { period?: string; from?: string; to?: string },
  today: string,
): DashboardDays {
  if (isDayString(params.from) && isDayString(params.to)) {
    const [first, last] = params.from <= params.to ? [params.from, params.to] : [params.to, params.from];
    const to = last > today ? today : last;
    if (first <= to) {
      const named = DASHBOARD_PERIODS.map((key) => dashboardPeriodDays(key, today)).find(
        (period) => period.from === first && period.to === to,
      );
      return named ?? { key: "custom", from: first, to };
    }
  }
  const key = (DASHBOARD_PERIODS as readonly string[]).includes(params.period ?? "")
    ? (params.period as DashboardPeriodKey)
    : "today";
  return dashboardPeriodDays(key, today);
}

/**
 * The sales overview's own spans (dashboard v4's design): its chart may read
 * another stretch than the page's figures (`?chart=`), the last two weeks
 * among them. Without one it reads the page's period.
 */
export const CHART_SPANS = ["today", "yesterday", "week", "fortnight", "month"] as const;
export type ChartSpan = (typeof CHART_SPANS)[number];

export function isChartSpan(value: unknown): value is ChartSpan {
  return typeof value === "string" && (CHART_SPANS as readonly string[]).includes(value);
}

/** The days a chart span covers, counted back from `today`; the two weeks are a range of their own. */
export function chartSpanDays(span: ChartSpan, today: string): DashboardDays {
  return span === "fortnight" ? { key: "custom", from: shiftDay(today, -13), to: today } : dashboardPeriodDays(span, today);
}
