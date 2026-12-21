import type { ReportPreset } from "@/lib/reports/report-period";

/**
 * Sales History's URL (G8): the period, branch, register and cashier live in
 * the address bar, so a refresh, Back or a shared link opens the same view.
 * The same words go to `/api/pos/reports`. Read by the page (server) and the
 * screen (client), so it imports nothing server-only.
 */

/** The hub's presets the till offers. */
export const SALES_HISTORY_PRESETS = ["today", "yesterday", "last_7_days", "last_30_days", "this_month"] as const satisfies readonly ReportPreset[];
export type SalesHistoryPreset = (typeof SALES_HISTORY_PRESETS)[number];

/** A preset, resolved by the server against the business's today, or two picked days. */
export type SalesHistoryPeriod = { preset: SalesHistoryPreset } | { preset: null; from: string; to: string };

export interface SalesHistoryQuery {
  period: SalesHistoryPeriod;
  locationId: string;
  registerId: string;
  cashierId: string;
}

const DAY = /^\d{4}-\d{2}-\d{2}$/;
const ID = /^[a-f\d]{24}$/i;

const idOf = (value: string | null | undefined) => (value && ID.test(value) ? value : "");

/** The query a URL stands for; an odd value reads as its default (today, every branch), never an error. */
export function parseSalesHistoryQuery(search: URLSearchParams): SalesHistoryQuery {
  const from = search.get("from") ?? "";
  const to = search.get("to") ?? "";
  const preset = search.get("period") ?? "";
  const period: SalesHistoryPeriod =
    DAY.test(from) && DAY.test(to) && from <= to
      ? { preset: null, from, to }
      : { preset: (SALES_HISTORY_PRESETS as readonly string[]).includes(preset) ? (preset as SalesHistoryPreset) : "today" };
  return {
    period,
    locationId: idOf(search.get("locationId")),
    registerId: idOf(search.get("registerId")),
    cashierId: idOf(search.get("cashierId")),
  };
}

/** The query as URL words: only what differs from the default view, so the plain page stays `/sales/reports`. */
export function salesHistorySearch(query: SalesHistoryQuery): URLSearchParams {
  const search = new URLSearchParams();
  if (query.period.preset === null) {
    search.set("from", query.period.from);
    search.set("to", query.period.to);
  } else if (query.period.preset !== "today") {
    search.set("period", query.period.preset);
  }
  if (query.locationId) search.set("locationId", query.locationId);
  if (query.registerId) search.set("registerId", query.registerId);
  if (query.cashierId) search.set("cashierId", query.cashierId);
  return search;
}

/** The API's words for a query: the period always named, so the server never guesses it. */
export function salesHistoryApiSearch(query: SalesHistoryQuery): URLSearchParams {
  const search = salesHistorySearch(query);
  if (!search.has("from") && !search.has("period")) search.set("period", query.period.preset ?? "today");
  return search;
}

/**
 * The sales behind a row (G9): All sales over the same business days, at the
 * till, narrowed as the screen is and to the row's cashier, register or
 * branch. That list shows sales rung up, so a row's refunds are not in it.
 */
export function salesListHref(
  days: { from: string; to: string },
  query: Pick<SalesHistoryQuery, "locationId" | "registerId" | "cashierId">,
  row: { cashierId?: string; registerId?: string; locationId?: string },
): string {
  const search = new URLSearchParams({ date: `${days.from}_${days.to}`, channel: "pos" });
  const location = row.locationId || query.locationId;
  const register = row.registerId || query.registerId;
  const cashier = row.cashierId || query.cashierId;
  if (location) search.set("location", location);
  if (register) search.set("register", register);
  if (cashier) search.set("cashier", cashier);
  return `/sales?${search.toString()}`;
}

/**
 * The drawers behind a cut list: Register sessions opened over the same
 * business days, at the branch and register the screen is narrowed to, a
 * page at a time where Sales History shows only the latest.
 */
export function sessionsListHref(days: { from: string; to: string }, query: Pick<SalesHistoryQuery, "locationId" | "registerId">): string {
  const search = new URLSearchParams({ date: `${days.from}_${days.to}` });
  if (query.locationId) search.set("location", query.locationId);
  if (query.registerId) search.set("register", query.registerId);
  return `/sales/register-sessions?${search.toString()}`;
}
