import "server-only";

import type { LocationScope } from "@/lib/access/scope";
import { addDays } from "@/lib/dates/business-time";
import { accountTotals, type AccountTotals } from "@/lib/accounting/trial-balance";
import {
  comparisonPeriod,
  isComparisonView,
  MAX_MONTH_COLUMNS,
  monthColumns,
  type StatementView,
} from "@/lib/accounting/statements/statement-period";
import { COMPARE_COLUMN, CURRENT_COLUMN } from "@/lib/accounting/statements/statement-shapes";
import { foldChangesInEquity, type ChangesInEquityShape, type EquityInput } from "@/lib/accounting/statements/equity-shape";
import { STATEMENT_VIEW_OPTIONS, TOTAL_LAYOUT, type StatementLayout } from "@/lib/accounting/statements/statement-columns";
import { branchFilter, statementAccounts, statementContext } from "@/lib/accounting/statements/statement-context";

/**
 * The statement of changes in equity (the 2026-10-26 Finance menu review,
 * item 2): the equity, income and expense accounts read per account (G1's
 * `accountTotals`, scoped like every statement) and folded by
 * equity-shape.ts. Two reads per period: every line before it, and every
 * line in it. A month's start is the period's start and the months before it.
 */

export interface ChangesInEquity extends ChangesInEquityShape {
  currency: string;
  from: string;
  to: string;
  locationId: string | null;
  partial: boolean;
  layout: StatementLayout;
}

export interface ChangesInEquityQuery {
  from: string;
  to: string;
  locationId?: string | null;
  view?: StatementView;
}

export async function changesInEquity(scope: LocationScope, query: ChangesInEquityQuery): Promise<ChangesInEquity> {
  const { currency } = await statementContext();
  const locationId = branchFilter(query.locationId);
  const view = query.view && (STATEMENT_VIEW_OPTIONS.changesInEquity as readonly StatementView[]).includes(query.view) ? query.view : "total";
  const accounts = await statementAccounts({ types: ["equity", "income", "expense"] });
  const accountIds = accounts.map((account) => account.id);

  /** One period's two reads, its lines by month when asked. */
  const readPeriod = async (from: string, to: string, byMonth = false): Promise<{ before: AccountTotals[]; movement: AccountTotals[] }> => {
    if (!accountIds.length) return { before: [], movement: [] };
    const [before, movement] = await Promise.all([
      accountTotals(scope, { asOf: addDays(from, -1), locationId, accountIds }),
      accountTotals(scope, { from, asOf: to, locationId, accountIds, byMonth }),
    ]);
    return { before, movement };
  };

  let layout: StatementLayout = TOTAL_LAYOUT;
  let total: EquityInput;
  let columns: Record<string, EquityInput> | null = null;
  const months = view === "months" ? monthColumns(query.from, query.to) : [];
  if (view === "months" && months.length <= MAX_MONTH_COLUMNS) {
    const period = await readPeriod(query.from, query.to, true);
    total = period;
    columns = {};
    for (const month of months) {
      columns[month.month] = {
        before: [...period.before, ...period.movement.filter((row) => row.month! < month.month)],
        movement: period.movement.filter((row) => row.month === month.month),
      };
    }
    layout = { view, columns: months.map((month) => ({ key: month.month, kind: "month", name: month.month, from: month.from, to: month.to })) };
  } else if (isComparisonView(view)) {
    const compared = comparisonPeriod(query, view);
    const [current, before] = await Promise.all([readPeriod(query.from, query.to), readPeriod(compared.from, compared.to)]);
    total = current;
    columns = { [CURRENT_COLUMN]: current, [COMPARE_COLUMN]: before };
    layout = {
      view,
      columns: [
        { key: CURRENT_COLUMN, kind: "current", name: "", from: query.from, to: query.to },
        { key: COMPARE_COLUMN, kind: "compare", name: "", from: compared.from, to: compared.to },
      ],
    };
  } else {
    total = await readPeriod(query.from, query.to);
    if (view === "months") layout = { ...TOTAL_LAYOUT, monthsCapped: true };
  }

  return {
    ...foldChangesInEquity(accounts, total, currency, columns),
    currency,
    from: query.from,
    to: query.to,
    locationId,
    partial: scope.locationIds !== null || Boolean(locationId),
    layout,
  };
}
