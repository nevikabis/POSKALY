import "server-only";

import type { StatementContext } from "@/lib/accounting/statements/statement-context";
import {
  resolveStatementPeriod,
  resolveStatementView,
  type StatementPeriod,
  type StatementView,
} from "@/lib/accounting/statements/statement-period";

/**
 * A statement page's URL read the way its route reads it: an unknown
 * period or a bad pair of days falls back to the preset rather than an
 * error page.
 */

export type SearchParams = Record<string, string | string[] | undefined>;

export const one = (value: string | string[] | undefined) => (Array.isArray(value) ? value[0] : value) ?? "";

export function pagePeriod(search: SearchParams, ctx: StatementContext): StatementPeriod {
  return resolveStatementPeriod({ period: one(search.period), from: one(search.from), to: one(search.to) }, ctx.today, ctx.fiscalYearStart);
}

export function pageLocation(search: SearchParams): string {
  const value = one(search.location);
  return /^[0-9a-f]{24}$/i.test(value) ? value : "";
}

export const pageFlag = (search: SearchParams, key: string) => one(search[key]) === "1" || one(search[key]) === "true";

/** The columns a page's URL asks for, among those the statement offers (`byLocation=1` reads as "branches"). */
export function pageView(search: SearchParams, offered: readonly StatementView[]): StatementView {
  return resolveStatementView({ view: one(search.view), byLocation: one(search.byLocation) }, offered);
}
