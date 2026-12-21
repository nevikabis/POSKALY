import * as z from "zod";
import type { DocumentContext } from "@/lib/accounting/statements/statement-documents";
import { listDocument, rowCurrency, type ListFile } from "@/lib/exports/list-document";
import type { ReportDocument } from "@/lib/exports/report-document";
import type { RegisterSessionView } from "@/lib/pos/register-session-dto";
import type { ReturnRow, SaleRow } from "@/lib/sales/sale-read";

/**
 * The Sales lists as PDF files (2026-10-27): All sales, Returns and Register
 * sessions laid out as the other lists' files are (lib/exports/list-document.ts),
 * in the screen's columns and words. Their CSVs stay the detailed ones the
 * routes always wrote (sale-export.ts and its siblings). Pure.
 */

/** An export route's `format` (the CSV it always wrote, or the PDF) and the language a PDF is written in. */
export const saleFileQuery = {
  format: z.enum(["csv", "pdf"]).default("csv"),
  locale: z.string().trim().max(10).optional(),
};

/** The lists read 100 rows a page: a file reads page after page, up to `limit`. */
export async function everyPage<Row>(limit: number, read: (page: number) => Promise<{ rows: Row[]; total: number }>): Promise<Row[]> {
  const rows: Row[] = [];
  for (let page = 1; rows.length < limit; page += 1) {
    const { rows: pageRows, total } = await read(page);
    rows.push(...pageRows);
    if (pageRows.length === 0 || rows.length >= total) break;
  }
  return rows.slice(0, limit);
}

const SALE_STATUS_FALLBACK: Record<SaleRow["status"], string> = {
  completed: "Completed",
  voided: "Voided",
  partially_returned: "Partly returned",
  returned: "Returned",
};
const PAYMENT_FALLBACK: Record<SaleRow["paymentStatus"], string> = { paid: "Paid", partially_paid: "Partly paid", unpaid: "Unpaid" };

export function saleListDocument(file: ListFile<SaleRow>, ctx: DocumentContext): ReportDocument {
  const { t } = ctx;
  return listDocument(
    ctx,
    { title: t("sales.title", "Sales"), filename: "sales", currency: file.currency, period: file.period },
    [
      { key: "number", label: t("sales.columns.number", "Number") },
      { key: "date", label: t("sales.columns.date", "Date"), kind: "day" },
      { key: "customer", label: t("sales.columns.customer", "Customer") },
      { key: "branch", label: t("sales.columns.branch", "Branch") },
      { key: "where", label: t("sales.columns.where", "Where") },
      { key: "items", label: t("sales.columns.items", "Items"), kind: "number" },
      { key: "total", label: t("sales.columns.total", "Total"), kind: "money" },
      { key: "due", label: t("sales.columns.payment", "Payment") },
      { key: "status", label: t("common.status", "Status") },
    ],
    file.rows.map((row) => ({
      cells: {
        number: row.number,
        date: file.dayOf(row.soldAt),
        customer: row.customerName || t("sales.walkIn", "Walk-in"),
        branch: row.locationName,
        where:
          row.channel === "pos"
            ? [row.registerName, row.cashierName].filter(Boolean).join(" · ")
            : t(`sales.channel.${row.channel}`, row.channel === "backoffice" ? "Back office" : row.channel),
        items: row.lineCount,
        total: row.total,
        due: t(`sales.paymentStatus.${row.paymentStatus}`, PAYMENT_FALLBACK[row.paymentStatus]),
        status: t(`sales.status.${row.status}`, SALE_STATUS_FALLBACK[row.status]),
      },
      ...rowCurrency(row, file.currency),
    })),
  );
}

export function returnListDocument(file: ListFile<ReturnRow>, ctx: DocumentContext): ReportDocument {
  const { t } = ctx;
  const refund = (method: string) =>
    method === "exchange"
      ? t("sales.returns.exchange", "Exchange")
      : method === "store_credit"
        ? t("sales.returns.storeCredit", "Store credit")
        : t(`pos.tenders.${method}`, method);
  return listDocument(
    ctx,
    { title: t("sales.returns.title", "Returns"), filename: "sale-returns", currency: file.currency, period: file.period },
    [
      { key: "number", label: t("sales.columns.number", "Number") },
      { key: "date", label: t("sales.columns.date", "Date"), kind: "day" },
      { key: "sale", label: t("sales.returns.sale", "Sale") },
      { key: "customer", label: t("sales.columns.customer", "Customer") },
      { key: "branch", label: t("sales.columns.branch", "Branch") },
      { key: "cashier", label: t("sales.columns.cashier", "Cashier") },
      { key: "items", label: t("sales.columns.items", "Items"), kind: "number" },
      { key: "method", label: t("sales.returns.filters.method", "Refund method") },
      { key: "refund", label: t("sales.returns.refund", "Refund"), kind: "money" },
    ],
    file.rows.map((row) => ({
      cells: {
        number: row.number,
        date: file.dayOf(row.returnedAt),
        sale: row.saleNumber,
        customer: row.customerName || t("sales.walkIn", "Walk-in"),
        branch: row.locationName ?? "",
        cashier: row.cashierName ?? "",
        items: row.lines.reduce((total, line) => total + (Number(line.qty) || 0), 0),
        method: refund(row.refund.method),
        refund: row.refund.amount,
      },
      ...rowCurrency(row, file.currency),
    })),
  );
}

export function registerSessionListDocument(file: ListFile<RegisterSessionView>, ctx: DocumentContext): ReportDocument {
  const { t } = ctx;
  return listDocument(
    ctx,
    { title: t("sales.sessions.title", "Register sessions"), filename: "register-sessions", currency: file.currency, period: file.period },
    [
      { key: "number", label: t("sales.sessions.columns.number", "Session") },
      { key: "register", label: t("sales.sessions.columns.register", "Register") },
      { key: "branch", label: t("sales.sessions.columns.branch", "Branch") },
      { key: "opened", label: t("sales.sessions.columns.opened", "Opened"), kind: "day" },
      { key: "openedBy", label: t("sales.sessions.filters.openedBy", "Opened by") },
      { key: "closed", label: t("sales.sessions.columns.closed", "Closed"), kind: "day" },
      { key: "sales", label: t("sales.sessions.columns.sales", "Sales"), kind: "number" },
      { key: "expected", label: t("sales.sessions.columns.expectedCash", "Expected cash"), kind: "money" },
      { key: "variance", label: t("sales.sessions.columns.variance", "Over / short"), kind: "money" },
      { key: "status", label: t("common.status", "Status") },
    ],
    file.rows.map((row) => ({
      cells: {
        number: row.number,
        register: row.registerName,
        branch: row.locationName,
        opened: file.dayOf(row.openedAt),
        openedBy: row.openedBy ?? "",
        closed: row.closedAt ? file.dayOf(row.closedAt) : null,
        sales: row.closing?.salesCount ?? row.totals?.salesCount ?? 0,
        expected: row.closing?.expected.cash ?? row.totals?.expectedCash ?? row.openingFloat,
        variance: row.closing ? row.closing.totalVariance : null,
        status: t(`sales.sessions.${row.status}`, row.status === "open" ? "Open" : "Closed"),
      },
      ...rowCurrency(row, file.currency),
    })),
  );
}
