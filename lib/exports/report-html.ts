import { formatCurrency } from "@/lib/intl/money";
import type { ExportCell, ExportColumn, ExportRow, ReportDocument } from "@/lib/exports/report-document";

/**
 * A report document as one printable HTML page: what the PDF renderer
 * (pdf.ts) hands headless Chrome. Pure, so a test can read the page a PDF
 * would show.
 *
 * Everything that came from people (account names, customers, memos) is
 * escaped, and the page loads nothing: a Content-Security-Policy refuses
 * every request and script, so a name typed as markup prints as text and a
 * file cannot reach the network. Fonts are the server's own: the stack
 * names the families that cover the 18 languages (Bangla, Arabic, Hindi,
 * Chinese, Japanese) on Linux, Windows and macOS.
 */

const FONT_STACK = [
  "system-ui",
  "-apple-system",
  '"Segoe UI"',
  '"Noto Sans"',
  '"Noto Sans Bengali"',
  '"Nirmala UI"',
  '"Noto Sans Devanagari"',
  '"Noto Naskh Arabic"',
  '"Noto Sans Arabic"',
  '"Segoe UI Arabic"',
  '"Noto Sans CJK SC"',
  '"Microsoft YaHei"',
  '"Noto Sans CJK JP"',
  '"Yu Gothic"',
  "Arial",
  "sans-serif",
].join(", ");

export function escapeHtml(value: unknown): string {
  return String(value ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

/** Numbers and days formatted in the document's locale (Latin digits, as the screens print them). */
export function formatCell(column: ExportColumn, value: ExportCell, doc: Pick<ReportDocument, "currency" | "locale">): string {
  if (value === null || value === undefined || value === "") return "";
  if (typeof value === "number") {
    if (!Number.isFinite(value)) return "";
    if (column.kind === "money") {
      const text = formatCurrency(Math.abs(value), doc.currency);
      // An accountant's negative: in brackets, as the screens show it.
      return value < 0 ? `(${text})` : text;
    }
    if (column.kind === "percent") return `${formatNumber(value, doc.locale, 2)}%`;
    return formatNumber(value, doc.locale);
  }
  if (column.kind === "day" && /^\d{4}-\d{2}-\d{2}$/.test(value)) return formatDay(value, doc.locale);
  return value;
}

function formatNumber(value: number, locale: string, digits?: number): string {
  try {
    return new Intl.NumberFormat(`${locale}-u-nu-latn`, digits === undefined ? undefined : { minimumFractionDigits: digits, maximumFractionDigits: digits }).format(value);
  } catch {
    return String(value);
  }
}

/** "2026-10-12" as the locale writes a date (the day itself, never shifted by a timezone). */
export function formatDay(day: string, locale: string): string {
  try {
    return new Intl.DateTimeFormat(`${locale}-u-nu-latn`, { dateStyle: "medium", timeZone: "UTC" }).format(new Date(`${day}T00:00:00.000Z`));
  } catch {
    return day;
  }
}

/** "2026-10" as the locale names the month ("October 2026"). */
export function formatMonth(month: string, locale: string): string {
  try {
    return new Intl.DateTimeFormat(`${locale}-u-nu-latn`, { month: "long", year: "numeric", timeZone: "UTC" }).format(new Date(`${month}-01T00:00:00.000Z`));
  } catch {
    return month;
  }
}

const isNumeric = (column: ExportColumn) => column.kind === "money" || column.kind === "number" || column.kind === "percent";

function rowHtml(row: ExportRow, columns: ExportColumn[], doc: ReportDocument, indentKey: string): string {
  if (row.style === "note") {
    return `<tr class="note"><td colspan="${columns.length}">${escapeHtml(row.cells[columns[0]!.key] ?? "")}</td></tr>`;
  }
  const cells = columns
    .map((column) => {
      const text = escapeHtml(formatCell(column, row.cells[column.key] ?? null, row.currency ? { currency: row.currency, locale: doc.locale } : doc));
      const indent = column.key === indentKey && row.depth ? ` style="padding-inline-start:${6 + row.depth * 14}px"` : "";
      return `<td class="${isNumeric(column) ? "num" : "text"}"${indent}>${text}</td>`;
    })
    .join("");
  return `<tr${row.style ? ` class="${row.style}"` : ""}>${cells}</tr>`;
}

/**
 * `landscape` turns the page itself: Chrome's PDF is turned by its print
 * call, the reader's own browser (the print fallback) only by the page.
 */
export function reportHtml(doc: ReportDocument, { landscape = false }: { landscape?: boolean } = {}): string {
  const direction = doc.direction === "rtl" ? "rtl" : "ltr";
  const meta = doc.meta
    .map((entry) => `<div class="meta-row"><span class="meta-label">${escapeHtml(entry.label)}</span><span class="meta-value">${escapeHtml(entry.value)}</span></div>`)
    .join("");
  const sections = doc.sections
    .map((section) => {
      const head = section.columns.map((column) => `<th class="${isNumeric(column) ? "num" : "text"}">${escapeHtml(column.label)}</th>`).join("");
      const body = section.rows.map((row) => rowHtml(row, section.columns, doc, section.indentKey ?? section.columns[0]!.key)).join("");
      return [
        `<section>`,
        section.title ? `<h2>${escapeHtml(section.title)}</h2>` : "",
        `<table><thead><tr>${head}</tr></thead><tbody>${body}</tbody></table>`,
        section.note ? `<p class="section-note">${escapeHtml(section.note)}</p>` : "",
        `</section>`,
      ].join("");
    })
    .join("");
  return `<!doctype html>
<html lang="${escapeHtml(doc.locale)}" dir="${direction}">
<head>
<meta charset="utf-8">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'; img-src data:; font-src data:">
<title>${escapeHtml(doc.title)}</title>
<style>
@page { size: A4${landscape ? " landscape" : ""}; margin: 16mm 14mm 18mm 14mm; }
* { box-sizing: border-box; }
html, body { margin: 0; padding: 0; }
body { font-family: ${FONT_STACK}; font-size: 9.5pt; color: #1f2933; line-height: 1.35; -webkit-print-color-adjust: exact; print-color-adjust: exact; }
header { border-bottom: 1.5px solid #1f2933; padding-bottom: 8px; margin-bottom: 12px; }
.business { font-size: 10pt; color: #52606d; margin: 0 0 2px; }
h1 { font-size: 16pt; margin: 0 0 6px; font-weight: 700; }
.meta-row { display: flex; gap: 8px; font-size: 9pt; }
.meta-label { color: #52606d; min-width: 90px; }
.meta-value { font-weight: 600; }
section { margin-top: 14px; }
h2 { font-size: 11pt; margin: 0 0 6px; font-weight: 700; break-after: avoid; }
table { width: 100%; border-collapse: collapse; }
thead { display: table-header-group; }
tr { break-inside: avoid; }
th { font-size: 8pt; text-transform: uppercase; letter-spacing: 0.02em; color: #52606d; font-weight: 600; border-bottom: 1px solid #9aa5b1; padding: 4px 6px; }
td { padding: 3.5px 6px; border-bottom: 0.5px solid #e4e7eb; vertical-align: top; }
.text { text-align: start; }
.num { text-align: end; white-space: nowrap; font-variant-numeric: tabular-nums; }
tr.heading td { font-weight: 700; background: #f5f7fa; border-bottom: 1px solid #cbd2d9; }
tr.subtotal td { font-weight: 600; border-top: 1px solid #9aa5b1; }
tr.total td { font-weight: 700; border-top: 1.5px solid #1f2933; border-bottom: 1.5px double #1f2933; }
tr.note td { color: #52606d; font-style: italic; }
.section-note { font-size: 8.5pt; color: #52606d; margin: 4px 0 0; }
footer { margin-top: 18px; font-size: 8pt; color: #7b8794; }
</style>
</head>
<body>
<header>${doc.business ? `<p class="business">${escapeHtml(doc.business)}</p>` : ""}<h1>${escapeHtml(doc.title)}</h1>${meta}</header>
${sections}
${doc.footer ? `<footer>${escapeHtml(doc.footer)}</footer>` : ""}
</body>
</html>`;
}
