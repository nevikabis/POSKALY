/**
 * Account types, subtypes and the sign convention (PLAN §4.7).
 *
 * The TYPE is what makes a report possible without a report-specific query:
 * income less expense is the profit, assets less liabilities the position.
 * It also fixes the sign, which is the part people get wrong: a debit raises
 * an asset or an expense and lowers everything else. A balance is therefore
 * read `debit − credit` for assets and expenses and `credit − debit` for
 * liabilities, equity and income, and a contra account (sales returns,
 * discounts) simply shows below zero on its own side.
 *
 * Runtime-free: the chart of accounts screen groups and signs with these.
 */

export const ACCOUNT_TYPES = ["asset", "liability", "equity", "income", "expense"] as const;
export type AccountType = (typeof ACCOUNT_TYPES)[number];

/**
 * What an account is for, within its type. A custom account picks one; the
 * cash and bank subtypes are what Settings → Accounting offers as a branch's
 * cash or a tender's bank account.
 */
export const ACCOUNT_SUBTYPES = {
  asset: ["cash", "bank", "receivable", "inventory", "tax", "advance", "current_asset", "fixed_asset"],
  liability: ["payable", "tax", "customer_balance", "current_liability", "long_term_liability"],
  equity: ["equity", "retained_earnings"],
  income: ["sales", "contra_sales", "other_income"],
  expense: ["cost_of_sales", "operating_expense", "other_expense"],
} as const satisfies Record<AccountType, readonly string[]>;

export type AccountSubtype = (typeof ACCOUNT_SUBTYPES)[AccountType][number];

export function isAccountType(value: unknown): value is AccountType {
  return typeof value === "string" && (ACCOUNT_TYPES as readonly string[]).includes(value);
}

export function isSubtypeOf(type: AccountType, subtype: unknown): subtype is AccountSubtype {
  return typeof subtype === "string" && (ACCOUNT_SUBTYPES[type] as readonly string[]).includes(subtype);
}

/** The side that raises the account's balance. */
export function normalSide(type: AccountType): "debit" | "credit" {
  return type === "asset" || type === "expense" ? "debit" : "credit";
}

/** An account's balance from its debit and credit totals, signed by its type. */
export function signedBalance(type: AccountType, debit: number, credit: number): number {
  return normalSide(type) === "debit" ? debit - credit : credit - debit;
}
