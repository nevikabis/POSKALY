import { quantizeToCurrency } from "@/lib/intl/money";
import type { SystemAccountKey } from "@/lib/accounting/system-accounts";
import type { AccountSums, ColumnKey, StatementAccount } from "@/lib/accounting/statements/statement-shapes";

/**
 * The cash flow statement as a fold over account totals (the 2026-10-19
 * statements review, gap 1), pure: where the period's cash came from and
 * went, by the indirect method, so it ties to the profit and loss above it
 * and to the cash book below it.
 *
 * Every journal balances, so the cash accounts' movement equals every other
 * account's movement the other way round (credit − debit). That is the whole
 * method: the net profit (income and expense together); the non-cash charges
 * in it put back (depreciation; a gain or loss on assets sold, whose cash is
 * investing's); the day-to-day balances (stock, dues, bills to pay, tax,
 * gift cards, …) as cash tied up or freed; fixed assets bought and sold; the
 * owner's money and long-term loans. Their sum is the change in cash to the
 * cent, for the whole business.
 *
 * The opening balances recorded in the period (journals on opening balance
 * equity: opening cash, stock, dues, assets already owned) set the books up
 * rather than move cash, so the reader leaves them out of the activities and
 * shows the cash they put in the books on a line of its own.
 */

/** The money accounts: the cash book's (cash and bank subtypes, and the till's cash on its way to the bank). */
export const CASH_FLOW_CASH_SUBTYPES = ["cash", "bank"] as const;
const IN_TRANSIT: SystemAccountKey = "cash_in_transit";

export function isCashAccount(account: Pick<StatementAccount, "subtype" | "systemKey">): boolean {
  return (CASH_FLOW_CASH_SUBTYPES as readonly string[]).includes(account.subtype) || account.systemKey === IN_TRANSIT;
}

export type CashFlowActivity = "operating" | "investing" | "financing";

/**
 * profit: the net profit · adjustment: a non-cash charge put back ·
 * workingCapital: a day-to-day balance · investing / financing: their lines.
 */
export type CashFlowLineKind = "profit" | "adjustment" | "workingCapital" | "investing" | "financing";

/** The lines that are not one account's: the profit, the adjustments, fixed assets bought and sold. */
export type CashFlowFixedLine = "profit" | "depreciation" | "disposal" | "assetsBought" | "assetsSold";

export interface CashFlowLine {
  /** A fixed line's name, or the account's id. */
  key: CashFlowFixedLine | string;
  kind: CashFlowLineKind;
  account: Pick<StatementAccount, "id" | "code" | "name" | "systemKey" | "isActive"> | null;
  /** Cash in (positive) or out (negative). */
  amount: number;
  byColumn?: Record<ColumnKey, number>;
}

export interface CashFlowSection {
  key: CashFlowActivity;
  lines: CashFlowLine[];
  total: number;
  byColumn?: Record<ColumnKey, number>;
}

export interface CashFlowFigures {
  operating: number;
  investing: number;
  financing: number;
  /** operating + investing + financing. */
  netChange: number;
  /** The money accounts' balance the day before the period. */
  opening: number;
  /** What the opening balances recorded in the period put in the money accounts. */
  openingBalances: number;
  /** The money accounts' balance on the period's last day. */
  closing: number;
  /** closing − (opening + openingBalances + netChange): 0 for the whole business, by construction. */
  difference: number;
}

export interface CashFlowShape {
  operating: CashFlowSection;
  investing: CashFlowSection;
  financing: CashFlowSection;
  figures: CashFlowFigures;
  /** Per column, when split (each month, or a comparison's two sides). */
  columns?: Record<ColumnKey, CashFlowFigures>;
}

/** One period's (or column's) reading. */
export interface CashFlowInput {
  /** Every account's sums in the period, the opening balances recorded in it left out. */
  movement: readonly AccountSums[];
  /** The money accounts' debit − credit from the opening balances recorded in the period. */
  openingBalances: number;
  opening: number;
  closing: number;
}

interface Reading {
  figures: CashFlowFigures;
  values: Map<string, { kind: CashFlowLineKind; account: StatementAccount | null; value: number }>;
}

const FIXED_ORDER: Record<CashFlowFixedLine, number> = { profit: 0, depreciation: 1, disposal: 2, assetsBought: 0, assetsSold: 1 };

function read(accounts: ReadonlyMap<string, StatementAccount>, input: CashFlowInput, currency: string): Reading {
  const q = (value: number) => quantizeToCurrency(value, currency);
  const net = new Map<string, { debit: number; credit: number }>();
  for (const row of input.movement) {
    const entry = net.get(row.accountId) ?? { debit: 0, credit: 0 };
    entry.debit += row.debit;
    entry.credit += row.credit;
    net.set(row.accountId, entry);
  }
  const values: Reading["values"] = new Map();
  const put = (key: string, kind: CashFlowLineKind, account: StatementAccount | null, value: number) => {
    const entry = values.get(key) ?? { kind, account, value: 0 };
    entry.value = q(entry.value + value);
    values.set(key, entry);
  };
  let profit = 0;
  let depreciation = 0;
  let gain = 0;
  let fixedNet = 0;
  let bought = 0;
  for (const [accountId, { debit, credit }] of net) {
    const account = accounts.get(accountId);
    if (!account || isCashAccount(account)) continue;
    const inflow = credit - debit;
    if (account.type === "income" || account.type === "expense") {
      profit += inflow;
      if (account.systemKey === "depreciation_expense") depreciation -= inflow;
      if (account.systemKey === "asset_disposal") gain += inflow;
    } else if (account.subtype === "fixed_asset") {
      fixedNet += inflow;
      if (account.systemKey !== "accumulated_depreciation") bought += debit;
    } else if (account.type === "equity" || account.subtype === "long_term_liability") {
      put(account.id, "financing", account, inflow);
    } else {
      put(account.id, "workingCapital", account, inflow);
    }
  }
  put("profit", "profit", null, profit);
  put("depreciation", "adjustment", null, depreciation);
  put("disposal", "adjustment", null, -gain);
  put("assetsBought", "investing", null, -bought);
  // What fixed assets fetched: their accounts' movement less what depreciation and the gain or loss explain.
  put("assetsSold", "investing", null, fixedNet - depreciation + gain + bought);

  const sumOf = (kinds: CashFlowLineKind[]) => q([...values.values()].filter((entry) => kinds.includes(entry.kind)).reduce((sum, entry) => sum + entry.value, 0));
  const operating = sumOf(["profit", "adjustment", "workingCapital"]);
  const investing = sumOf(["investing"]);
  const financing = sumOf(["financing"]);
  const netChange = q(operating + investing + financing);
  return {
    values,
    figures: {
      operating,
      investing,
      financing,
      netChange,
      opening: q(input.opening),
      openingBalances: q(input.openingBalances),
      closing: q(input.closing),
      difference: q(input.closing - input.opening - input.openingBalances - netChange),
    },
  };
}

/**
 * The statement for `total`, and when split, each column's figures beside
 * it (`columns`: each month, or the current period and the one compared
 * with). A line is listed when it moved in any of them; the net profit
 * always is.
 */
export function foldCashFlow(
  accounts: readonly StatementAccount[],
  total: CashFlowInput,
  currency: string,
  columns: Record<ColumnKey, CashFlowInput> | null = null,
): CashFlowShape {
  const byId = new Map(accounts.map((account) => [account.id, account]));
  const whole = read(byId, total, currency);
  const split = columns ? Object.entries(columns).map(([key, input]) => [key, read(byId, input, currency)] as const) : [];
  const keys = new Set([...whole.values.keys(), ...split.flatMap(([, reading]) => [...reading.values.keys()])]);

  const lines: CashFlowLine[] = [];
  for (const key of keys) {
    const entry = whole.values.get(key) ?? split.map(([, reading]) => reading.values.get(key)).find(Boolean)!;
    const byColumn = columns ? Object.fromEntries(split.map(([column, reading]) => [column, reading.values.get(key)?.value ?? 0])) : undefined;
    const amount = whole.values.get(key)?.value ?? 0;
    const moved = amount !== 0 || Object.values(byColumn ?? {}).some((value) => value !== 0);
    if (!moved && key !== "profit") continue;
    lines.push({
      key,
      kind: entry.kind,
      account: entry.account
        ? { id: entry.account.id, code: entry.account.code, name: entry.account.name, systemKey: entry.account.systemKey, isActive: entry.account.isActive }
        : null,
      amount,
      ...(byColumn ? { byColumn } : {}),
    });
  }
  const KIND_ORDER: Record<CashFlowLineKind, number> = { profit: 0, adjustment: 1, workingCapital: 2, investing: 0, financing: 0 };
  lines.sort(
    (a, b) =>
      KIND_ORDER[a.kind] - KIND_ORDER[b.kind] ||
      (a.account && b.account
        ? a.account.code.localeCompare(b.account.code, "en", { numeric: true })
        : (FIXED_ORDER[a.key as CashFlowFixedLine] ?? 9) - (FIXED_ORDER[b.key as CashFlowFixedLine] ?? 9)),
  );

  const section = (key: CashFlowActivity, kinds: CashFlowLineKind[]): CashFlowSection => {
    const members = lines.filter((line) => kinds.includes(line.kind));
    return {
      key,
      lines: members,
      total: whole.figures[key],
      ...(columns ? { byColumn: Object.fromEntries(split.map(([column, reading]) => [column, reading.figures[key]])) } : {}),
    };
  };
  return {
    operating: section("operating", ["profit", "adjustment", "workingCapital"]),
    investing: section("investing", ["investing"]),
    financing: section("financing", ["financing"]),
    figures: whole.figures,
    ...(columns ? { columns: Object.fromEntries(split.map(([column, reading]) => [column, reading.figures])) } : {}),
  };
}
