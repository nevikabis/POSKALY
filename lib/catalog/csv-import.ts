import "server-only";

import { ApiError, ValidationError } from "@/lib/api/errors";
import { audit, type AuditContext } from "@/lib/audit";
import { parseCsv } from "@/lib/catalog/csv";
import { RecordValidationError } from "@/lib/catalog/db-helpers";
import { MAX_IMPORT_ROWS } from "@/lib/products/import-limits";

/**
 * What the category and brand imports share: reading the file into rows, the
 * cell readers, the answer a run gives, and its audit rows. The product file
 * has its own (lib/products/import-export.ts); these two files are flat and
 * small, and follow the same rules:
 * - **Blank = keep.** An empty cell means "no value": a new row takes the
 *   default and an existing one keeps what it has.
 * - **A value that does not parse is an error for that row**, never a silent
 *   default.
 * - Every write goes through the catalog service, so an imported row obeys
 *   exactly what the editor's save obeys.
 */

export type CatalogImportResult = {
  created: number;
  updated: number;
  failed: number;
  /** `row` is the spreadsheet row; 0 = the file itself. */
  errors: { row: number; message: string }[];
  warnings: string[];
};

export type Cells = Record<string, string>;

export type CatalogImportRecord = { row: number; cells: Cells };

export function importFileError(message: string): CatalogImportResult {
  return { created: 0, updated: 0, failed: 0, errors: [{ row: 0, message }], warnings: [] };
}

function columnKey(header: string) {
  return header.toLowerCase().replace(/[^a-z0-9]/g, "");
}

/**
 * The file's rows keyed by this import's own column names. Case, spaces, `_`
 * and `-` never matter ("Tax Group", "tax_group" and "taxGroup" are one
 * column). A file without one of `keyColumns` is refused with what to do.
 */
export function readCatalogCsv(
  csvText: string,
  spec: {
    /** "category", "brand": how the file's rows are named in messages. */
    noun: string;
    /** The columns an import reads. */
    columns: readonly string[];
    /** Columns an export writes and an import passes over. */
    exportOnly: readonly string[];
    /** Header spelling → column, for the names other systems use. */
    aliases?: Record<string, string>;
    /** A row needs one of these to say what it describes. */
    keyColumns: readonly string[];
  },
): { ok: true; records: CatalogImportRecord[]; warnings: string[] } | { ok: false; result: CatalogImportResult } {
  const { headers, records } = parseCsv(csvText);
  if (headers.length === 0) return { ok: false, result: importFileError("The file is empty.") };

  const columnByKey = new Map<string, string>([
    ...spec.columns.map((column): [string, string] => [columnKey(column), column]),
    ...Object.entries(spec.aliases ?? {}).map(([alias, column]): [string, string] => [columnKey(alias), column]),
  ]);
  const exportOnly = new Set(spec.exportOnly.map(columnKey));
  const columns = headers.map((header) => columnByKey.get(columnKey(header)));

  if (!columns.some((column) => column && spec.keyColumns.includes(column))) {
    return {
      ok: false,
      result: importFileError(
        `The first row must hold the column names from the sample file (${spec.keyColumns.join(", ")}, …). This file starts with: ${headers
          .slice(0, 4)
          .join(", ")}.`,
      ),
    };
  }
  if (records.length === 0) return { ok: false, result: importFileError(`The file has no ${spec.noun} rows.`) };
  if (records.length > MAX_IMPORT_ROWS) {
    return {
      ok: false,
      result: importFileError(
        `A file can hold at most ${MAX_IMPORT_ROWS} rows; this one has ${records.length}. Split it into smaller files.`,
      ),
    };
  }

  const ignored = headers.filter((header, index) => header && !columns[index] && !exportOnly.has(columnKey(header)));
  const warnings = ignored.length ? [`These columns were not recognised and were ignored: ${ignored.join(", ")}.`] : [];

  return {
    ok: true,
    warnings,
    records: records.map(({ row, values }) => {
      const cells: Cells = {};
      headers.forEach((header, index) => {
        const column = columns[index];
        const value = values[header] ?? "";
        // Two spellings of one column: a filled cell wins.
        if (column && (value || !(column in cells))) cells[column] = value;
      });
      return { row, cells };
    }),
  };
}

// --- Reading cells --------------------------------------------------------

export function cellText(cells: Cells, column: string): string | undefined {
  const value = cells[column]?.trim();
  return value ? value : undefined;
}

/** A whole number within the editor's own range. */
export function cellOrder(cells: Cells): number | undefined {
  const value = cellText(cells, "order");
  if (value === undefined) return undefined;
  if (!/^-?\d+$/.test(value)) throw new Error(`order must be a whole number such as 3 (got "${value}").`);
  const order = Number(value);
  if (order < -100000 || order > 100000) throw new Error("order must be between -100000 and 100000.");
  return order;
}

const ACTIVE_WORDS = new Set(["active", "true", "1", "yes", "y", "on"]);
const INACTIVE_WORDS = new Set(["inactive", "false", "0", "no", "n", "off"]);

/** `status`: active or inactive (the words a spreadsheet's true/false and yes/no also say). */
export function cellActive(cells: Cells): boolean | undefined {
  const value = cellText(cells, "status");
  if (value === undefined) return undefined;
  const word = value.toLowerCase();
  if (ACTIVE_WORDS.has(word)) return true;
  if (INACTIVE_WORDS.has(word)) return false;
  throw new Error(`status must be active or inactive (got "${value}").`);
}

/** A link to an image: http(s) or a path on this site, never javascript:, data: or a bare file name. */
export function cellImageUrl(cells: Cells, column: string): string | undefined {
  const value = cellText(cells, column);
  if (value === undefined) return undefined;
  if (!/^(https?:\/\/[^\s]+|\/(?!\/)[^\s]*)$/i.test(value)) {
    throw new Error(`${column}: "${value}" is not a link to an image. Use a public https:// URL.`);
  }
  return value;
}

export function cellJsonArray(cells: Cells, column: string): unknown[] | undefined {
  const value = cellText(cells, column);
  if (value === undefined) return undefined;
  let parsed: unknown;
  try {
    parsed = JSON.parse(value);
  } catch {
    throw new Error(`${column} must be valid JSON.`);
  }
  if (!Array.isArray(parsed)) throw new Error(`${column} must be a JSON array.`);
  return parsed;
}

// --- Errors ---------------------------------------------------------------

export function describeImportError(error: unknown): string {
  // The record's own rules (Mongoose's validators before): their messages name the field already.
  if (error instanceof RecordValidationError) return Object.values(error.errors).flat().join(" ");
  if (error instanceof ValidationError) {
    const messages = Object.entries(error.errors).flatMap(([field, list]) =>
      list.map((message) => (field === "_error" || field === "_root" ? message : `${field}: ${message}`)),
    );
    return messages.join(" ") || error.message;
  }
  if (error instanceof ApiError) return error.message;
  return error instanceof Error ? error.message : "Import failed.";
}

export function zodIssues(error: { issues: Array<{ path: PropertyKey[]; message: string }> }): string {
  return error.issues.map((issue) => `${issue.path.map(String).join(".") || "row"}: ${issue.message}`).join(" ");
}

export function sameName(a: string, b: string) {
  return a.trim().toLowerCase() === b.trim().toLowerCase();
}

// --- Audit ----------------------------------------------------------------

/**
 * One audit entry per import that changed the catalog — who ran it, which
 * file, and what it did. A file whose every row was refused changed nothing.
 */
export async function auditCatalogImport(
  context: AuditContext,
  resource: "category" | "brand",
  fileName: string,
  result: CatalogImportResult,
) {
  if (result.created === 0 && result.updated === 0) return;
  await audit(context, {
    action: "IMPORT",
    resource,
    changes: {
      summary: `Imported "${fileName}": ${result.created} created, ${result.updated} updated, ${result.failed} failed`,
    },
    metadata: { fileName, created: result.created, updated: result.updated, failed: result.failed },
  });
}

/** The export's audit row: the only trace a copy of the list was taken. */
export async function auditCatalogExport(
  context: AuditContext,
  resource: "category" | "brand",
  rowCount: number,
  filters: Record<string, unknown>,
) {
  await audit(context, {
    action: "EXPORT",
    resource,
    changes: { summary: `Exported ${rowCount} ${resource === "category" ? "categories" : "brands"}` },
    metadata: { rowCount, filters },
  });
}
