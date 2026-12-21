import { SYSTEM_ACCOUNTS, type SystemAccountKey } from "@/lib/accounting/system-accounts";

/**
 * Every word the statements, the tax report and the reliability screen say,
 * with its English fallback: one dictionary the screens (client) and the
 * exported files (server) both read, so a CSV's headings and the screen's
 * cannot drift apart. `locales/en.json`'s `accounting.statements`,
 * `accounting.taxReport` and `accounting.reliability` namespaces are these
 * strings (the i18n test checks they match).
 *
 * Runtime-free.
 */
export const STATEMENT_TEXT = {
  // Shared
  "accounting.statements.title": "Statements",
  "accounting.statements.subtitle": "Profit and loss, balance sheet, cash book and expenses, read from the journals.",
  "accounting.statements.period": "Period",
  "accounting.statements.asOf": "As of",
  "accounting.statements.branch": "Branch",
  "accounting.statements.allBranches": "All branches",
  "accounting.statements.noBranch": "Not at a branch",
  "accounting.statements.currency": "Currency",
  "accounting.statements.show": "Show",
  "accounting.statements.code": "Code",
  "accounting.statements.account": "Account",
  "accounting.statements.amount": "Amount",
  "accounting.statements.total": "Total",
  "accounting.statements.share": "Share",
  "accounting.statements.percentOfSales": "% of sales",
  "accounting.statements.downloadCsv": "CSV",
  "accounting.statements.downloadPdf": "PDF",
  "accounting.statements.downloading": "Preparing the file…",
  "accounting.statements.pdfUnavailable": "PDF export needs Chrome or Chromium on the server. The CSV works without it.",
  "accounting.statements.downloadFailed": "The file could not be made. Try again.",
  "accounting.statements.generatedAt": "Generated {when}",
  "accounting.statements.partial": "Only the lines of {scope} are counted: a journal across branches, or a line with no branch, is left out, so these figures need not balance on their own.",
  "accounting.statements.partialBranch": "this branch",
  "accounting.statements.partialScope": "your branches",
  "accounting.statements.closedPeriod": "{label} is closed: its figures are the ones its close recorded.",
  "accounting.statements.empty": "Nothing was posted in this period.",
  "accounting.statements.byBranch": "Each branch apart",
  "accounting.statements.inactive": "Inactive",
  "accounting.statements.custom": "Custom dates",
  "accounting.statements.presets.this_month": "This month",
  "accounting.statements.presets.last_month": "Last month",
  "accounting.statements.presets.this_quarter": "This quarter",
  "accounting.statements.presets.last_quarter": "Last quarter",
  "accounting.statements.presets.this_year": "This financial year",
  "accounting.statements.presets.last_year": "Last financial year",
  "accounting.statements.asOfPresets.today": "Today",
  "accounting.statements.asOfPresets.last_month_end": "End of last month",
  "accounting.statements.asOfPresets.last_quarter_end": "End of last quarter",
  "accounting.statements.asOfPresets.last_year_end": "End of last financial year",
  "accounting.statements.fiscalYear": "The financial year starts on {day}.",
  // Columns (2026-10-19 review, gaps 2 and 3)
  "accounting.statements.view": "Columns",
  "accounting.statements.views.total": "Total only",
  "accounting.statements.views.branches": "Each branch",
  "accounting.statements.views.months": "Each month",
  "accounting.statements.views.previous": "Compared with the period before",
  "accounting.statements.views.last_year": "Compared with a year earlier",
  "accounting.statements.change": "Change",
  "accounting.statements.changePercent": "Change %",
  "accounting.statements.comparedWith": "{when}: {amount}",
  "accounting.statements.monthsCapped": "A column per month shows up to {count} months. Pick a shorter period to see each month.",
  // Hub cards
  "accounting.statements.cards.profitAndLoss": "What the business earned and spent in a period, branch by branch, with the cost of the goods sold and the gross margin.",
  "accounting.statements.cards.balanceSheet": "What the business owns, owes and is worth on a day.",
  "accounting.statements.cards.cashFlow": "Where the cash came from and where it went: day-to-day trading, fixed assets, the owner and loans.",
  "accounting.statements.cards.changesInEquity": "How the owner's stake grew or shrank: the profit, and the money the owner put in and took out.",
  "accounting.statements.cards.cashBook": "Every cash and bank account: brought forward, money in, money out, carried forward.",
  "accounting.statements.cards.expenses": "What was spent in a period, by expense category.",
  "accounting.statements.cards.taxReport": "Tax charged on sales and paid on purchases, by month and rate, and what is owed.",
  "accounting.statements.cards.reliability": "Whether the journals agree with the documents behind them.",
  // Profit and loss
  "accounting.statements.pl.title": "Profit and loss",
  "accounting.statements.pl.revenue": "Revenue",
  "accounting.statements.pl.netSales": "Net sales",
  "accounting.statements.pl.costOfSales": "Cost of sales",
  "accounting.statements.pl.totalCostOfSales": "Total cost of sales",
  "accounting.statements.pl.grossProfit": "Gross profit",
  "accounting.statements.pl.grossMargin": "Gross margin",
  "accounting.statements.pl.operatingExpenses": "Operating expenses",
  "accounting.statements.pl.totalOperatingExpenses": "Total operating expenses",
  "accounting.statements.pl.operatingProfit": "Operating profit",
  "accounting.statements.pl.otherIncome": "Other income",
  "accounting.statements.pl.totalOtherIncome": "Total other income",
  "accounting.statements.pl.otherExpenses": "Other expenses",
  "accounting.statements.pl.totalOtherExpenses": "Total other expenses",
  "accounting.statements.pl.netProfit": "Net profit",
  "accounting.statements.pl.netLoss": "Net loss",
  "accounting.statements.pl.noMargin": "No sales in the period",
  // Balance sheet
  "accounting.statements.bs.title": "Balance sheet",
  "accounting.statements.bs.assets": "Assets",
  "accounting.statements.bs.totalAssets": "Total assets",
  "accounting.statements.bs.liabilities": "Liabilities",
  "accounting.statements.bs.totalLiabilities": "Total liabilities",
  "accounting.statements.bs.equity": "Equity",
  "accounting.statements.bs.retainedEarnings": "Retained earnings (earlier years)",
  "accounting.statements.bs.currentEarnings": "Profit for this financial year",
  "accounting.statements.bs.totalEquity": "Total equity",
  "accounting.statements.bs.totalLiabilitiesAndEquity": "Total liabilities and equity",
  "accounting.statements.bs.balanced": "Assets equal liabilities plus equity",
  "accounting.statements.bs.unbalanced": "Off by {amount}",
  "accounting.statements.bs.difference": "Difference",
  "accounting.statements.bs.yearStart": "This financial year began on {day}.",
  "accounting.statements.bs.views.previous": "Compared with a month earlier",
  "accounting.statements.bs.views.last_year": "Compared with a year earlier",
  // Cash flow (2026-10-19 review, gap 1)
  "accounting.statements.cf.title": "Cash flow",
  "accounting.statements.cf.operating": "Operating activities",
  "accounting.statements.cf.netProfit": "Net profit",
  "accounting.statements.cf.adjustments": "Charges that were not cash, put back",
  "accounting.statements.cf.depreciation": "Depreciation",
  "accounting.statements.cf.disposal": "Gain or loss on assets sold",
  "accounting.statements.cf.workingCapital": "Day-to-day balances",
  "accounting.statements.cf.totalOperating": "Net cash from operating activities",
  "accounting.statements.cf.investing": "Investing activities",
  "accounting.statements.cf.assetsBought": "Fixed assets bought",
  "accounting.statements.cf.assetsSold": "Fixed assets sold",
  "accounting.statements.cf.totalInvesting": "Net cash from investing activities",
  "accounting.statements.cf.financing": "Financing activities",
  "accounting.statements.cf.totalFinancing": "Net cash from financing activities",
  "accounting.statements.cf.none": "No cash moved here in the period.",
  "accounting.statements.cf.netChange": "Net change in cash",
  "accounting.statements.cf.opening": "Cash at the start",
  "accounting.statements.cf.openingBalances": "Opening balances recorded in the period",
  "accounting.statements.cf.closing": "Cash at the end",
  "accounting.statements.cf.difference": "Difference",
  "accounting.statements.cf.tiesOut": "Ties to the cash book",
  "accounting.statements.cf.offBy": "Off by {amount}",
  "accounting.statements.cf.hint": "Read from the journals: the net profit, the charges in it that were not cash put back, then the cash tied up or freed by stock, dues, bills and tax. A rise in stock or in what customers owe uses cash; a rise in what you owe suppliers keeps it. Cash is every cash and bank account, as in the cash book.",
  // Changes in equity (2026-10-26 Finance menu review, item 2)
  "accounting.statements.eq.title": "Changes in equity",
  "accounting.statements.eq.opening": "Equity at the start",
  "accounting.statements.eq.retained": "Retained earnings (profit before the period)",
  "accounting.statements.eq.totalOpening": "Total equity at the start",
  "accounting.statements.eq.changes": "Changes in the period",
  "accounting.statements.eq.profit": "Net profit for the period",
  "accounting.statements.eq.ownerIn": "Money the owner put in",
  "accounting.statements.eq.ownerOut": "Money the owner took out",
  "accounting.statements.eq.openingBalances": "Opening balances recorded",
  "accounting.statements.eq.totalChanges": "Total changes in the period",
  "accounting.statements.eq.closing": "Total equity at the end",
  "accounting.statements.eq.ownerNet": "Owner's money in less out",
  "accounting.statements.eq.hint": "Read from the journals: what the business was worth to its owner at the start, the profit or loss of the period, the money the owner put in or took out, and what it is worth at the end. A loss and money taken out read below zero.",
  "accounting.statements.eq.balanceSheetLink": "The end figure is the balance sheet's total equity on {day}.",
  // Cash book
  "accounting.statements.cashBook.title": "Cash book",
  "accounting.statements.cashBook.opening": "Brought forward",
  "accounting.statements.cashBook.receipts": "Money in",
  "accounting.statements.cashBook.payments": "Money out",
  "accounting.statements.cashBook.closing": "Carried forward",
  "accounting.statements.cashBook.balance": "Balance",
  "accounting.statements.cashBook.day": "Day",
  "accounting.statements.cashBook.journal": "Journal",
  "accounting.statements.cashBook.document": "Document",
  "accounting.statements.cashBook.description": "Description",
  "accounting.statements.cashBook.against": "Against",
  "accounting.statements.cashBook.open": "Open the book",
  "accounting.statements.cashBook.back": "All accounts",
  "accounting.statements.cashBook.noAccounts": "No cash or bank account has been set up.",
  "accounting.statements.cashBook.noEntries": "No money moved through this account in the period.",
  "accounting.statements.cashBook.inTransit": "In transit",
  "accounting.statements.cashBook.page": "Page {page} of {pages}",
  // Expense by category
  "accounting.statements.expenses.title": "Expenses by category",
  "accounting.statements.expenses.includeCostOfSales": "Include cost of sales",
  "accounting.statements.expenses.total": "Total expenses",
  "accounting.statements.expenses.hint": "Every line posted to an expense account counts: expenses, bill charges, loyalty rewards, cash shortages.",
  // Aging and party statements (G2's readers, G3's files)
  "accounting.statements.aging.receivablesTitle": "Receivables aging",
  "accounting.statements.aging.payablesTitle": "Payables aging",
  "accounting.statements.aging.customer": "Customer",
  "accounting.statements.aging.supplier": "Supplier",
  "accounting.statements.aging.phone": "Phone",
  "accounting.statements.aging.d0_30": "0–30 days",
  "accounting.statements.aging.notDue": "Not due",
  "accounting.statements.aging.d1_30": "1–30 days",
  "accounting.statements.aging.d31_60": "31–60 days",
  "accounting.statements.aging.d61_90": "61–90 days",
  "accounting.statements.aging.over_90": "Over 90 days",
  "accounting.statements.aging.advance": "Advance",
  "accounting.statements.aging.credits": "Credits",
  "accounting.statements.aging.net": "Net",
  "accounting.statements.aging.oldest": "Oldest sale",
  "accounting.statements.aging.oldestDue": "Oldest due date",
  "accounting.statements.aging.unpaidExpenses": "Unpaid expenses",
  "accounting.statements.aging.receivablesHint": "Open dues by days since the sale. An advance is money received and not yet set against a sale.",
  "accounting.statements.aging.payablesHint": "Open bills by days past their due date. Unpaid expenses are listed apart.",
  "accounting.statements.party.customerTitle": "Customer statement",
  "accounting.statements.party.supplierTitle": "Supplier statement",
  "accounting.statements.party.fromStart": "From the first document to {day}",
  "accounting.statements.party.owedNow": "Owed now, by age",
  "accounting.statements.party.charged": "Charged",
  "accounting.statements.party.paid": "Paid",
  "accounting.statements.party.billed": "Billed",
  "accounting.statements.party.paidOrCredited": "Paid or credited",
  "accounting.statements.party.kinds.sale": "Sale",
  "accounting.statements.party.kinds.balance": "Balance collected",
  "accounting.statements.party.kinds.return": "Return",
  "accounting.statements.party.kinds.void": "Void",
  "accounting.statements.party.kinds.receipt": "Receipt",
  "accounting.statements.party.kinds.receipt_reversal": "Receipt reversed",
  "accounting.statements.party.kinds.bill": "Bill",
  "accounting.statements.party.kinds.payment": "Payment",
  "accounting.statements.party.kinds.payment_reversal": "Payment reversed",
  "accounting.statements.party.kinds.opening": "Opening due",
  "accounting.statements.party.kinds.opening_reversal": "Opening due reversed",
  "accounting.statements.party.kinds.bill_void": "Bill voided",
  "accounting.statements.party.kinds.return_refund": "Return credit paid back",
  "accounting.statements.party.kinds.advance_refund": "Advance paid back",
  "accounting.statements.party.kinds.write_off": "Written off",
  "accounting.statements.party.kinds.write_off_reversal": "Write-off undone",
  "accounting.statements.party.kinds.advance_refund_reversal": "Advance refund undone",
  // Tax report
  "accounting.taxReport.title": "Tax report",
  "accounting.taxReport.subtitle": "Tax charged on sales and paid on purchases, read from the journals and split by the rates each document recorded.",
  "accounting.taxReport.output": "Output tax (sales)",
  "accounting.taxReport.input": "Input tax (purchases)",
  "accounting.taxReport.net": "Net tax payable",
  "accounting.taxReport.netReclaimable": "Net tax reclaimable",
  "accounting.taxReport.rate": "Rate",
  "accounting.taxReport.ratePercent": "Rate %",
  "accounting.taxReport.taxable": "Taxable amount",
  "accounting.taxReport.tax": "Tax",
  "accounting.taxReport.journals": "Journals",
  "accounting.taxReport.month": "Month",
  "accounting.taxReport.side": "Side",
  "accounting.taxReport.byMonth": "By month",
  "accounting.taxReport.byRate": "By rate",
  "accounting.taxReport.notByRate": "Not by rate (rounding, entries by hand)",
  "accounting.taxReport.compound": "compound",
  "accounting.taxReport.noTax": "No tax was charged or paid in this period.",
  "accounting.taxReport.scaled": "{count} journals moved part of a document's tax; their rates are shares of it.",
  "accounting.taxReport.exempt": "Tax-exempt sales",
  "accounting.taxReport.exemptHint": "Sales made without tax under an exemption, with the reason given. A reversal or a return takes its share back.",
  "accounting.taxReport.noExempt": "No sale was made under a tax exemption in this period.",
  "accounting.taxReport.exemptTotal": "Total exempt sales",
  "accounting.taxReport.sale": "Sale",
  "accounting.taxReport.customer": "Customer",
  "accounting.taxReport.reason": "Reason",
  "accounting.taxReport.reference": "Reference",
  "accounting.taxReport.kind": "Entry",
  "accounting.taxReport.kinds.sale": "Sale",
  "accounting.taxReport.kinds.reversal": "Reversal",
  "accounting.taxReport.kinds.return": "Return",
  "accounting.taxReport.sources.customer": "Exempt customer",
  "accounting.taxReport.sources.manual": "At the POS",
  "accounting.taxReport.walkIn": "Walk-in",
  "accounting.taxReport.notAReturn": "Not a tax return: the totals to hand your accountant.",
  // 2026-10-26 tax review: G8's treatments, G15's settlements, G16's withholding.
  "accounting.taxReport.treatments": "Sales by tax treatment",
  "accounting.taxReport.treatmentsHint": "Net sales in the period by how their tax groups are reported (Settings → Tax). A VAT or GST return asks for these apart.",
  "accounting.taxReport.treatment.standard": "Standard-rated",
  "accounting.taxReport.treatment.zero_rated": "Zero-rated",
  "accounting.taxReport.treatment.exempt": "Exempt",
  "accounting.taxReport.treatment.out_of_scope": "Out of scope",
  "accounting.taxReport.treatment.exempt_sale": "Sold tax-free (exemption)",
  "accounting.taxReport.treatment.no_group": "No tax group",
  "accounting.taxReport.settled": "Settled in the period (left out above)",
  "accounting.taxReport.withholding": "Withholding tax held back from suppliers",
  // Reliability
  "accounting.reliability.title": "Books check",
  "accounting.reliability.subtitle": "Whether every journal agrees with the document behind it, and what is waiting to be posted.",
  "accounting.reliability.run": "Check the documents",
  "accounting.reliability.running": "Checking…",
  "accounting.reliability.checkedAt": "Checked {when}",
  "accounting.reliability.healthy": "The books agree with the documents.",
  "accounting.reliability.issuesFound": "{count, plural, one {# thing needs a look} other {# things need a look}}",
  "accounting.reliability.stoppedEarly": "The check stopped on its time limit; run it again, or run the command below, to see the rest.",
  "accounting.reliability.trialBalance": "Trial balance",
  "accounting.reliability.balanced": "Balanced",
  "accounting.reliability.unbalanced": "Does not balance",
  "accounting.reliability.documents": "Documents checked",
  "accounting.reliability.journals": "Journals",
  "accounting.reliability.recoveries": "Postings waiting",
  "accounting.reliability.recoveriesHint": "Postings that failed and will be tried again. The reconcile posts them now.",
  "accounting.reliability.noRecoveries": "Nothing is waiting to be posted.",
  "accounting.reliability.attempts": "Attempts",
  "accounting.reliability.nextAttempt": "Next try",
  "accounting.reliability.lastError": "Last error",
  "accounting.reliability.retry": "Post now",
  "accounting.reliability.retried": "Posted.",
  "accounting.reliability.issues": "What needs a look",
  "accounting.reliability.noIssues": "Nothing found.",
  "accounting.reliability.kind": "Check",
  "accounting.reliability.source": "Document",
  "accounting.reliability.detail": "Detail",
  "accounting.reliability.repair": "How to fix",
  "accounting.reliability.kinds.missing": "Journal missing",
  "accounting.reliability.kinds.mismatched": "Journal differs from the rules",
  "accounting.reliability.kinds.orphan": "Journal without its document",
  "accounting.reliability.kinds.unbalanced": "Journal does not balance",
  "accounting.reliability.kinds.planFailed": "Document cannot be posted",
  "accounting.reliability.kinds.recovery": "Posting failed, waiting",
  "accounting.reliability.kinds.closedPeriod": "Closed month changed",
  "accounting.reliability.kinds.negativeBalance": "Impossible balance",
  "accounting.reliability.kinds.control": "Account differs from its records",
  "accounting.reliability.kinds.balanceCache": "Kept balance differs from its documents",
  "accounting.reliability.kinds.currency": "Journal in another currency",
  "accounting.reliability.repairs.replay": "Post it",
  "accounting.reliability.repairs.rebuild": "Rebuild the kind",
  "accounting.reliability.repairs.review": "Review by hand",
  "accounting.reliability.closedPeriods": "Closed months",
  "accounting.reliability.closedPeriodsHint": "Each closed month read again from the journals, against what its close recorded.",
  "accounting.reliability.noClosedPeriods": "No month has been closed yet.",
  "accounting.reliability.snapshot": "At the close",
  "accounting.reliability.now": "Now",
  "accounting.reliability.matches": "Matches",
  "accounting.reliability.differs": "Differs",
  "accounting.reliability.controls": "Control accounts",
  "accounting.reliability.controlsHint": "Accounts that stand for a list of balances, against that list.",
  "accounting.reliability.books": "In the books",
  "accounting.reliability.records": "In the records",
  "accounting.reliability.commands": "From the server",
  "accounting.reliability.commandsHint": "The reconcile posts what is missing; a rebuild reverses and re-posts one kind of document's journals that differ. Neither deletes anything.",
  "accounting.reliability.wholeBusinessOnly": "The books check reads every branch, so it is for people who see the whole business.",
} as const;

export type StatementTextKey = keyof typeof STATEMENT_TEXT;

/** The words of the cash flow's lines that are not one account's (cash-flow-shape.ts's fixed lines). */
export const CASH_FLOW_LINE_TEXT: Record<string, StatementTextKey> = {
  profit: "accounting.statements.cf.netProfit",
  depreciation: "accounting.statements.cf.depreciation",
  disposal: "accounting.statements.cf.disposal",
  assetsBought: "accounting.statements.cf.assetsBought",
  assetsSold: "accounting.statements.cf.assetsSold",
};

/** The words of the changes in equity's lines that are not one account's (equity-shape.ts's fixed lines). */
export const EQUITY_LINE_TEXT: Record<string, StatementTextKey> = {
  retained: "accounting.statements.eq.retained",
  profit: "accounting.statements.eq.profit",
};

/** What a system equity account's movement is, in words: the owner's money, the opening balances. */
const EQUITY_MOVEMENT_TEXT: Partial<Record<SystemAccountKey, StatementTextKey>> = {
  owner_equity: "accounting.statements.eq.ownerIn",
  owner_drawings: "accounting.statements.eq.ownerOut",
  opening_balance_equity: "accounting.statements.eq.openingBalances",
};

export type Translate = (key: string, fallback: string, values?: Record<string, string | number>) => string;

/** A statement word in the reader's language. */
export function textOf(t: Translate, key: StatementTextKey, values?: Record<string, string | number>): string {
  return t(key, STATEMENT_TEXT[key], values);
}

/**
 * An account's name as a reader sees it: a system account the business has
 * not renamed reads in their language (G1's rule on the screens).
 */
export function accountLabel(t: Translate, account: { name: string; systemKey?: SystemAccountKey | null }): string {
  const key = account.systemKey;
  if (key && SYSTEM_ACCOUNTS[key] && account.name === SYSTEM_ACCOUNTS[key].name) {
    return t(`accounting.systemAccounts.${key}`, SYSTEM_ACCOUNTS[key].name);
  }
  return account.name;
}

/**
 * An equity account's line among the changes in equity: what moved it, for
 * a system account the business has not renamed ("Money the owner put in"),
 * else its name as `accountLabel` reads it.
 */
export function equityMovementLabel(t: Translate, account: { name: string; systemKey?: SystemAccountKey | null }): string {
  const key = account.systemKey;
  const words = key ? EQUITY_MOVEMENT_TEXT[key] : undefined;
  if (key && words && account.name === SYSTEM_ACCOUNTS[key].name) return textOf(t, words);
  return accountLabel(t, account);
}

/** G1's subtype names (`accounting.subtypes.*`), for the groups of a balance sheet or an expense report. */
const SUBTYPE_FALLBACK: Record<string, string> = {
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

export function subtypeLabel(t: Translate, subtype: string): string {
  return t(`accounting.subtypes.${subtype}`, SUBTYPE_FALLBACK[subtype] ?? subtype);
}

/** G1's journal source names (`accounting.sources.*`). */
const SOURCE_FALLBACK: Record<string, string> = {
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
  manual: "Manual journal",
};

export function sourceLabel(t: Translate, kind: string): string {
  return t(`accounting.sources.${kind}`, SOURCE_FALLBACK[kind] ?? kind);
}

/** A translator over a plain message lookup (`has` + `t`), with the fallback's `{name}`s filled. */
export function fallbackTranslator(lookup: { has: (key: string) => boolean; t: (key: string, values?: Record<string, string | number>) => string }): Translate {
  return (key, fallback, values) => {
    try {
      if (lookup.has(key)) return lookup.t(key, values);
    } catch {
      // A message that does not format falls through to the English text.
    }
    if (!values) return fallback;
    return Object.entries(values).reduce((text, [name, value]) => text.replaceAll(`{${name}}`, String(value)), fallback);
  };
}
