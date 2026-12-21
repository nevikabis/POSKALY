import { safeFilename, type ReportDocument } from "@/lib/exports/report-document";
import { formatDay } from "@/lib/exports/report-html";
import type { DocumentContext } from "@/lib/accounting/statements/statement-documents";
import { accountLabel, textOf } from "@/lib/accounting/statements/statement-text";
import { defaultExpenseCategoryOf } from "@/lib/expenses/expense-category-defaults";
import type { AccountLabel } from "@/lib/accounting/money-docs";
import type { ExpenseListRow, ExpenseListTab } from "@/lib/expenses/expenses";

/**
 * Accounting → Expenses as a file (Money review gap 3): the list exactly as
 * filtered on the screen (its tab, search, category, branch and days, in
 * the viewer's branches), one line per expense, every page of it. Pure, as
 * the books' other files (ledger-documents.ts): the route passes the
 * reader's translator.
 */

export interface ExpenseListFile {
  rows: ExpenseListRow[];
  /** Σ of the active expenses the filter matches (the screen's total). */
  sum: number;
  currency: string;
  view: ExpenseListTab;
  days: { from: string; to: string } | null;
  search: string | null;
}

const TAB_FALLBACK: Record<ExpenseListTab, string> = { all: "All", unpaid: "Not paid yet", templates: "Repeating", void: "Void" };

/** A category as the screen names it: a system account or a default the business has not renamed reads translated. */
function categoryName(t: DocumentContext["t"], category: AccountLabel): string {
  if (category.systemKey) return accountLabel(t, category);
  const entry = defaultExpenseCategoryOf({ name: category.name });
  return entry ? t(`expenses.categories.${entry.key}`, entry.name) : category.name;
}

export function expenseListDocument(file: ExpenseListFile, ctx: DocumentContext): ReportDocument {
  const { t } = ctx;
  const period = file.days
    ? `${formatDay(file.days.from, ctx.locale)} – ${formatDay(file.days.to, ctx.locale)}`
    : t("accounting.ledger.allTime", "All time");
  const status = (row: ExpenseListRow) =>
    row.status === "void" ? t("expenses.status.void", "Void") : row.unpaid ? t("expenses.notPaidYet", "Not paid yet") : t("expenses.status.paid", "Paid");
  return {
    title: t("expenses.title", "Expenses"),
    business: ctx.businessName,
    meta: [
      { label: t("expenses.export.list", "List"), value: t(`expenses.tabs.${file.view}`, TAB_FALLBACK[file.view]) },
      { label: textOf(t, "accounting.statements.period"), value: period },
      { label: textOf(t, "accounting.statements.branch"), value: ctx.branchName || textOf(t, "accounting.statements.allBranches") },
      ...(file.search ? [{ label: t("common.search", "Search"), value: file.search }] : []),
      { label: textOf(t, "accounting.statements.currency"), value: file.currency },
    ],
    currency: file.currency,
    locale: ctx.locale,
    direction: ctx.direction,
    sections: [
      {
        columns: [
          { key: "number", label: t("accounting.journals.number", "Number") },
          { key: "day", label: t("expenses.fields.date", "Date"), kind: "day" },
          { key: "branch", label: t("expenses.fields.branch", "Branch") },
          { key: "category", label: t("expenses.fields.category", "Category") },
          { key: "description", label: t("expenses.fields.description", "Description") },
          { key: "payee", label: t("expenses.fields.payee", "Paid to") },
          { key: "reference", label: t("expenses.fields.reference", "Invoice or reference number") },
          { key: "amount", label: t("expenses.fields.amount", "Amount"), kind: "money" },
          { key: "status", label: t("common.status", "Status") },
          { key: "paidFrom", label: t("expenses.fields.paidFrom", "Paid from") },
        ],
        rows: [
          ...file.rows.map((row) => ({
            cells: {
              number: row.number,
              day: row.day,
              branch: row.location?.name ?? t("expenses.headOfficeShort", "Head office"),
              category: categoryName(t, row.category),
              description: row.description,
              payee: row.payee,
              reference: row.reference,
              amount: row.amount,
              status: status(row),
              paidFrom: row.paidAccount ? [row.paidAccount.code, accountLabel(t, row.paidAccount)].filter(Boolean).join(" ") : null,
            },
          })),
          // The screen's total: the whole filter, voided ones left out unless the list is the void ones.
          { style: "total" as const, cells: { description: t("expenses.list.sum", "Total for this filter"), amount: file.sum } },
        ],
      },
    ],
    footer: textOf(t, "accounting.statements.generatedAt", { when: ctx.generatedAt }),
    filename: safeFilename(`expenses-${file.view}${file.days ? `-${file.days.from}-${file.days.to}` : ""}`),
  };
}
