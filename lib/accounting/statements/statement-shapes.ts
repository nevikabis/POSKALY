import { quantizeToCurrency } from "@/lib/intl/money";
import { signedBalance, type AccountType } from "@/lib/accounting/account-types";
import type { SystemAccountKey } from "@/lib/accounting/system-accounts";

/**
 * The statements as folds over account totals (PLAN §4.7), pure.
 *
 * A statement is a grouping of journal lines and nothing else: the readers
 * (profit-and-loss.ts, balance-sheet.ts, …) sum the lines per account (and
 * per branch) with G1's `accountTotals`, and these functions arrange the
 * sums. Nothing here reads a document, so a statement cannot disagree with
 * the trial balance it is a view of.
 *
 * Every amount is signed by its account's type (account-types.ts): positive
 * on the normal side. A contra account (sales returns, discounts) is an
 * income account that reads below zero, and so reduces sales where it sits.
 */

export interface StatementAccount {
  id: string;
  code: string;
  name: string;
  type: AccountType;
  subtype: string;
  systemKey: SystemAccountKey | null;
  parentId: string | null;
  isActive: boolean;
}

export interface AccountSums {
  accountId: string;
  /** Null: lines with no branch (business-wide). */
  locationId: string | null;
  debit: number;
  credit: number;
  /** The column the sums fall in when the statement is split; none: their branch's. */
  column?: ColumnKey;
  /** A column set beside the statement (a comparison): counted in its column, never in the amount. */
  aside?: boolean;
}

/** A column key: a branch id ("" for lines with no branch), a month ("2026-09"), or a comparison's side. */
export type ColumnKey = string;

/** The columns of a comparison: the period asked for, and the one set beside it. */
export const CURRENT_COLUMN = "current";
export const COMPARE_COLUMN = "compare";

export interface StatementLine {
  accountId: string;
  code: string;
  name: string;
  systemKey: SystemAccountKey | null;
  subtype: string;
  parentId: string | null;
  /** 0 for a top account; one more per parent shown above it in the same section. */
  depth: number;
  isActive: boolean;
  /** What was posted to this account itself. */
  amount: number;
  /** The account and every account under it in the section. */
  rollup: number;
  /** By column, when asked: column key → amount posted to the account itself. */
  byColumn?: Record<ColumnKey, number>;
  /** By column, when asked: the account and every account under it. */
  rollupByColumn?: Record<ColumnKey, number>;
}

export interface StatementSection {
  key: string;
  lines: StatementLine[];
  total: number;
  byColumn?: Record<ColumnKey, number>;
}

const sumColumns = (target: Record<string, number>, source: Record<string, number> | undefined, currency: string, sign = 1) => {
  for (const [key, value] of Object.entries(source ?? {})) {
    target[key] = quantizeToCurrency((target[key] ?? 0) + sign * value, currency);
  }
  return target;
};

/**
 * Accounts' signed amounts, total and per column, from their sums. An
 * account the chart no longer holds is skipped (a line can only name an
 * account that existed; a restored dump without its chart is the reliability
 * report's business, not a statement's).
 */
export function signedAmounts(
  accounts: ReadonlyMap<string, StatementAccount>,
  sums: readonly AccountSums[],
  currency: string,
): Map<string, { amount: number; byColumn: Record<ColumnKey, number> }> {
  const out = new Map<string, { amount: number; byColumn: Record<ColumnKey, number> }>();
  for (const row of sums) {
    const account = accounts.get(row.accountId);
    if (!account) continue;
    const value = signedBalance(account.type, row.debit, row.credit);
    const entry = out.get(row.accountId) ?? { amount: 0, byColumn: {} };
    if (!row.aside) entry.amount = quantizeToCurrency(entry.amount + value, currency);
    const column = row.column ?? row.locationId ?? "";
    entry.byColumn[column] = quantizeToCurrency((entry.byColumn[column] ?? 0) + value, currency);
    out.set(row.accountId, entry);
  }
  return out;
}

/**
 * One section: the accounts it holds, in tree order (a parent, then its
 * children, each level by code). An account is listed when it or anything
 * under it moved; a parent that holds nothing itself is still listed so its
 * children read under it.
 */
export function buildSection(
  key: string,
  members: readonly StatementAccount[],
  amounts: ReadonlyMap<string, { amount: number; byColumn: Record<ColumnKey, number> }>,
  currency: string,
  { columns = false }: { columns?: boolean } = {},
): StatementSection {
  const ids = new Set(members.map((account) => account.id));
  const children = new Map<string | null, StatementAccount[]>();
  for (const account of members) {
    const parent = account.parentId && ids.has(account.parentId) ? account.parentId : null;
    children.set(parent, [...(children.get(parent) ?? []), account]);
  }
  const byCode = (a: StatementAccount, b: StatementAccount) => a.code.localeCompare(b.code, "en", { numeric: true });

  const rollups = new Map<string, number>();
  const rollupOf = (account: StatementAccount): number => {
    const cached = rollups.get(account.id);
    if (cached !== undefined) return cached;
    const own = amounts.get(account.id)?.amount ?? 0;
    const total = quantizeToCurrency(
      own + (children.get(account.id) ?? []).reduce((sum, child) => sum + rollupOf(child), 0),
      currency,
    );
    rollups.set(account.id, total);
    return total;
  };
  const columnRollups = new Map<string, Record<ColumnKey, number>>();
  const columnRollupOf = (account: StatementAccount): Record<ColumnKey, number> => {
    const cached = columnRollups.get(account.id);
    if (cached) return cached;
    const total = sumColumns({}, amounts.get(account.id)?.byColumn, currency);
    for (const child of children.get(account.id) ?? []) sumColumns(total, columnRollupOf(child), currency);
    columnRollups.set(account.id, total);
    return total;
  };
  const moved = (account: StatementAccount): boolean =>
    (amounts.get(account.id)?.amount ?? 0) !== 0 ||
    Object.values(amounts.get(account.id)?.byColumn ?? {}).some((value) => value !== 0) ||
    (children.get(account.id) ?? []).some(moved);

  const lines: StatementLine[] = [];
  const walk = (parent: string | null, depth: number) => {
    for (const account of [...(children.get(parent) ?? [])].sort(byCode)) {
      if (!moved(account)) continue;
      const own = amounts.get(account.id);
      lines.push({
        accountId: account.id,
        code: account.code,
        name: account.name,
        systemKey: account.systemKey,
        subtype: account.subtype,
        parentId: account.parentId,
        depth,
        isActive: account.isActive,
        amount: own?.amount ?? 0,
        rollup: rollupOf(account),
        ...(columns ? { byColumn: { ...(own?.byColumn ?? {}) }, rollupByColumn: columnRollupOf(account) } : {}),
      });
      walk(account.id, depth + 1);
    }
  };
  walk(null, 0);

  const total = quantizeToCurrency(lines.reduce((sum, line) => sum + line.amount, 0), currency);
  const section: StatementSection = { key, lines, total };
  if (columns) section.byColumn = lines.reduce((acc, line) => sumColumns(acc, line.byColumn, currency), {} as Record<string, number>);
  return section;
}

// ---------------------------------------------------------------------------
// Profit and loss
// ---------------------------------------------------------------------------

export interface ProfitAndLossFigures {
  netSales: number;
  costOfSales: number;
  grossProfit: number;
  /** Gross profit as a percent of net sales; null when nothing was sold. */
  grossMargin: number | null;
  operatingExpenses: number;
  operatingProfit: number;
  otherIncome: number;
  otherExpenses: number;
  /** Σ income − Σ expense. */
  netProfit: number;
  /** Σ every income account (contra accounts included, below zero). */
  income: number;
  /** Σ every expense account. */
  expenses: number;
}

export interface ProfitAndLossShape {
  revenue: StatementSection;
  costOfSales: StatementSection;
  operatingExpenses: StatementSection;
  otherIncome: StatementSection;
  otherExpenses: StatementSection;
  figures: ProfitAndLossFigures;
  /** Per column, when asked by branch. */
  columns?: Record<ColumnKey, ProfitAndLossFigures>;
}

/** Which P&L section an income or expense account belongs in, by its subtype. */
export function profitAndLossSectionOf(account: Pick<StatementAccount, "type" | "subtype">): keyof Omit<ProfitAndLossShape, "figures" | "columns"> | null {
  if (account.type === "income") {
    return account.subtype === "sales" || account.subtype === "contra_sales" ? "revenue" : "otherIncome";
  }
  if (account.type === "expense") {
    if (account.subtype === "cost_of_sales") return "costOfSales";
    if (account.subtype === "operating_expense") return "operatingExpenses";
    return "otherExpenses";
  }
  return null;
}

function figuresFrom(
  sections: Record<"revenue" | "costOfSales" | "operatingExpenses" | "otherIncome" | "otherExpenses", number>,
  currency: string,
): ProfitAndLossFigures {
  const q = (value: number) => quantizeToCurrency(value, currency);
  const grossProfit = q(sections.revenue - sections.costOfSales);
  const operatingProfit = q(grossProfit - sections.operatingExpenses);
  const income = q(sections.revenue + sections.otherIncome);
  const expenses = q(sections.costOfSales + sections.operatingExpenses + sections.otherExpenses);
  return {
    netSales: q(sections.revenue),
    costOfSales: q(sections.costOfSales),
    grossProfit,
    grossMargin: sections.revenue !== 0 ? Math.round((grossProfit / sections.revenue) * 10000) / 100 : null,
    operatingExpenses: q(sections.operatingExpenses),
    operatingProfit,
    otherIncome: q(sections.otherIncome),
    otherExpenses: q(sections.otherExpenses),
    netProfit: q(income - expenses),
    income,
    expenses,
  };
}

export function foldProfitAndLoss(
  accounts: readonly StatementAccount[],
  sums: readonly AccountSums[],
  currency: string,
  { columns = false }: { columns?: boolean } = {},
): ProfitAndLossShape {
  const byId = new Map(accounts.map((account) => [account.id, account]));
  const amounts = signedAmounts(byId, sums, currency);
  const groups: Record<string, StatementAccount[]> = {
    revenue: [],
    costOfSales: [],
    operatingExpenses: [],
    otherIncome: [],
    otherExpenses: [],
  };
  for (const account of accounts) {
    const section = profitAndLossSectionOf(account);
    if (section) groups[section]!.push(account);
  }
  const section = (key: string) => buildSection(key, groups[key]!, amounts, currency, { columns });
  const revenue = section("revenue");
  const costOfSales = section("costOfSales");
  const operatingExpenses = section("operatingExpenses");
  const otherIncome = section("otherIncome");
  const otherExpenses = section("otherExpenses");
  const shape: ProfitAndLossShape = {
    revenue,
    costOfSales,
    operatingExpenses,
    otherIncome,
    otherExpenses,
    figures: figuresFrom(
      {
        revenue: revenue.total,
        costOfSales: costOfSales.total,
        operatingExpenses: operatingExpenses.total,
        otherIncome: otherIncome.total,
        otherExpenses: otherExpenses.total,
      },
      currency,
    ),
  };
  if (columns) {
    const keys = new Set<string>();
    for (const part of [revenue, costOfSales, operatingExpenses, otherIncome, otherExpenses]) {
      for (const key of Object.keys(part.byColumn ?? {})) keys.add(key);
    }
    shape.columns = {};
    for (const key of keys) {
      shape.columns[key] = figuresFrom(
        {
          revenue: revenue.byColumn?.[key] ?? 0,
          costOfSales: costOfSales.byColumn?.[key] ?? 0,
          operatingExpenses: operatingExpenses.byColumn?.[key] ?? 0,
          otherIncome: otherIncome.byColumn?.[key] ?? 0,
          otherExpenses: otherExpenses.byColumn?.[key] ?? 0,
        },
        currency,
      );
    }
  }
  return shape;
}

// ---------------------------------------------------------------------------
// Balance sheet
// ---------------------------------------------------------------------------

export interface BalanceSheetGroup {
  /** The accounts' subtype ("cash", "receivable", …). */
  subtype: string;
  section: StatementSection;
}

export interface BalanceSheetFigures {
  /** Income less expense of every fiscal year before the one the day is in. */
  retainedEarnings: number;
  /** Income less expense from the fiscal year's first day to the day. */
  currentEarnings: number;
  totals: {
    assets: number;
    liabilities: number;
    equity: number;
    liabilitiesAndEquity: number;
  };
  /** assets − (liabilities + equity): 0 for the whole business, by construction. */
  difference: number;
}

export interface BalanceSheetShape extends BalanceSheetFigures {
  assets: BalanceSheetGroup[];
  liabilities: BalanceSheetGroup[];
  /** The equity accounts themselves (owner's equity, opening balance equity, retained earnings). */
  equity: StatementSection;
  /** Per column, when split (a comparison: the day asked for, and the day beside it). */
  columns?: Record<ColumnKey, BalanceSheetFigures>;
}

/**
 * The position as of a day. `sums` is everything posted up to the day;
 * `beforeYear` everything posted before the fiscal year it falls in (both
 * all accounts). Retained earnings are the cumulative profit and loss: the
 * years before as one line, this year's as another, beside whatever the
 * equity accounts hold (G2's opening balances land in opening balance
 * equity). Every journal balances, so assets equal liabilities plus equity
 * to the cent; a branch's view need not (a journal across branches).
 *
 * Split (`columns`), each row of `sums` and `beforeYear` carries its column
 * (a comparison: each day with its own fiscal year), and every column is a
 * balance sheet of its own; the amounts are the rows not set aside.
 */
export function foldBalanceSheet(
  accounts: readonly StatementAccount[],
  sums: readonly AccountSums[],
  beforeYear: readonly AccountSums[],
  currency: string,
  { columns = false }: { columns?: boolean } = {},
): BalanceSheetShape {
  const q = (value: number) => quantizeToCurrency(value, currency);
  const byId = new Map(accounts.map((account) => [account.id, account]));
  const amounts = signedAmounts(byId, sums, currency);
  const earnings = (rows: readonly AccountSums[]) => {
    let total = 0;
    for (const row of rows) {
      const account = byId.get(row.accountId);
      if (account?.type === "income") total += row.credit - row.debit;
      else if (account?.type === "expense") total -= row.debit - row.credit;
    }
    return q(total);
  };

  const groupsOf = (type: AccountType): BalanceSheetGroup[] => {
    const members = accounts.filter((account) => account.type === type);
    const subtypes = [...new Set(members.map((account) => account.subtype))];
    return subtypes
      .map((subtype) => ({ subtype, section: buildSection(subtype, members.filter((account) => account.subtype === subtype), amounts, currency, { columns }) }))
      .filter((group) => group.section.lines.length > 0)
      .sort((a, b) => (a.section.lines[0]!.code).localeCompare(b.section.lines[0]!.code, "en", { numeric: true }));
  };
  const assets = groupsOf("asset");
  const liabilities = groupsOf("liability");
  const equity = buildSection("equity", accounts.filter((account) => account.type === "equity"), amounts, currency, { columns });

  const figures = (pick: (section: StatementSection) => number, rows: readonly AccountSums[], before: readonly AccountSums[]): BalanceSheetFigures => {
    const retainedEarnings = earnings(before);
    const currentEarnings = q(earnings(rows) - retainedEarnings);
    const totalAssets = q(assets.reduce((sum, group) => sum + pick(group.section), 0));
    const totalLiabilities = q(liabilities.reduce((sum, group) => sum + pick(group.section), 0));
    const totalEquity = q(pick(equity) + retainedEarnings + currentEarnings);
    const liabilitiesAndEquity = q(totalLiabilities + totalEquity);
    return {
      retainedEarnings,
      currentEarnings,
      totals: { assets: totalAssets, liabilities: totalLiabilities, equity: totalEquity, liabilitiesAndEquity },
      difference: q(totalAssets - liabilitiesAndEquity),
    };
  };
  const counted = (rows: readonly AccountSums[]) => rows.filter((row) => !row.aside);
  const shape: BalanceSheetShape = {
    assets,
    liabilities,
    equity,
    ...figures((section) => section.total, counted(sums), counted(beforeYear)),
  };
  if (columns) {
    const columnOf = (row: AccountSums) => row.column ?? row.locationId ?? "";
    const keys = new Set([...sums, ...beforeYear].map(columnOf));
    shape.columns = {};
    for (const key of keys) {
      shape.columns[key] = figures(
        (section) => section.byColumn?.[key] ?? 0,
        sums.filter((row) => columnOf(row) === key),
        beforeYear.filter((row) => columnOf(row) === key),
      );
    }
  }
  return shape;
}

// ---------------------------------------------------------------------------
// Expense by category
// ---------------------------------------------------------------------------

export interface ExpenseGroup {
  subtype: string;
  section: StatementSection;
}

export interface ExpenseShape {
  groups: ExpenseGroup[];
  total: number;
  /** Per column, when split. */
  byColumn?: Record<ColumnKey, number>;
}

/** The expense accounts a category report lists: running costs, and cost of sales only when asked. */
export const EXPENSE_REPORT_SUBTYPES = ["operating_expense", "other_expense"] as const;

/**
 * What was spent in a period, by expense account ("category": G2's expense
 * categories are custom expense accounts under operating expenses), grouped
 * by subtype. Every line on the accounts counts, whatever posted it (an
 * expense, a bill's charge line, points earned, a till's shortage), so the
 * report ties to the profit and loss.
 */
export function foldExpenses(
  accounts: readonly StatementAccount[],
  sums: readonly AccountSums[],
  currency: string,
  { includeCostOfSales = false, columns = false }: { includeCostOfSales?: boolean; columns?: boolean } = {},
): ExpenseShape {
  const byId = new Map(accounts.map((account) => [account.id, account]));
  const amounts = signedAmounts(byId, sums, currency);
  const subtypes: string[] = [...(includeCostOfSales ? ["cost_of_sales"] : []), ...EXPENSE_REPORT_SUBTYPES];
  const expenseAccounts = accounts.filter((account) => account.type === "expense");
  const groups = subtypes
    .map((subtype) => ({
      subtype,
      section: buildSection(
        subtype,
        // Unknown subtypes read with the other expenses, as the profit and loss files them.
        expenseAccounts.filter((account) =>
          subtype === "other_expense"
            ? !["cost_of_sales", "operating_expense"].includes(account.subtype)
            : account.subtype === subtype,
        ),
        amounts,
        currency,
        { columns },
      ),
    }))
    .filter((group) => group.section.lines.length > 0);
  return {
    groups,
    total: quantizeToCurrency(groups.reduce((sum, group) => sum + group.section.total, 0), currency),
    ...(columns ? { byColumn: groups.reduce((acc, group) => sumColumns(acc, group.section.byColumn, currency), {} as Record<ColumnKey, number>) } : {}),
  };
}
