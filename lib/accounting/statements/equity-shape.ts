import { quantizeToCurrency } from "@/lib/intl/money";
import type { AccountSums, ColumnKey, StatementAccount } from "@/lib/accounting/statements/statement-shapes";

/**
 * The statement of changes in equity as a fold over account totals (the
 * 2026-10-26 Finance menu review, item 2), pure: IAS 1's fourth statement,
 * laid out as a small business reads it. What the business was worth to its
 * owner at the start of the period, the period's profit or loss, the money
 * the owner put in and took out, and what it was worth at the end, which is
 * the balance sheet's total equity on the period's last day.
 *
 * Equity on a day is every equity account's balance plus every profit and
 * loss posted up to it: no year-end journal moves the profit into retained
 * earnings, and the balance sheet sums it the same way. So the start reads
 * the lines before the period, the changes read the lines in it, and the end
 * is the two together.
 */

/** The lines that are not one account's: the profit kept from before the period, and the period's. */
export type EquityFixedLine = "retained" | "profit";

export interface EquityLine {
  /** A fixed line's name, or the account's id. */
  key: EquityFixedLine | string;
  account: Pick<StatementAccount, "id" | "code" | "name" | "systemKey" | "isActive"> | null;
  amount: number;
  byColumn?: Record<ColumnKey, number>;
}

export interface EquitySection {
  key: "opening" | "changes";
  lines: EquityLine[];
  total: number;
  byColumn?: Record<ColumnKey, number>;
}

export interface EquityFigures {
  /** Equity the day before the period. */
  opening: number;
  /** Income less expense in the period. */
  profit: number;
  /** What the owner put in less what they took out: the movement of the owner's equity accounts. */
  ownerNet: number;
  /** The profit and every equity account's movement. */
  netChange: number;
  /** Equity on the period's last day: opening + netChange. */
  closing: number;
}

export interface ChangesInEquityShape {
  opening: EquitySection;
  changes: EquitySection;
  figures: EquityFigures;
  /** Per column, when split (each month, or a comparison's two sides). */
  columns?: Record<ColumnKey, EquityFigures>;
}

/** One period's (or column's) reading, of the equity, income and expense accounts. */
export interface EquityInput {
  /** Their sums up to the day before the period. */
  before: readonly AccountSums[];
  /** Their sums in the period. */
  movement: readonly AccountSums[];
}

/**
 * The owner's own accounts: every equity account but the opening balances'
 * (they set the books up) and retained earnings (profit kept, not put in).
 */
export function isOwnerAccount(account: Pick<StatementAccount, "type" | "subtype" | "systemKey">): boolean {
  return account.type === "equity" && account.subtype !== "retained_earnings" && account.systemKey !== "opening_balance_equity";
}

interface Reading {
  figures: EquityFigures;
  opening: Map<string, number>;
  changes: Map<string, number>;
}

function read(accounts: ReadonlyMap<string, StatementAccount>, input: EquityInput, currency: string): Reading {
  const q = (value: number) => quantizeToCurrency(value, currency);
  /** Each equity account's credit − debit, and the profit (income and expense, credit − debit). */
  const fold = (rows: readonly AccountSums[]) => {
    const equity = new Map<string, number>();
    let profit = 0;
    for (const row of rows) {
      const account = accounts.get(row.accountId);
      if (!account) continue;
      if (account.type === "equity") equity.set(account.id, q((equity.get(account.id) ?? 0) + row.credit - row.debit));
      else if (account.type === "income" || account.type === "expense") profit += row.credit - row.debit;
    }
    return { equity, profit: q(profit) };
  };
  const start = fold(input.before);
  const period = fold(input.movement);
  const sum = (values: Iterable<number>) => q([...values].reduce((total, value) => total + value, 0));

  const opening = new Map(start.equity);
  opening.set("retained", start.profit);
  const changes = new Map(period.equity);
  changes.set("profit", period.profit);
  const openingTotal = sum(opening.values());
  const netChange = sum(changes.values());
  return {
    opening,
    changes,
    figures: {
      opening: openingTotal,
      profit: period.profit,
      ownerNet: sum([...period.equity].filter(([id]) => isOwnerAccount(accounts.get(id)!)).map(([, value]) => value)),
      netChange,
      closing: q(openingTotal + netChange),
    },
  };
}

/**
 * The statement for `total`, and when split, each column's figures beside
 * it (`columns`: each month, or the current period and the one compared
 * with). An account is listed when it holds or moves anything in any of
 * them, by code; the profit kept from before and the period's profit always
 * are.
 */
export function foldChangesInEquity(
  accounts: readonly StatementAccount[],
  total: EquityInput,
  currency: string,
  columns: Record<ColumnKey, EquityInput> | null = null,
): ChangesInEquityShape {
  const byId = new Map(accounts.map((account) => [account.id, account]));
  const whole = read(byId, total, currency);
  const split = columns ? Object.entries(columns).map(([key, input]) => [key, read(byId, input, currency)] as const) : [];

  const section = (key: EquitySection["key"], fixed: EquityFixedLine, pick: (reading: Reading) => Map<string, number>): EquitySection => {
    const ids = new Set([...pick(whole).keys(), ...split.flatMap(([, reading]) => [...pick(reading).keys()])]);
    ids.delete(fixed);
    const lineOf = (lineKey: string): EquityLine => {
      const account = byId.get(lineKey);
      return {
        key: lineKey,
        account: account ? { id: account.id, code: account.code, name: account.name, systemKey: account.systemKey, isActive: account.isActive } : null,
        amount: pick(whole).get(lineKey) ?? 0,
        ...(columns ? { byColumn: Object.fromEntries(split.map(([column, reading]) => [column, pick(reading).get(lineKey) ?? 0])) } : {}),
      };
    };
    const accountLines = [...ids]
      .map(lineOf)
      .filter((line) => line.amount !== 0 || Object.values(line.byColumn ?? {}).some((value) => value !== 0))
      .sort((a, b) => a.account!.code.localeCompare(b.account!.code, "en", { numeric: true }));
    const figure = key === "opening" ? "opening" : "netChange";
    return {
      key,
      // As the balance sheet: the accounts, then the profit kept. The period's profit leads its changes.
      lines: key === "opening" ? [...accountLines, lineOf(fixed)] : [lineOf(fixed), ...accountLines],
      total: whole.figures[figure],
      ...(columns ? { byColumn: Object.fromEntries(split.map(([column, reading]) => [column, reading.figures[figure]])) } : {}),
    };
  };
  return {
    opening: section("opening", "retained", (reading) => reading.opening),
    changes: section("changes", "profit", (reading) => reading.changes),
    figures: whole.figures,
    ...(columns ? { columns: Object.fromEntries(split.map(([column, reading]) => [column, reading.figures])) } : {}),
  };
}
