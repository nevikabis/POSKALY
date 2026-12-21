import type { AccountSubtype, AccountType } from "@/lib/accounting/account-types";

/**
 * The system accounts: fixed in code (D-E10, PLAN §4.7).
 *
 * Every posting rule names one of these KEYS, never an account id or a code:
 * the business may renumber or rename an account, add custom ones beside it,
 * and pick which cash and bank accounts the tills pay into (Settings →
 * Accounting), but a rule can never point at nothing. Each key lives in the
 * `Account` collection as one row (`systemKey`), created at install and on
 * first use (`ensureSystemAccounts`); the code and name below are only its
 * defaults.
 *
 * Append-only: a key is never renamed or removed (journals name it). A
 * session that needs a new one adds it here with a free default code; the
 * next `ensureSystemAccounts` creates it in every existing install.
 *
 * Beyond PLAN §4.7's list, G1 adds `purchase_price_variance` (P1's bill
 * variance, owner's answer 2), `goodwill_expense` (store credit given with
 * nothing behind it) and `cash_in_transit` (cash taken out of or put into a
 * till's drawer, until it is banked, spent or put back).
 *
 * `gift_card_giveaway` (gift card audit R6): the value of gift cards issued
 * from the back office with nothing paid — a promotion, compensation.
 *
 * `inter_branch` (branch scope audit, gap 6) holds what the branches owe one
 * another: the journal writer balances each branch's lines on it
 * (lib/accounting/journal-lines.ts `interBranchLines`). A debit at a branch
 * is due from the others, a credit due to them; across the business it is 0.
 */

export interface SystemAccountDefinition {
  type: AccountType;
  subtype: AccountSubtype;
  /** The default code; a free one nearby is taken if a custom account holds it. */
  code: string;
  /** The default English name; the screens show the translated one until renamed. */
  name: string;
}

export const SYSTEM_ACCOUNTS = {
  // Assets
  cash_on_hand: { type: "asset", subtype: "cash", code: "1000", name: "Cash on hand" },
  cash_in_transit: { type: "asset", subtype: "current_asset", code: "1050", name: "Cash in transit" },
  bank: { type: "asset", subtype: "bank", code: "1100", name: "Bank" },
  // A mobile wallet's money (a till's bKash, Nagad or Rocket payment) waits here until the wallet pays it out to the bank.
  bkash_clearing: { type: "asset", subtype: "bank", code: "1161", name: "bKash clearing" },
  nagad_clearing: { type: "asset", subtype: "bank", code: "1162", name: "Nagad clearing" },
  rocket_clearing: { type: "asset", subtype: "bank", code: "1163", name: "Rocket clearing" },
  accounts_receivable: { type: "asset", subtype: "receivable", code: "1200", name: "Accounts receivable" },
  // BT port wave 4 (posmic CG3 W3-T1): what customers still owe on installment contracts, apart from ordinary credit sales.
  installment_receivable: { type: "asset", subtype: "receivable", code: "1250", name: "Installment receivable" },
  // BT port wave 3 (posmic BT W3 Wholesale, D-765): what suppliers owe back on their schemes (free goods given, claims open).
  supplier_scheme_receivable: { type: "asset", subtype: "receivable", code: "1270", name: "Supplier scheme receivable" },
  inventory: { type: "asset", subtype: "inventory", code: "1300", name: "Inventory" },
  input_tax_receivable: { type: "asset", subtype: "tax", code: "1400", name: "Input tax receivable" },
  supplier_advances: { type: "asset", subtype: "advance", code: "1500", name: "Supplier advances" },
  // HRM P27: money given to employees ahead of their pay, taken back from it (party employee).
  employee_advances: { type: "asset", subtype: "advance", code: "1550", name: "Employee advances" },
  inter_branch: { type: "asset", subtype: "current_asset", code: "1600", name: "Inter-branch balances" },
  // Fixed assets (2026-10-19, lib/accounting/fixed-assets.ts): what they cost, and what has been written off them
  // (a contra asset: its balance is below zero and lowers the cost to the book value).
  fixed_assets: { type: "asset", subtype: "fixed_asset", code: "1700", name: "Fixed assets" },
  accumulated_depreciation: { type: "asset", subtype: "fixed_asset", code: "1750", name: "Accumulated depreciation" },
  // Liabilities
  accounts_payable: { type: "liability", subtype: "payable", code: "2000", name: "Accounts payable" },
  goods_received_not_billed: {
    type: "liability",
    subtype: "payable",
    code: "2100",
    name: "Goods received not billed",
  },
  output_tax_payable: { type: "liability", subtype: "tax", code: "2200", name: "Output tax payable" },
  // G16 (2026-10-26 tax review): tax held back from suppliers' payments, owed to the authority.
  withholding_tax_payable: { type: "liability", subtype: "tax", code: "2250", name: "Withholding tax payable" },
  store_credit_payable: {
    type: "liability",
    subtype: "customer_balance",
    code: "2300",
    name: "Store credit payable",
  },
  gift_card_liability: {
    type: "liability",
    subtype: "customer_balance",
    code: "2400",
    name: "Gift card liability",
  },
  loyalty_liability: {
    type: "liability",
    subtype: "customer_balance",
    code: "2500",
    name: "Loyalty points liability",
  },
  customer_advances: {
    type: "liability",
    subtype: "customer_balance",
    code: "2600",
    name: "Customer advances",
  },
  // Money review gap 16: what the business still owes on the loans it took (lib/accounting/owner-loans.ts);
  // long-term, so the cash flow statement counts it as financing.
  // BT port wave 4 (posmic CG3 W3-T1): security deposits held on installment contracts.
  installment_deposits: { type: "liability", subtype: "customer_balance", code: "2350", name: "Installment security deposits" },
  loans_payable: { type: "liability", subtype: "long_term_liability", code: "2700", name: "Loans payable" },
  // HRM P25: net pay owed from an approved pay run until it is paid (party employee), and what the pay runs
  // kept back or added for others (tax, pension, insurance) until it is paid on.
  salaries_payable: { type: "liability", subtype: "payable", code: "2800", name: "Salaries payable" },
  payroll_liabilities: { type: "liability", subtype: "current_liability", code: "2810", name: "Payroll deductions payable" },
  // HRM2 (docs/HRM2_PLAN.md §4.1): income tax kept back from pay, the provident fund's two shares, and
  // the gratuity provided for month by month. Paid on through "Pay out deductions", each to its own account.
  income_tax_payable: { type: "liability", subtype: "tax", code: "2820", name: "Income tax withheld" },
  provident_fund_payable: { type: "liability", subtype: "current_liability", code: "2830", name: "Provident fund payable" },
  gratuity_provision: { type: "liability", subtype: "current_liability", code: "2840", name: "Gratuity provision" },
  // Equity
  owner_equity: { type: "equity", subtype: "equity", code: "3000", name: "Owner's equity" },
  opening_balance_equity: { type: "equity", subtype: "equity", code: "3100", name: "Opening balance equity" },
  retained_earnings: {
    type: "equity",
    subtype: "retained_earnings",
    code: "3200",
    name: "Retained earnings",
  },
  // Money review gap 16: what the owner took out for themselves (contra equity: its balance is below zero
  // and lowers the owner's equity); money they put in goes to owner_equity.
  owner_drawings: { type: "equity", subtype: "equity", code: "3300", name: "Owner's drawings" },
  // Income (sales returns and discounts are contra-income: they reduce sales)
  sales_revenue: { type: "income", subtype: "sales", code: "4000", name: "Sales revenue" },
  sales_returns: { type: "income", subtype: "contra_sales", code: "4100", name: "Sales returns" },
  discounts_given: { type: "income", subtype: "contra_sales", code: "4200", name: "Discounts given" },
  // BT port wave 4 (posmic CG3 W3-T1): the fees an installment contract charges (and takes back when waived).
  installment_fee_income: { type: "income", subtype: "other_income", code: "4330", name: "Installment fee income" },
  other_income: { type: "income", subtype: "other_income", code: "4900", name: "Other income" },
  // BT port wave 3 (posmic BT W3 Wholesale, D-765): a scheme's supplier share, earned when the goods are sold.
  supplier_scheme_income: { type: "income", subtype: "other_income", code: "4970", name: "Supplier scheme income" },
  // Gift card audit R7: what expired gift cards still held, once the business books it (off by default).
  gift_card_breakage: { type: "income", subtype: "other_income", code: "4910", name: "Gift card breakage" },
  // A fixed asset sold or scrapped: above its book value a gain, below it a loss (the balance below zero).
  asset_disposal: { type: "income", subtype: "other_income", code: "4950", name: "Gain or loss on assets sold" },
  // Expenses
  cost_of_goods: { type: "expense", subtype: "cost_of_sales", code: "5000", name: "Cost of goods sold" },
  // BT Catering C3 (D-807, Q5): what a catering production run's ingredients cost (issued less returned), apart from other stock losses.
  catering_food_cost: { type: "expense", subtype: "cost_of_sales", code: "5300", name: "Catering food cost" },
  inventory_adjustment: {
    type: "expense",
    subtype: "cost_of_sales",
    code: "5100",
    name: "Inventory adjustments",
  },
  purchase_price_variance: {
    type: "expense",
    subtype: "cost_of_sales",
    code: "5200",
    name: "Purchase price variance",
  },
  operating_expense: {
    type: "expense",
    subtype: "operating_expense",
    code: "6000",
    name: "Operating expenses",
  },
  loyalty_expense: { type: "expense", subtype: "operating_expense", code: "6100", name: "Loyalty rewards" },
  goodwill_expense: { type: "expense", subtype: "operating_expense", code: "6150", name: "Customer goodwill" },
  gift_card_giveaway: { type: "expense", subtype: "operating_expense", code: "6160", name: "Gift cards given away" },
  bank_charges: { type: "expense", subtype: "operating_expense", code: "6200", name: "Bank charges" },
  // The month's share of what fixed assets cost, written off over their useful life.
  depreciation_expense: { type: "expense", subtype: "operating_expense", code: "6500", name: "Depreciation" },
  // Money review gap 1: what customers owed and the business gave up on (a bad debt, or the rest of a due settled
  // for less), lib/receivables/customer-write-offs.ts.
  bad_debts: { type: "expense", subtype: "operating_expense", code: "6600", name: "Bad debts and discounts allowed" },
  register_over_short: {
    type: "expense",
    subtype: "other_expense",
    code: "6300",
    name: "Cash over and short",
  },
  rounding_difference: {
    type: "expense",
    subtype: "other_expense",
    code: "6400",
    name: "Rounding differences",
  },
  // Money review gap 16: the interest part of a loan repayment.
  interest_expense: { type: "expense", subtype: "other_expense", code: "6700", name: "Interest expense" },
  // BT port wave 6: gym member security deposits held, and the part kept; asset maintenance costs.
  member_deposit_liability: { type: "liability", subtype: "customer_balance", code: "2380", name: "Member deposits held" },
  member_deposits_kept: { type: "income", subtype: "other_income", code: "4980", name: "Member deposits kept" },
  // Catering port (posmic CG-18, D-463): an advance kept as income (a catering cancellation's kept part).
  deposits_kept: { type: "income", subtype: "other_income", code: "4920", name: "Booking deposits kept" },
  repairs_maintenance: { type: "expense", subtype: "operating_expense", code: "6520", name: "Repairs and maintenance" },
  // BT port wave 9: a hotel guest's deposits and folio money, OTA receivables, travel agent and OTA commission.
  guest_deposit_liability: { type: "liability", subtype: "customer_balance", code: "2390", name: "Guest deposits and folios" },
  ota_receivable: { type: "asset", subtype: "receivable", code: "1280", name: "OTA receivable" },
  agent_commission_payable: { type: "liability", subtype: "payable", code: "2060", name: "Agent commission payable" },
  agent_commission_expense: { type: "expense", subtype: "operating_expense", code: "6170", name: "Agent and OTA commission" },
  // --- rst-t3 --- RST15 (D-351): a restaurant tab's tips owed to staff; RST8: the service charge's income.
  tips_payable: { type: "liability", subtype: "payable", code: "2070", name: "Tips payable" },
  service_charge_income: { type: "income", subtype: "other_income", code: "4930", name: "Service charge income" },
} as const satisfies Record<string, SystemAccountDefinition>;

export type SystemAccountKey = keyof typeof SYSTEM_ACCOUNTS;

export const SYSTEM_ACCOUNT_KEYS = Object.keys(SYSTEM_ACCOUNTS) as SystemAccountKey[];
