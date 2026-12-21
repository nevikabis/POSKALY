import "server-only";

import type { LocationScope } from "@/lib/access/scope";
import { addDays } from "@/lib/dates/business-time";
import { accountTotals } from "@/lib/accounting/trial-balance";
import { visibleBranches } from "@/lib/accounting/accounting-options";
import {
  comparisonDay,
  comparisonPeriod,
  fiscalYearStartOf,
  isComparisonView,
  MAX_MONTH_COLUMNS,
  monthColumns,
  type FiscalYearStart,
  type StatementView,
} from "@/lib/accounting/statements/statement-period";
import {
  COMPARE_COLUMN,
  CURRENT_COLUMN,
  foldBalanceSheet,
  foldExpenses,
  foldProfitAndLoss,
  type AccountSums,
  type BalanceSheetShape,
  type ExpenseShape,
  type ProfitAndLossShape,
} from "@/lib/accounting/statements/statement-shapes";
import { STATEMENT_VIEW_OPTIONS, TOTAL_LAYOUT, type StatementLayout } from "@/lib/accounting/statements/statement-columns";
import { branchFilter, statementAccounts, statementContext } from "@/lib/accounting/statements/statement-context";

/**
 * The statements (PLAN §4.7): profit and loss, balance sheet, expense by
 * category. Each sums journal lines per account with G1's `accountTotals`
 * (the scope required: a viewer limited to some branches sums only their
 * branches' lines) and folds the sums (statement-shapes.ts). No document is
 * read: documents are the reconcile's input, never a report's.
 *
 * Periods are business days (`Journal.day`), so a month closed with a
 * snapshot reads exactly what it read at the close: a journal dated in it
 * afterwards was moved into the open period (G1's redirect).
 *
 * A view (statement-columns.ts) splits the figures into columns: a branch
 * each, a month each, or the period beside the one before it or the same
 * days a year earlier. The amounts stay the period's own; a comparison's
 * figures sit beside them, never added in.
 */

export interface StatementBranch {
  /** A branch id, or "" for lines with no branch. */
  key: string;
  name: string;
}

interface StatementBase {
  currency: string;
  /** The branch filter, when one was asked for. */
  locationId: string | null;
  /** Only some of the business's lines are counted (a branch filter, or a viewer limited to some branches). */
  partial: boolean;
  /** The columns the view asked for. */
  layout: StatementLayout;
}

export interface ProfitAndLoss extends ProfitAndLossShape, StatementBase {
  from: string;
  to: string;
  /** The view is a column per branch. */
  byLocation: boolean;
  /** The columns of a by-branch view, in order (branches by name, then lines with no branch). */
  branches: StatementBranch[];
}

export interface PeriodQuery {
  from: string;
  to: string;
  locationId?: string | null;
  view?: StatementView;
}

export interface ProfitAndLossQuery extends PeriodQuery {
  /** The earlier switch for `view: "branches"`. */
  byLocation?: boolean;
}

async function branchColumns(scope: LocationScope, present: Iterable<string>): Promise<StatementBranch[]> {
  const keys = new Set(present);
  const named = await visibleBranches(scope);
  const out: StatementBranch[] = named.filter((branch) => keys.has(branch._id)).map((branch) => ({ key: branch._id, name: branch.name }));
  for (const key of keys) {
    if (key && !out.some((branch) => branch.key === key)) out.push({ key, name: key });
  }
  if (keys.has("")) out.push({ key: "", name: "" });
  return out;
}

/** A view the statement offers, else its total. */
function offered(view: StatementView | undefined, options: readonly StatementView[]): StatementView {
  return view && options.includes(view) ? view : "total";
}

/**
 * A period's sums under a view: one read for the total or a split (by
 * branch, by month), two for a comparison (the period's rows, and the
 * compared period's set aside). Each row carries its column.
 */
async function periodSums(
  scope: LocationScope,
  query: { from: string; to: string; locationId: string | null; accountIds: string[]; view: StatementView },
): Promise<{ sums: AccountSums[]; layout: StatementLayout; branches: StatementBranch[] }> {
  const read = (from: string, to: string, split: { byLocation?: boolean; byMonth?: boolean } = {}) =>
    query.accountIds.length
      ? accountTotals(scope, { from, asOf: to, locationId: query.locationId, accountIds: query.accountIds, ...split })
      : Promise.resolve([]);
  const view = query.view;
  if (view === "branches") {
    const sums = await read(query.from, query.to, { byLocation: true });
    const branches = await branchColumns(scope, sums.map((row) => row.locationId ?? ""));
    return {
      sums,
      branches,
      layout: { view, columns: branches.map((branch) => ({ key: branch.key, kind: "branch", name: branch.name })) },
    };
  }
  if (view === "months") {
    const months = monthColumns(query.from, query.to);
    if (months.length > MAX_MONTH_COLUMNS) {
      return { sums: await read(query.from, query.to), branches: [], layout: { ...TOTAL_LAYOUT, monthsCapped: true } };
    }
    const sums = (await read(query.from, query.to, { byMonth: true })).map((row) => ({ ...row, column: row.month ?? "" }));
    return {
      sums,
      branches: [],
      layout: { view, columns: months.map((month) => ({ key: month.month, kind: "month", name: month.month, from: month.from, to: month.to })) },
    };
  }
  if (isComparisonView(view)) {
    const compared = comparisonPeriod(query, view);
    const [current, before] = await Promise.all([read(query.from, query.to), read(compared.from, compared.to)]);
    return {
      sums: [
        ...current.map((row) => ({ ...row, column: CURRENT_COLUMN })),
        ...before.map((row) => ({ ...row, column: COMPARE_COLUMN, aside: true })),
      ],
      branches: [],
      layout: {
        view,
        columns: [
          { key: CURRENT_COLUMN, kind: "current", name: "", from: query.from, to: query.to },
          { key: COMPARE_COLUMN, kind: "compare", name: "", from: compared.from, to: compared.to },
        ],
      },
    };
  }
  return { sums: await read(query.from, query.to), branches: [], layout: TOTAL_LAYOUT };
}

export async function profitAndLoss(scope: LocationScope, query: ProfitAndLossQuery): Promise<ProfitAndLoss> {
  const { currency } = await statementContext();
  const locationId = branchFilter(query.locationId);
  const asked = query.view ?? (query.byLocation ? "branches" : "total");
  // One branch has no branch columns.
  const view = offered(asked === "branches" && locationId ? "total" : asked, STATEMENT_VIEW_OPTIONS.profitAndLoss);
  const accounts = await statementAccounts({ types: ["income", "expense"] });
  const { sums, layout, branches } = await periodSums(scope, {
    from: query.from,
    to: query.to,
    locationId,
    accountIds: accounts.map((account) => account.id),
    view,
  });
  const shape = foldProfitAndLoss(accounts, sums, currency, { columns: layout.view !== "total" });
  return {
    ...shape,
    currency,
    from: query.from,
    to: query.to,
    locationId,
    byLocation: layout.view === "branches",
    partial: scope.locationIds !== null || Boolean(locationId),
    branches,
    layout,
  };
}

export interface BalanceSheet extends BalanceSheetShape, StatementBase {
  asOf: string;
  /** The first day of the fiscal year `asOf` is in: current earnings count from it. */
  yearStart: string;
  /** Assets equal liabilities plus equity (only asserted for the whole business). */
  balanced: boolean;
}

/** Everything posted up to `asOf`, and the income and expense before its fiscal year. */
async function positionSums(scope: LocationScope, asOf: string, locationId: string | null, resultIds: string[], start: FiscalYearStart) {
  const yearStart = fiscalYearStartOf(asOf, start);
  const [sums, beforeYear] = await Promise.all([
    accountTotals(scope, { asOf, locationId }),
    resultIds.length ? accountTotals(scope, { asOf: addDays(yearStart, -1), locationId, accountIds: resultIds }) : Promise.resolve([]),
  ]);
  return { sums, beforeYear, yearStart };
}

export async function balanceSheet(
  scope: LocationScope,
  query: { asOf: string; locationId?: string | null; view?: StatementView },
): Promise<BalanceSheet> {
  const { currency, fiscalYearStart } = await statementContext();
  const locationId = branchFilter(query.locationId);
  const view = offered(query.view, STATEMENT_VIEW_OPTIONS.balanceSheet);
  const accounts = await statementAccounts();
  const resultIds = accounts.filter((account) => account.type === "income" || account.type === "expense").map((account) => account.id);
  const current = await positionSums(scope, query.asOf, locationId, resultIds, fiscalYearStart);
  let shape: BalanceSheetShape;
  let layout: StatementLayout = TOTAL_LAYOUT;
  if (isComparisonView(view)) {
    const day = comparisonDay(query.asOf, view);
    const before = await positionSums(scope, day, locationId, resultIds, fiscalYearStart);
    const tag = (rows: AccountSums[], column: string, aside = false) => rows.map((row) => ({ ...row, column, ...(aside ? { aside } : {}) }));
    shape = foldBalanceSheet(
      accounts,
      [...tag(current.sums, CURRENT_COLUMN), ...tag(before.sums, COMPARE_COLUMN, true)],
      [...tag(current.beforeYear, CURRENT_COLUMN), ...tag(before.beforeYear, COMPARE_COLUMN, true)],
      currency,
      { columns: true },
    );
    layout = {
      view,
      columns: [
        { key: CURRENT_COLUMN, kind: "current", name: "", to: query.asOf },
        { key: COMPARE_COLUMN, kind: "compare", name: "", to: day },
      ],
    };
  } else {
    shape = foldBalanceSheet(accounts, current.sums, current.beforeYear, currency);
  }
  const partial = scope.locationIds !== null || Boolean(locationId);
  return {
    ...shape,
    currency,
    asOf: query.asOf,
    yearStart: current.yearStart,
    locationId,
    partial,
    balanced: shape.difference === 0,
    layout,
  };
}

export interface ExpenseReport extends ExpenseShape, StatementBase {
  from: string;
  to: string;
  includeCostOfSales: boolean;
}

export async function expensesByCategory(
  scope: LocationScope,
  query: PeriodQuery & { includeCostOfSales?: boolean },
): Promise<ExpenseReport> {
  const { currency } = await statementContext();
  const locationId = branchFilter(query.locationId);
  const view = offered(query.view === "branches" && locationId ? "total" : query.view, STATEMENT_VIEW_OPTIONS.expenses);
  const accounts = await statementAccounts({ types: ["expense"] });
  const { sums, layout } = await periodSums(scope, {
    from: query.from,
    to: query.to,
    locationId,
    accountIds: accounts.map((account) => account.id),
    view,
  });
  const includeCostOfSales = query.includeCostOfSales === true;
  return {
    ...foldExpenses(accounts, sums, currency, { includeCostOfSales, columns: layout.view !== "total" }),
    currency,
    from: query.from,
    to: query.to,
    locationId,
    includeCostOfSales,
    partial: scope.locationIds !== null || Boolean(locationId),
    layout,
  };
}
