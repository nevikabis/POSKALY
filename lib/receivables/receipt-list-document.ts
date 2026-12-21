import { safeFilename, type ReportDocument } from "@/lib/exports/report-document";
import type { DocumentContext } from "@/lib/accounting/statements/statement-documents";
import { textOf } from "@/lib/accounting/statements/statement-text";
import type { CustomerReceiptListRow } from "@/lib/receivables/customer-receipts";

/**
 * Money review, C2 item 5: Accounting → Customer receipts as a file — the
 * list as filtered on the screen (search, status, branch, advance, customer,
 * dates; the viewer's branches), every row up to the export limit, newest
 * first, in the screen's words. Pure: the route passes the reader's
 * translator (statement-request.ts), as the journal list's export does.
 */

const METHOD_FALLBACK: Record<string, string> = { cash: "Cash", card: "Card", bank: "Bank transfer", manual: "Other" };

export function receiptListDocument(items: ReadonlyArray<CustomerReceiptListRow & { day: string }>, ctx: DocumentContext, currency: string, period: string | null): ReportDocument {
  const { t } = ctx;
  const status = (value: CustomerReceiptListRow["status"]) =>
    value === "reversed" ? t("receivables.status.reversed", "Reversed") : t("receivables.status.posted", "Received");
  return {
    title: t("receivables.receipts.title", "Customer receipts"),
    business: ctx.businessName,
    meta: [
      ...(period ? [{ label: textOf(t, "accounting.statements.period"), value: period }] : []),
      { label: textOf(t, "accounting.statements.branch"), value: ctx.branchName || textOf(t, "accounting.statements.allBranches") },
      { label: textOf(t, "accounting.statements.currency"), value: currency },
    ],
    currency,
    locale: ctx.locale,
    direction: ctx.direction,
    sections: [
      {
        columns: [
          { key: "number", label: t("receivables.receipts.number", "Number") },
          { key: "date", label: t("receivables.receipts.date", "Date"), kind: "day" },
          { key: "customer", label: t("receivables.receipts.customer", "Customer") },
          { key: "branch", label: t("receivables.receipts.branch", "Branch") },
          { key: "method", label: t("receivables.receipts.method", "Method") },
          { key: "account", label: t("receivables.receipts.account", "Account") },
          { key: "amount", label: t("receivables.receipts.amount", "Amount"), kind: "money" },
          { key: "allocated", label: t("receivables.receipts.applied", "Applied"), kind: "money" },
          { key: "advance", label: t("receivables.receipts.advanceLeft", "Advance left"), kind: "money" },
          { key: "status", label: t("receivables.receipts.status", "Status") },
          { key: "reference", label: t("receivables.form.reference", "Reference") },
        ],
        rows: items.map((row) => ({
          cells: {
            number: row.number,
            date: row.day,
            customer: row.customer.name,
            branch: row.location.name,
            method: t(`receivables.methods.${row.method}`, METHOD_FALLBACK[row.method] ?? row.method),
            account: [row.account.code, row.account.name].filter(Boolean).join(" "),
            amount: row.amount,
            allocated: row.allocatedAmount,
            // A reversed receipt holds no advance any more.
            advance: row.status === "posted" ? row.unallocatedAmount : 0,
            status: status(row.status),
            reference: row.reference ?? "",
          },
        })),
      },
    ],
    footer: textOf(t, "accounting.statements.generatedAt", { when: ctx.generatedAt }),
    filename: safeFilename("customer-receipts"),
  };
}
