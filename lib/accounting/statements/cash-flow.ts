import "server-only";

import type { LocationScope } from "@/lib/access/scope";
import { quantizeToCurrency } from "@/lib/intl/money";
import { addDays } from "@/lib/dates/business-time";
import { accountTotals, type AccountTotals } from "@/lib/accounting/trial-balance";
import {
  comparisonPeriod,
  isComparisonView,
  MAX_MONTH_COLUMNS,
  monthColumns,
  type StatementView,
} from "@/lib/accounting/statements/statement-period";
import { COMPARE_COLUMN, CURRENT_COLUMN, type AccountSums } from "@/lib/accounting/statements/statement-shapes";
import { foldCashFlow, isCashAccount, type CashFlowInput, type CashFlowShape } from "@/lib/accounting/statements/cash-flow-shape";
import { STATEMENT_VIEW_OPTIONS, TOTAL_LAYOUT, type StatementLayout } from "@/lib/accounting/statements/statement-columns";
import { branchFilter, statementAccounts, statementContext } from "@/lib/accounting/statements/statement-context";

/**
 * The cash flow statement (the 2026-10-19 statements review, gap 1): the
 * period's journal lines read per account (G1's `accountTotals`, scoped like
 * every statement) and folded by cash-flow-shape.ts. Three reads per period:
 * every line in it, the lines of the opening balances recorded in it (the
 * journals on opening balance equity), and the money accounts the day before.
 */

export interface CashFlow extends CashFlowShape {
  currency: string;
  from: string;
  to: string;
  locationId: string | null;
  partial: boolean;
  layout: StatementLayout;
}

export interface CashFlowQuery {
  from: string;
  to: string;
  locationId?: string | null;
  view?: StatementView;
}

const keyOf = (row: Pick<AccountTotals, "accountId" | "month">) => `${row.accountId}|${row.month ?? ""}`;

/** Every line less the opening balances' lines, per account (and month). */
function lessOpeningBalances(all: readonly AccountTotals[], setup: readonly AccountTotals[], currency: string): AccountTotals[] {
  const out = new Map(all.map((row) => [keyOf(row), { ...row }]));
  for (const row of setup) {
    const entry = out.get(keyOf(row)) ?? { accountId: row.accountId, locationId: null, ...(row.month ? { month: row.month } : {}), debit: 0, credit: 0 };
    entry.debit = quantizeToCurrency(entry.debit - row.debit, currency);
    entry.credit = quantizeToCurrency(entry.credit - row.credit, currency);
    out.set(keyOf(row), entry);
  }
  return [...out.values()];
}

export async function cashFlow(scope: LocationScope, query: CashFlowQuery): Promise<CashFlow> {
  const { currency } = await statementContext();
  const q = (value: number) => quantizeToCurrency(value, currency);
  const locationId = branchFilter(query.locationId);
  const view = query.view && (STATEMENT_VIEW_OPTIONS.cashFlow as readonly StatementView[]).includes(query.view) ? query.view : "total";
  const accounts = await statementAccounts();
  const cash = new Set(accounts.filter(isCashAccount).map((account) => account.id));
  const openingEquity = accounts.filter((account) => account.systemKey === "opening_balance_equity").map((account) => account.id);
  const cashOf = (rows: readonly AccountTotals[]) => q(rows.filter((row) => cash.has(row.accountId)).reduce((sum, row) => sum + row.debit - row.credit, 0));

  /** One period's three reads, by month when asked. */
  const readPeriod = async (from: string, to: string, byMonth = false) => {
    const [all, setup, before] = await Promise.all([
      accountTotals(scope, { from, asOf: to, locationId, byMonth }),
      openingEquity.length ? accountTotals(scope, { from, asOf: to, locationId, byMonth, journalsTouching: openingEquity }) : Promise.resolve([]),
      cash.size ? accountTotals(scope, { asOf: addDays(from, -1), locationId, accountIds: [...cash] }) : Promise.resolve([]),
    ]);
    return { all, setup, opening: cashOf(before) };
  };
  const inputOf = (all: readonly AccountTotals[], setup: readonly AccountTotals[], opening: number): CashFlowInput => ({
    movement: lessOpeningBalances(all, setup, currency) as AccountSums[],
    openingBalances: cashOf(setup),
    opening,
    closing: q(opening + cashOf(all)),
  });

  let layout: StatementLayout = TOTAL_LAYOUT;
  let total: CashFlowInput;
  let columns: Record<string, CashFlowInput> | null = null;
  const months = view === "months" ? monthColumns(query.from, query.to) : [];
  if (view === "months" && months.length <= MAX_MONTH_COLUMNS) {
    const period = await readPeriod(query.from, query.to, true);
    total = inputOf(period.all, period.setup, period.opening);
    columns = {};
    let running = period.opening;
    for (const month of months) {
      const input = inputOf(
        period.all.filter((row) => row.month === month.month),
        period.setup.filter((row) => row.month === month.month),
        running,
      );
      columns[month.month] = input;
      running = input.closing;
    }
    layout = { view, columns: months.map((month) => ({ key: month.month, kind: "month", name: month.month, from: month.from, to: month.to })) };
  } else if (isComparisonView(view)) {
    const compared = comparisonPeriod(query, view);
    const [current, before] = await Promise.all([readPeriod(query.from, query.to), readPeriod(compared.from, compared.to)]);
    total = inputOf(current.all, current.setup, current.opening);
    columns = { [CURRENT_COLUMN]: total, [COMPARE_COLUMN]: inputOf(before.all, before.setup, before.opening) };
    layout = {
      view,
      columns: [
        { key: CURRENT_COLUMN, kind: "current", name: "", from: query.from, to: query.to },
        { key: COMPARE_COLUMN, kind: "compare", name: "", from: compared.from, to: compared.to },
      ],
    };
  } else {
    const period = await readPeriod(query.from, query.to);
    total = inputOf(period.all, period.setup, period.opening);
    if (view === "months") layout = { ...TOTAL_LAYOUT, monthsCapped: true };
  }

  return {
    ...foldCashFlow(accounts, total, currency, columns),
    currency,
    from: query.from,
    to: query.to,
    locationId,
    partial: scope.locationIds !== null || Boolean(locationId),
    layout,
  };
}
