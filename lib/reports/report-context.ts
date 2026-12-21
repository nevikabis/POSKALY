import "server-only";
import { isValidId } from "@/lib/ids";

import { eq, inArray, sql, type AnyColumn, type SQL } from "drizzle-orm";
import { canAccessLocation, type LocationScope } from "@/lib/access/scope";
import { ValidationError } from "@/lib/api/errors";
import { dayStart, addDays, isDay } from "@/lib/dates/business-time";
import { inventoryViewerOf, type InventoryViewer } from "@/lib/inventory/inventory-actor";
import { statementContext } from "@/lib/accounting/statements/statement-context";
import type { FiscalYearStart } from "@/lib/accounting/statements/statement-period";
import type { ReportPeriod } from "@/lib/reports/report-period";

/**
 * What a report runs with: who is reading (their branches, whether they may
 * see cost), and the business's clock and currency. Every report takes the
 * viewer's scope as a required argument, so a query cannot forget it.
 */

/** I1's viewer (branches, permissions, `products.view_cost`): the stock readers take it as is. */
export type ReportViewer = InventoryViewer;

export const reportViewerOf = inventoryViewerOf;

export interface ReportClock {
  timezone: string;
  currency: string;
  fiscalYearStart: FiscalYearStart;
  businessName: string;
  /** The business day now. */
  today: string;
  now: Date;
}

export async function reportClock(now = new Date()): Promise<ReportClock> {
  const ctx = await statementContext(now);
  return { ...ctx, now };
}

/**
 * The branches a report reads, as a condition on `column`. One branch asked
 * for and in scope → that branch; asked for and out of scope → none
 * (`false`), never another branch's figures; nothing asked → the viewer's
 * branches, or every row (undefined: no condition). A row with no branch
 * matches only "every row".
 */
export function branchCondition(scope: LocationScope, locationId: string | null, column: AnyColumn): SQL | undefined {
  if (locationId) {
    if (!isValidId(locationId) || !canAccessLocation(scope, locationId)) return sql`false`;
    return eq(column, locationId.toLowerCase());
  }
  if (scope.locationIds === null) return undefined;
  return scope.locationIds.length > 0 ? inArray(column, scope.locationIds) : sql`false`;
}

/** The instants a period of business days covers: `[start, end)`. */
export function periodInstants(period: Pick<ReportPeriod, "from" | "to">, timezone: string): { start: Date; end: Date } {
  return { start: dayStart(period.from, timezone), end: dayStart(addDays(period.to, 1), timezone) };
}

/**
 * A route's `from` / `to` as instants (L1's point and card reports): a
 * business day (`2026-10-01`) is the business timezone's — `from` its first
 * moment, `to` its last — never UTC's midnight; a full timestamp is taken as
 * it is. Refused when unreadable or when `from` comes after `to`.
 */
export function queryInstants(
  raw: { from: string | null; to: string | null },
  timezone: string,
): { from: Date | null; to: Date | null } {
  const read = (value: string | null, edge: "from" | "to", label: string): Date | null => {
    if (!value) return null;
    if (isDay(value)) return edge === "from" ? dayStart(value, timezone) : new Date(dayStart(addDays(value, 1), timezone).getTime() - 1);
    const date = new Date(value);
    if (Number.isNaN(date.getTime())) throw new ValidationError({ [edge]: [`${label} is not a date`] });
    return date;
  };
  const from = read(raw.from, "from", "From");
  const to = read(raw.to, "to", "To");
  if (from && to && from.getTime() > to.getTime()) throw new ValidationError({ to: ["The period must end after it starts"] });
  return { from, to };
}


