import "server-only";

import { cache } from "react";
import { and, asc, gt, lt, ne, sql } from "drizzle-orm";
import { hasPermission } from "@/lib/access/permissions";
import { closableMonths, latestClosedPeriod } from "@/lib/accounting/periods";
import { profitAndLoss } from "@/lib/accounting/statements/statements";
import { accountBalances } from "@/lib/accounting/trial-balance";
import type { AgingAmounts } from "@/lib/accounting/aging";
import { cashBankOverview } from "@/lib/banking/cash-bank";
import type { DashboardScope } from "@/lib/dashboard/dashboard-data";
import { closedDrawers } from "@/lib/dashboard/drawers";
import { dayStartOf, lastMonth, monthToDate } from "@/lib/dashboard/role-dates";
import { financeCardKeys } from "@/lib/dashboard/widgets";
import { addDays, dayStart } from "@/lib/dates/business-time";
import { quantizeToCurrency } from "@/lib/intl/money";
import { payablesAging } from "@/lib/payables/statements";
import { db } from "@/lib/pg/client";
import { accountingRecoveries, journals, registerSessions, supplierBills } from "@/lib/pg/schema";
import { receivablesAging } from "@/lib/receivables/statements";
import { branchCondition } from "@/lib/reports/report-context";

/**
 * The accountant's dashboard (role dashboards R4): where the money stands —
 * cash and bank, what customers owe and what is owed to suppliers, this
 * month's profit and tax — and what needs the books' attention. Each figure
 * is the statement screen's own read (cash and bank, receivables, payables,
 * profit and loss), so the dashboard and the statement never disagree; a
 * read the page needs twice is shared through React's request cache.
 */

const cashBank = cache(async ({ viewer }: DashboardScope) => cashBankOverview(viewer));
const receivables = cache(async ({ viewer, locationId }: DashboardScope) => receivablesAging(viewer, { locationId }));
const payables = cache(async ({ viewer, locationId }: DashboardScope) => payablesAging(viewer, { locationId }));
/** Which month a statement covers: this one so far, or the whole of the one before (the overview's financial summary). */
export type StatementMonth = "this" | "last";
const daysOfMonth = (today: string, month: StatementMonth) => (month === "last" ? lastMonth(today) : monthToDate(today));
const profitOfMonth = cache(async ({ viewer, clock, locationId }: DashboardScope, month: StatementMonth) => profitAndLoss(viewer.scope, { ...daysOfMonth(clock.today, month), locationId }));

const overdueOf = (aging: AgingAmounts, currency: string) => quantizeToCurrency(aging.total - aging.current, currency);

/** The money accounts in use and what they hold today, at the viewer's branches. */
export async function moneyAccounts(scope: DashboardScope): Promise<{ accounts: Array<{ id: string; name: string; subtype: string; balance: number }>; transit: number; total: number }> {
  const overview = await cashBank(scope);
  const accounts = overview.accounts
    .filter((account) => account.isActive)
    .map((account) => ({ id: account.id, name: account.name, subtype: account.subtype, balance: account.balance }));
  const transit = overview.transit?.balance ?? 0;
  return { accounts, transit, total: quantizeToCurrency(accounts.reduce((sum, account) => sum + account.balance, 0) + transit, scope.clock.currency) };
}

export interface FinanceFigures {
  cash: { total: number; accounts: number } | null;
  receivable: { total: number; overdue: number } | null;
  payable: { total: number; overdue: number } | null;
  profit: { net: number; grossMargin: number | null } | null;
}

/** R4's figures, each only for a viewer allowed the statement behind it. */
export async function financeFigures(scope: DashboardScope): Promise<FinanceFigures> {
  const keys = financeCardKeys(scope.viewer.permissions);
  const currency = scope.clock.currency;
  const [cash, owedToUs, owedByUs, profit] = await Promise.all([
    keys.includes("cash") ? moneyAccounts(scope) : null,
    keys.includes("receivable") ? receivables(scope) : null,
    keys.includes("payable") ? payables(scope) : null,
    keys.includes("profit") ? profitOfMonth(scope, "this") : null,
  ]);
  return {
    cash: cash ? { total: cash.total, accounts: cash.accounts.length } : null,
    receivable: owedToUs ? { total: owedToUs.totals.aging.total, overdue: overdueOf(owedToUs.totals.aging, currency) } : null,
    payable: owedByUs ? { total: owedByUs.totals.net, overdue: overdueOf(owedByUs.totals.aging, currency) } : null,
    profit: profit ? { net: profit.figures.netProfit, grossMargin: profit.figures.grossMargin } : null,
  };
}

export interface ProfitSummary {
  netSales: number;
  costOfSales: number;
  grossProfit: number;
  grossMargin: number | null;
  operatingExpenses: number;
  otherNet: number;
  netProfit: number;
  /** Output tax this month (the tax account's movement, which the tax report adds up to); null without a tax key. */
  tax: number | null;
  /** Only some of the business's lines are counted (a branch, or a viewer limited to some). */
  partial: boolean;
}

/** R4/R5: this month's profit and loss so far (or last month's), and the tax charged on it. */
export async function profitSummary(scope: DashboardScope, month: StatementMonth = "this"): Promise<ProfitSummary> {
  const { viewer, clock, locationId } = scope;
  const canTax = hasPermission(viewer.permissions, ["accounting.view", "reports.tax"]);
  const days = daysOfMonth(clock.today, month);
  const [statement, tax] = await Promise.all([
    profitOfMonth(scope, month),
    canTax ? accountBalances(viewer.scope, { systemKeys: ["output_tax_payable"] }, { ...days, asOf: days.to, locationId }) : null,
  ]);
  const figures = statement.figures;
  const taxRow = tax?.get("output_tax_payable");
  return {
    netSales: figures.netSales,
    costOfSales: figures.costOfSales,
    grossProfit: figures.grossProfit,
    grossMargin: figures.grossMargin,
    operatingExpenses: figures.operatingExpenses,
    otherNet: quantizeToCurrency(figures.otherIncome - figures.otherExpenses, clock.currency),
    netProfit: figures.netProfit,
    tax: taxRow ? quantizeToCurrency(taxRow.credit - taxRow.debit, clock.currency) : null,
    partial: statement.partial,
  };
}

/** R4: what customers owe by how late, and who owes the most. */
export async function receivablesSummary(scope: DashboardScope, limit = 4) {
  const aging = await receivables(scope);
  return {
    aging: aging.totals.aging,
    advance: aging.totals.advance,
    top: aging.rows
      .filter((row) => row.aging.total > 0)
      .slice(0, limit)
      .map((row) => ({ id: row.customer.id, name: row.customer.name, owed: row.aging.total, overdue: overdueOf(row.aging, scope.clock.currency) })),
  };
}

export interface BillDueRow {
  id: string;
  number: string;
  supplier: string;
  dueDate: string;
  dueAmount: number;
  overdue: boolean;
}

/** How far ahead "due soon" looks. */
export const BILLS_DUE_DAYS = 7;

/** R3/R4/R5: supplier bills past due or due within the week, soonest first, at the branches shown. */
export async function billsDue({ viewer, clock, locationId }: DashboardScope, limit = 6): Promise<{ rows: BillDueRow[]; overdue: number; dueSoon: number; count: number }> {
  const todayStart = dayStartOf(clock);
  const horizon = dayStart(addDays(clock.today, BILLS_DUE_DAYS + 1), clock.timezone);
  const open = and(
    branchCondition(viewer.scope, locationId, supplierBills.locationId),
    gt(supplierBills.dueAmount, 0),
    ne(supplierBills.status, "void"),
    lt(supplierBills.dueDate, horizon),
  );
  const late = sql`${supplierBills.dueDate} < ${todayStart}`;
  const [docs, [sums]] = await Promise.all([
    db
      .select({ _id: supplierBills._id, number: supplierBills.number, supplierName: supplierBills.supplierName, dueDate: supplierBills.dueDate, dueAmount: supplierBills.dueAmount })
      .from(supplierBills)
      .where(open)
      .orderBy(asc(supplierBills.dueDate), asc(supplierBills._id))
      .limit(limit),
    db
      .select({
        overdue: sql<number>`coalesce(sum(${supplierBills.dueAmount}) filter (where ${late}), 0)`.mapWith(Number),
        soon: sql<number>`coalesce(sum(${supplierBills.dueAmount}) filter (where not (${late})), 0)`.mapWith(Number),
        count: sql<number>`count(*)::int`,
      })
      .from(supplierBills)
      .where(open),
  ]);
  return {
    rows: docs.map((doc) => ({
      id: doc._id,
      number: doc.number,
      supplier: doc.supplierName,
      dueDate: doc.dueDate.toISOString(),
      dueAmount: doc.dueAmount,
      overdue: doc.dueDate.getTime() < todayStart.getTime(),
    })),
    overdue: quantizeToCurrency(sums?.overdue ?? 0, clock.currency),
    dueSoon: quantizeToCurrency(sums?.soon ?? 0, clock.currency),
    count: sums?.count ?? 0,
  };
}

export interface FinanceChecks {
  /** Finished months not closed yet, oldest first; null for a viewer limited to some branches (closing is the whole business's). */
  monthsToClose: string[] | null;
  lastClosed: string | null;
  /** Postings that failed and wait to be retried (the books check's recoveries). */
  failedPostings: number | null;
  /** Drawers closed in the last week whose count was off, and those still waiting for a yes. */
  drawersOff: number;
  drawersWaiting: number;
}

const DRAWER_LOOKBACK_DAYS = 7;

/**
 * R4: what needs the books' attention, cheaply: months to close, failed
 * postings and drawer counts that came out wrong. The full books check is
 * left to its own screen (it re-reads the whole ledger).
 */
export async function financeChecks({ viewer, clock, locationId }: DashboardScope): Promise<FinanceChecks> {
  const wholeBusiness = viewer.scope.locationIds === null;
  const since = new Date(clock.now.getTime() - DRAWER_LOOKBACK_DAYS * 24 * 60 * 60 * 1000);
  const branch = branchCondition(viewer.scope, locationId, registerSessions.locationId);
  const [lastClosed, firstJournal, failedPostings, drawersOff, drawersWaiting] = await Promise.all([
    wholeBusiness ? latestClosedPeriod() : null,
    // Never closed: only the months the books have lines in wait.
    wholeBusiness
      ? db
          .select({ day: journals.day })
          .from(journals)
          .orderBy(asc(journals.day))
          .limit(1)
          .then(([row]) => row ?? null)
      : null,
    wholeBusiness ? db.$count(accountingRecoveries) : null,
    closedDrawers({ branch, offSince: since }),
    closedDrawers({ branch, waitingApproval: true }),
  ]);
  return {
    monthsToClose: wholeBusiness
      ? closableMonths(clock.now, clock.timezone, lastClosed?.label ?? null)
          .filter((month) => lastClosed !== null || (firstJournal?.day !== undefined && month >= firstJournal.day.slice(0, 7)))
          .reverse()
      : null,
    lastClosed: lastClosed?.label ?? null,
    failedPostings,
    drawersOff,
    drawersWaiting,
  };
}
