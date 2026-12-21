/**
 * CSV, for the one thing finance data has to do that no screen can: leave.
 *
 * An accountant works in a spreadsheet, and a figure they cannot open is a
 * figure they will re-key by hand — which is where the errors come from. So
 * this exists even though every number is already on a page.
 *
 * The quoting rule is the whole file: a description containing a comma, a
 * quote or a newline must survive the round trip, and money must arrive as a
 * number rather than as a currency-formatted string a spreadsheet reads as
 * text.
 *
 * G3: main-app's writer, plus the report document (report-document.ts) as
 * rows, and text a spreadsheet would run as a formula (`=…`, `+…`, `-…`,
 * `@…`: an account or customer name is typed by people) kept as text.
 * main-app's statement rows for other sellers' payouts stayed behind.
 */

import {
  EXPORT_MAX_ROWS,
  type ExportCell,
  type ExportColumn,
  type ReportDocument,
} from "@/lib/exports/report-document";

/** Text a spreadsheet would read as a formula, led by a quote so it stays text. */
function neutralize(text: string): string {
  return /^[=+\-@\t\r]/.test(text) ? `'${text}` : text;
}

/** RFC 4180 quoting: double the quotes, wrap anything that could break a row. */
function cell(value: unknown): string {
  if (value === null || value === undefined) return "";
  if (typeof value === "number") return Number.isFinite(value) ? String(value) : "";
  const text = value instanceof Date ? value.toISOString() : neutralize(String(value));
  if (/[",\n\r]/.test(text)) return `"${text.replace(/"/g, '""')}"`;
  return text;
}

export function buildCsv(
  headers: string[],
  rows: Array<Array<unknown>>,
): string {
  return [headers, ...rows].map((row) => row.map(cell).join(",")).join("\n");
}

function cellFor(column: ExportColumn, value: ExportCell, depth = 0, indented = false): unknown {
  if (value === null || value === undefined || value === "") return "";
  if (column.kind === "money" || column.kind === "number" || column.kind === "percent") return value;
  // An account under its parent keeps its place in the tree.
  // Guarded before the indent, which would otherwise hide a leading "=" from the guard.
  return indented && depth > 0 ? `${"  ".repeat(depth)}${neutralize(String(value))}` : value;
}

/**
 * A report document as one CSV: what it covers first (title, business,
 * each meta line), then each section with its own header row, a blank line
 * between them. Money is a plain number in the document's currency, named
 * in the meta rows. Past `maxRows` the file says where it stopped.
 */
export function csvFromDocument(doc: ReportDocument, maxRows = EXPORT_MAX_ROWS): string {
  const lines: string[] = [];
  const push = (row: Array<unknown>) => lines.push(row.map(cell).join(","));
  push([doc.title]);
  if (doc.business) push([doc.business]);
  for (const meta of doc.meta) push([meta.label, meta.value]);
  let written = 0;
  let total = 0;
  for (const section of doc.sections) total += section.rows.length;
  for (const section of doc.sections) {
    lines.push("");
    if (section.title) push([section.title]);
    push(section.columns.map((column) => column.label));
    for (const row of section.rows) {
      if (written >= maxRows) break;
      written += 1;
      if (row.style === "note") {
        push([row.cells[section.columns[0]!.key] ?? ""]);
        continue;
      }
      const indentKey = section.indentKey ?? section.columns[0]!.key;
      push(section.columns.map((column) => cellFor(column, row.cells[column.key] ?? null, row.depth ?? 0, column.key === indentKey)));
    }
    if (section.note) push([section.note]);
  }
  if (total > written) {
    lines.push("");
    push([`TRUNCATED: ${written} of ${total} rows exported. Narrow the period to export the rest.`]);
  }
  if (doc.footer) {
    lines.push("");
    push([doc.footer]);
  }
  return lines.join("\n");
}

/**
 * A download response.
 *
 * A byte-order mark first: without it, Excel reads a UTF-8 file as
 * Latin-1 and turns every non-ASCII name into mojibake — which is most of
 * them, on a product sold worldwide.
 */
export function csvResponse(filename: string, body: string): Response {
  return new Response(`\uFEFF${body}`, {
    headers: {
      "Content-Type": "text/csv; charset=utf-8",
      "Content-Disposition": `attachment; filename="${filename}"`,
      // Financial data must not sit in a shared cache.
      "Cache-Control": "no-store",
    },
  });
}
