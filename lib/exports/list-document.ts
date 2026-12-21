import * as z from "zod";
import { safeFilename, type ExportColumn, type ExportRow, type ReportDocument } from "@/lib/exports/report-document";
import type { DocumentContext } from "@/lib/accounting/statements/statement-documents";
import { textOf } from "@/lib/accounting/statements/statement-text";

/**
 * A list screen as a file (2026-10-27): the rows the list's filters pick,
 * every one up to the export limit, in the list's order and the screen's
 * words, under the same heading the journals and customer receipts print
 * (the period, the branch, the currency). Pure: the route hands over the
 * rows, the business's day of each instant and the reader's translator
 * (lib/exports/list-file.ts).
 */
export interface ListFile<Row> {
  rows: readonly Row[];
  /** The business's currency: a row in another one says so. */
  currency: string;
  /** An instant as the business's day ("2026-10-27"). */
  dayOf: (iso: string) => string;
  /** The Date filter's period as words, when one is set. */
  period: string | null;
}

export function listDocument(
  ctx: DocumentContext,
  file: { title: string; filename: string; currency: string; period: string | null },
  columns: ExportColumn[],
  rows: ExportRow[],
): ReportDocument {
  const { t } = ctx;
  return {
    title: file.title,
    business: ctx.businessName,
    meta: [
      ...(file.period ? [{ label: textOf(t, "accounting.statements.period"), value: file.period }] : []),
      { label: textOf(t, "accounting.statements.branch"), value: ctx.branchName || textOf(t, "accounting.statements.allBranches") },
      { label: textOf(t, "accounting.statements.currency"), value: file.currency },
    ],
    currency: file.currency,
    locale: ctx.locale,
    direction: ctx.direction,
    sections: [{ columns, rows }],
    footer: textOf(t, "accounting.statements.generatedAt", { when: ctx.generatedAt }),
    filename: safeFilename(file.filename),
  };
}

/** A list route's `format` (json: the list itself; csv or pdf: its file) and the language a file is written in. */
export const listFileQuery = {
  format: z.enum(["json", "csv", "pdf"]).default("json"),
  locale: z.string().trim().max(10).optional(),
};

/** A row's money in its own currency, when that is not the document's. */
export const rowCurrency = (row: { currency?: string }, currency: string): { currency?: string } =>
  row.currency && row.currency !== currency ? { currency: row.currency } : {};
