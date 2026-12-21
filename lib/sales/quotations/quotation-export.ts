import "server-only";

import type { DocumentContext } from "@/lib/accounting/statements/statement-documents";
import { csvLine } from "@/lib/catalog/csv";
import { listDocument, rowCurrency, type ListFile } from "@/lib/exports/list-document";
import type { ReportDocument } from "@/lib/exports/report-document";
import type { QuotationListStatus } from "./quotation-types";
import {
  quotationListContext,
  quotationListFilter,
  quotationListOrder,
  quotationListRow,
  selectQuotationRows,
  type QuotationListQuery,
  type QuotationListRow,
  type QuotationViewer,
} from "./quotations";

/**
 * The quotation list as files (docs/QUOTATION_PLAN.md §4.3, §4.7): the data
 * file (CSV), one row per quotation, and the list as the other lists print
 * it (lib/exports/list-document.ts), both for the list's filters at the
 * viewer's branches and in the list's order.
 */

export const QUOTATION_EXPORT_MAX_ROWS = 100_000;

/** Rows read per query: the file is built a page at a time. */
const PAGE = 5_000;

export const QUOTATION_EXPORT_HEADERS = [
  "Quotation",
  "Revision",
  "Issued",
  "Valid Until",
  "Status",
  "Customer",
  "Phone",
  "Email",
  "Branch",
  "Salesperson",
  "Currency",
  "Subtotal",
  "Discount",
  "Tax",
  "Total",
  "Lines",
  "Sale",
  "Created",
] as const;

export function quotationExportRow(row: QuotationListRow): Array<string | number> {
  return [
    row.number,
    row.revision,
    row.issuedOn,
    row.validUntil,
    row.listStatus,
    row.customer.name,
    row.customer.phone ?? "",
    row.customer.email ?? "",
    row.location.name,
    row.salesperson?.name ?? "",
    row.currency,
    row.subtotal,
    row.discountTotal,
    row.taxTotal,
    row.total,
    row.lines,
    row.convertedSale?.number ?? "",
    row.createdAt.slice(0, 10),
  ];
}

/** The rows for the list's filters, a page at a time, up to `max`. */
export async function quotationExportRows(
  query: Pick<QuotationListQuery, "status" | "search" | "location" | "customerId" | "date" | "sortBy" | "sortOrder">,
  viewer: QuotationViewer,
  max = QUOTATION_EXPORT_MAX_ROWS,
): Promise<{ rows: QuotationListRow[]; truncated: boolean }> {
  const context = await quotationListContext();
  const where = quotationListFilter(query, viewer, context);
  const rows: QuotationListRow[] = [];
  let truncated = false;
  for (let offset = 0; !truncated; offset += PAGE) {
    const page = await selectQuotationRows()
      .where(where)
      .orderBy(...quotationListOrder(query))
      .limit(Math.min(PAGE, max + 1 - offset))
      .offset(offset);
    for (const row of page) {
      if (rows.length === max) {
        truncated = true;
        break;
      }
      rows.push(quotationListRow(row, context.today));
    }
    if (page.length < PAGE) break;
  }
  return { rows, truncated };
}

export async function buildQuotationExport(
  query: Pick<QuotationListQuery, "status" | "search" | "location" | "customerId" | "date" | "sortBy" | "sortOrder">,
  viewer: QuotationViewer,
): Promise<{ lines: string[]; count: number; truncated: boolean }> {
  const { rows, truncated } = await quotationExportRows(query, viewer);
  return { lines: [csvLine(QUOTATION_EXPORT_HEADERS), ...rows.map((row) => csvLine(quotationExportRow(row)))], count: rows.length, truncated };
}

const STATUS_FALLBACK: Record<QuotationListStatus, string> = {
  draft: "Draft",
  sent: "Sent",
  accepted: "Accepted",
  declined: "Declined",
  converted: "Converted",
  cancelled: "Cancelled",
  expired: "Expired",
};

export function quotationListDocument(file: ListFile<QuotationListRow>, ctx: DocumentContext): ReportDocument {
  const { t } = ctx;
  return listDocument(
    ctx,
    { title: t("quotations.api.export.title", "Quotations"), filename: "quotations", currency: file.currency, period: file.period },
    [
      { key: "number", label: t("quotations.api.export.number", "Quotation") },
      { key: "issued", label: t("quotations.api.export.issued", "Issued"), kind: "day" },
      { key: "customer", label: t("quotations.api.export.customer", "Customer") },
      { key: "branch", label: t("quotations.api.export.branch", "Branch") },
      { key: "salesperson", label: t("quotations.api.export.salesperson", "Salesperson") },
      { key: "validUntil", label: t("quotations.api.export.validUntil", "Valid until"), kind: "day" },
      { key: "status", label: t("quotations.api.export.status", "Status") },
      { key: "sale", label: t("quotations.api.export.sale", "Sale") },
      { key: "total", label: t("quotations.api.export.total", "Total"), kind: "money" },
    ],
    file.rows.map((row) => ({
      cells: {
        number: row.revision > 1 ? `${row.number} · ${t("quotations.api.export.revision", "Rev")} ${row.revision}` : row.number,
        issued: row.issuedOn,
        customer: row.customer.name,
        branch: row.location.name,
        salesperson: row.salesperson?.name ?? "",
        validUntil: row.validUntil,
        status: t(`quotations.api.status.${row.listStatus}`, STATUS_FALLBACK[row.listStatus]),
        sale: row.convertedSale?.number ?? "",
        total: row.total,
      },
      ...rowCurrency(row, file.currency),
    })),
  );
}
