"use client";

import { useCallback, type ReactNode } from "react";
import { useTranslations } from "next-intl";
import { useFallbackTranslator } from "@/hooks/use-fallback-translator";
import { ACCOUNT_SUBTYPES, type AccountSubtype, type AccountType } from "@/lib/accounting/account-types";
import type { JournalSourceKind } from "@/lib/accounting/journal-sources";
import { SYSTEM_ACCOUNTS, type SystemAccountKey } from "@/lib/accounting/system-accounts";
import { defaultExpenseCategoryOf } from "@/lib/expenses/expense-category-defaults";
import { useCurrency } from "@/providers/currency-provider";

/**
 * The accounting screens' shared words and cells: an account's name (a
 * system account shows its translated name until the business renames it),
 * types, subtypes, journal sources, and money signed the way an accountant
 * reads it.
 */

const TYPE_FALLBACK: Record<AccountType, string> = {
  asset: "Assets",
  liability: "Liabilities",
  equity: "Equity",
  income: "Income",
  expense: "Expenses",
};

const SUBTYPE_FALLBACK: Record<AccountSubtype, string> = {
  cash: "Cash",
  bank: "Bank",
  receivable: "Receivable",
  inventory: "Inventory",
  tax: "Tax",
  advance: "Advance",
  current_asset: "Current asset",
  fixed_asset: "Fixed asset",
  payable: "Payable",
  customer_balance: "Customer balance",
  current_liability: "Current liability",
  long_term_liability: "Long-term liability",
  equity: "Equity",
  retained_earnings: "Retained earnings",
  sales: "Sales",
  contra_sales: "Sales deduction",
  other_income: "Other income",
  cost_of_sales: "Cost of sales",
  operating_expense: "Operating expense",
  other_expense: "Other expense",
};

const SOURCE_FALLBACK: Record<JournalSourceKind, string> = {
  sale: "Sale",
  sale_return: "Sale return",
  register_session: "Register",
  loyalty: "Loyalty points",
  gift_card: "Gift card",
  store_credit: "Store credit",
  goods_receipt: "Goods received",
  supplier_bill: "Supplier bill",
  supplier_payment: "Supplier payment",
  purchase_return: "Purchase return",
  stock_adjustment: "Stock adjustment",
  stock_count: "Stock count",
  opening_stock: "Opening stock",
  transfer: "Transfer",
  customer_receipt: "Customer receipt",
  expense: "Expense",
  fund_transfer: "Fund transfer",
  opening_balance: "Opening balance",
  opening_due: "Opening due",
  fixed_asset: "Fixed asset",
  customer_write_off: "Customer write-off",
  owner_money: "Owner's money",
  loan: "Loan",
  tax_settlement: "Tax settlement",
  // HRM.
  pay_run: "Pay run",
  pay_run_payment: "Pay run payment",
  payroll_liability_payment: "Payroll deductions paid",
  employee_advance: "Employee advance",
  installment_payment: "Installment payment",
  installment_charge: "Installment charge",
  manual: "Manual journal",
  core_deposit: "Core deposit",
  digital_replacement: "Digital code replaced",
  digital_claim_recovery: "Digital claim recovery",
  wholesale_note: "Credit or debit note",
  supplier_scheme: "Supplier scheme",
  gym_money: "Gym deposit",
  asset_maintenance: "Asset maintenance",
  laundry_rider_cash: "Rider cash",
  hotel_money: "Hotel guest money",
  hotel_agent_commission: "Agent commission",
  hotel_channel_payout: "OTA payout",
};

export interface NamedAccount {
  name: string;
  systemKey?: SystemAccountKey | null;
  isSystem?: boolean;
}

export function useAccountingLabels() {
  const t = useTranslations();
  const tSafe = useFallbackTranslator(t);
  const accountName = useCallback(
    (account: NamedAccount) => {
      const key = account.systemKey;
      // A system account the business has not renamed reads in the viewer's language.
      if (key && SYSTEM_ACCOUNTS[key] && account.name === SYSTEM_ACCOUNTS[key].name) {
        return tSafe(`accounting.systemAccounts.${key}`, SYSTEM_ACCOUNTS[key].name);
      }
      // G2: an expense category seeded at install, not renamed since.
      const category = key ? null : defaultExpenseCategoryOf(account);
      if (category) return tSafe(`expenses.categories.${category.key}`, category.name);
      return account.name;
    },
    [tSafe],
  );
  const typeLabel = useCallback((type: AccountType) => tSafe(`accounting.types.${type}`, TYPE_FALLBACK[type]), [tSafe]);
  const subtypeLabel = useCallback(
    (subtype: string) => tSafe(`accounting.subtypes.${subtype}`, SUBTYPE_FALLBACK[subtype as AccountSubtype] ?? subtype),
    [tSafe],
  );
  const sourceLabel = useCallback(
    (kind: JournalSourceKind) => tSafe(`accounting.sources.${kind}`, SOURCE_FALLBACK[kind] ?? kind),
    [tSafe],
  );
  return { t, tSafe, accountName, typeLabel, subtypeLabel, sourceLabel };
}

export function subtypesOf(type: AccountType): readonly AccountSubtype[] {
  return ACCOUNT_SUBTYPES[type];
}

/** An amount, blank when 0 (a ledger column reads cleaner without zeros). */
export function useMoney() {
  const { formatPrice } = useCurrency();
  return useCallback(
    (value: number | null | undefined, { blankZero = false }: { blankZero?: boolean } = {}) => {
      if (value === null || value === undefined) return "—";
      if (blankZero && Math.abs(value) < 0.005) return "";
      return value < 0 ? `(${formatPrice(-value)})` : formatPrice(value);
    },
    [formatPrice],
  );
}

export function Fact({ label, value, wide = false }: { label: string; value: ReactNode; wide?: boolean }) {
  return (
    <div className={wide ? "sm:col-span-2" : undefined}>
      <p className="text-caption text-ink-3">{label}</p>
      <div className="mt-0.5 break-words font-medium">{value}</div>
    </div>
  );
}
