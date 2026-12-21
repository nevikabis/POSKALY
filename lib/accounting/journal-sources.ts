/**
 * What can cause a journal: the document kinds a journal's `source.kind`
 * names, so any figure can be traced back to the document behind it.
 *
 * Runtime-free (the journal list filters by it). Append-only: a session that
 * posts from a new kind of document adds it here; nothing renames one, since
 * stored journals name them.
 */
export const JOURNAL_SOURCE_KINDS = [
  // T1: the till and the back-office invoice.
  "sale",
  "sale_return",
  "register_session",
  // L1: balances held for customers.
  "loyalty",
  "gift_card",
  "store_credit",
  // P1: purchasing.
  "goods_receipt",
  "supplier_bill",
  "supplier_payment",
  "purchase_return",
  // I1: stock.
  "stock_adjustment",
  "stock_count",
  "opening_stock",
  "transfer",
  // G2: money in and out that is not a sale or a bill.
  "customer_receipt",
  "expense",
  "fund_transfer",
  "opening_balance",
  "opening_due",
  // 2026-10-19: a fixed asset bought, written off month by month, sold or scrapped.
  "fixed_asset",
  // Money review gap 1: what a customer owed, written off (a bad debt, a settlement discount).
  "customer_write_off",
  // Money review gap 16: the owner's money put in or taken out, and a loan received and repaid.
  "owner_money",
  "loan",
  // G15 (2026-10-26 tax review): a tax period settled with the authority.
  "tax_settlement",
  // HRM (docs/HRM_PLAN.md §4.7, §4.8): a pay run approved, a person's net pay paid, the deductions paid on,
  // and an advance given to an employee with its recoveries.
  "pay_run",
  "pay_run_payment",
  "payroll_liability_payment",
  "employee_advance",
  // BT port wave 4 (posmic CG3 W3-T1): an installment contract's payments, and its charges (fees, late fees, write-off).
  "installment_payment",
  "installment_charge",
  // Typed by hand.
  "manual",
  // BT port wave 2 (posmic auto parts): a core deposit charged, refunded or kept.
  "core_deposit",
  // BT port wave 3 (posmic BT T5 Digital Goods, BT W2 and W3 Wholesale): a defective code replaced, money a supplier paid
  // back on a digital claim, a credit or debit note, a supplier scheme's accrual, reversal or settlement.
  "digital_replacement",
  "digital_claim_recovery",
  "wholesale_note",
  "supplier_scheme",
  // BT port wave 6: gym deposits, asset maintenance costs, a laundry rider's cash.
  "gym_money",
  "asset_maintenance",
  "laundry_rider_cash",
  // BT port wave 9: hotel guest money, travel agent commissions, OTA payouts.
  "hotel_money",
  "hotel_agent_commission",
  "hotel_channel_payout",
] as const;

export type JournalSourceKind = (typeof JOURNAL_SOURCE_KINDS)[number];

/** HRM: the kinds the journal list offers as a filter only while HR is switched on (P37). */
export const HR_JOURNAL_SOURCE_KINDS: readonly JournalSourceKind[] = ["pay_run", "pay_run_payment", "payroll_liability_payment", "employee_advance"];

/** Who a line concerns, for statements and aging (G2); HRM: an employee's advances and net pay owed. */
export const JOURNAL_PARTY_TYPES = ["customer", "supplier", "employee"] as const;
export type JournalPartyType = (typeof JOURNAL_PARTY_TYPES)[number];
