import { columnKey, type ImportMessage } from "@/lib/customers/customer-import-format";

/**
 * The opening dues file (owner, 2026-10-13): one row per customer, or per
 * supplier, and what they owed when the books started here — carried over
 * from the old system in one go instead of one dialog at a time.
 *
 * Shared by the import dialog, which reads the file in the browser, and by
 * the import route, which reads every row again on its own — so nothing here
 * reaches the database or a server-only module. Case, spaces, `_` and `-`
 * never matter in a header ("As of", "as_of" and "asOf" are one column).
 *
 * A row is matched to a party by its email, then its phone (a supplier's
 * code first), then by name only when one party has exactly that name. An
 * amount is a plain number (5000.50); a value that does not read is an error
 * for that row, never a guess.
 */

export type { ImportMessage };

export const OPENING_DUE_IMPORT_MAX_FILE_BYTES = 5 * 1024 * 1024;
export const OPENING_DUE_IMPORT_MAX_ROWS = 20_000;
/** Rows per request: each is a document with its journal, so fewer than a customer import's. */
export const OPENING_DUE_IMPORT_CHUNK_ROWS = 100;
export const OPENING_DUE_IMPORT_MAX_COLUMNS = 40;
export const OPENING_DUE_IMPORT_MAX_CELL_LENGTH = 1000;

export type OpeningDueImportParty = "customer" | "supplier";

export const OPENING_DUE_IMPORT_FIELDS = ["name", "code", "phone", "email", "amount", "day", "dueDay", "branch", "reference", "note"] as const;
export type OpeningDueImportField = (typeof OPENING_DUE_IMPORT_FIELDS)[number];

/** The template's columns, in the order the sample writes them. */
export function openingDueTemplateColumns(party: OpeningDueImportParty): ReadonlyArray<{ field: OpeningDueImportField; header: string }> {
  return [
    { field: "name", header: "Name" },
    ...(party === "supplier" ? [{ field: "code" as const, header: "Code" }] : []),
    { field: "phone", header: "Phone" },
    { field: "email", header: "Email" },
    { field: "amount", header: "Amount" },
    { field: "day", header: "As of" },
    { field: "dueDay", header: "Due date" },
    { field: "branch", header: "Branch" },
    { field: "reference", header: "Reference" },
    { field: "note", header: "Note" },
  ];
}

const FIELD_BY_KEY = new Map<string, OpeningDueImportField>([
  ...OPENING_DUE_IMPORT_FIELDS.map((field): [string, OpeningDueImportField] => [columnKey(field), field]),
  ...openingDueTemplateColumns("supplier").map(({ field, header }): [string, OpeningDueImportField] => [columnKey(header), field]),
  ["customer", "name"],
  ["customername", "name"],
  ["supplier", "name"],
  ["suppliername", "name"],
  ["fullname", "name"],
  ["party", "name"],
  ["suppliercode", "code"],
  ["mobile", "phone"],
  ["mobilephone", "phone"],
  ["phonenumber", "phone"],
  ["emailaddress", "email"],
  ["owed", "amount"],
  ["amountowed", "amount"],
  ["balance", "amount"],
  ["openingbalance", "amount"],
  ["openingdue", "amount"],
  ["due", "amount"],
  ["date", "day"],
  ["balancedate", "day"],
  ["openingdate", "day"],
  ["dueon", "dueDay"],
  ["location", "branch"],
  ["branchcode", "branch"],
  ["store", "branch"],
  ["ref", "reference"],
  ["invoice", "reference"],
  ["invoicenumber", "reference"],
  ["oldreference", "reference"],
  ["notes", "note"],
  ["memo", "note"],
]);

export interface OpeningDueColumnMap {
  /** The field each header column is read into, or null when it is not read. */
  columns: Array<OpeningDueImportField | null>;
  /** Headers nothing here knows. */
  unknown: string[];
}

export function mapOpeningDueHeaders(headers: readonly string[], party: OpeningDueImportParty): OpeningDueColumnMap {
  const columns: Array<OpeningDueImportField | null> = [];
  const unknown: string[] = [];
  for (const header of headers) {
    const key = columnKey(header);
    const found = key ? FIELD_BY_KEY.get(key) : undefined;
    // A customer has no code: the column is read as nothing rather than as a wrong key.
    const field = found === "code" && party === "customer" ? undefined : found;
    columns.push(field ?? null);
    if (!field && key) unknown.push(header.trim());
  }
  return { columns, unknown };
}

/** Whether the file can be imported at all (an Amount column, and a column to find the party by), plus file-wide warnings. */
export function checkOpeningDueHeaders(
  headers: readonly string[],
  party: OpeningDueImportParty,
): { ok: true; map: OpeningDueColumnMap; warnings: ImportMessage[] } | { ok: false; error: ImportMessage } {
  if (headers.length > OPENING_DUE_IMPORT_MAX_COLUMNS) {
    return { ok: false, error: { code: "file_too_many_columns", params: { max: OPENING_DUE_IMPORT_MAX_COLUMNS } } };
  }
  const map = mapOpeningDueHeaders(headers, party);
  if (!map.columns.includes("amount")) return { ok: false, error: { code: "file_no_amount_column", params: { headers: headers.slice(0, 4).join(", ") } } };
  const keys: OpeningDueImportField[] = party === "supplier" ? ["code", "name", "phone", "email"] : ["name", "phone", "email"];
  if (!keys.some((field) => map.columns.includes(field))) {
    return { ok: false, error: { code: party === "supplier" ? "file_no_supplier_column" : "file_no_customer_column", params: { headers: headers.slice(0, 4).join(", ") } } };
  }
  const warnings: ImportMessage[] = map.unknown.length ? [{ code: "file_columns_unknown", params: { columns: map.unknown.join(", ") } }] : [];
  return { ok: true, map, warnings };
}

export type OpeningDueCells = Partial<Record<OpeningDueImportField, string>>;

/** One row's cells by field. Two spellings of one field in a file: the first one filled in wins. */
export function readOpeningDueCells(map: OpeningDueColumnMap, cells: readonly string[]): OpeningDueCells {
  const values: OpeningDueCells = {};
  map.columns.forEach((field, index) => {
    if (!field) return;
    const value = String(cells[index] ?? "").trim().slice(0, OPENING_DUE_IMPORT_MAX_CELL_LENGTH);
    if (value && !values[field]) values[field] = value;
  });
  return values;
}

const DAY = /^\d{4}-\d{2}-\d{2}$/;
const PLAIN_AMOUNT = /^\d+(\.\d+)?$/;

export interface OpeningDueRowValue {
  name?: string;
  code?: string;
  phone?: string;
  email?: string;
  amount: number;
  day?: string;
  dueDay?: string;
  branch?: string;
  reference?: string;
  note?: string;
}

/**
 * What a row says, checked as far as it can be without the database: an
 * amount above zero written as a plain number, days as YYYY-MM-DD, something
 * to find the party by. Who the party is, the branch and whether the day is
 * in the future are the route's to judge.
 */
export function normalizeOpeningDueRow(
  cells: OpeningDueCells,
  party: OpeningDueImportParty,
): { ok: true; value: OpeningDueRowValue; warnings: ImportMessage[] } | { ok: false; error: ImportMessage } {
  const raw = (cells.amount ?? "").replace(/\s/g, "");
  if (!raw) return { ok: false, error: { code: "amount_missing" } };
  if (!PLAIN_AMOUNT.test(raw)) return { ok: false, error: { code: "amount_invalid", params: { value: cells.amount ?? "" } } };
  const amount = Number(raw);
  if (!(amount > 0) || amount > 1e12) return { ok: false, error: { code: "amount_invalid", params: { value: cells.amount ?? "" } } };
  if (cells.day && !DAY.test(cells.day)) return { ok: false, error: { code: "day_invalid", params: { value: cells.day } } };
  if (cells.dueDay && !DAY.test(cells.dueDay)) return { ok: false, error: { code: "due_day_invalid", params: { value: cells.dueDay } } };
  const code = party === "supplier" ? cells.code?.toUpperCase() : undefined;
  if (!cells.name && !cells.phone && !cells.email && !code) return { ok: false, error: { code: "no_party_key" } };
  const warnings: ImportMessage[] = [];
  const reference = cells.reference?.slice(0, 120);
  if (cells.reference && cells.reference.length > 120) warnings.push({ code: "reference_too_long", params: { max: 120 } });
  return {
    ok: true,
    value: {
      ...(cells.name ? { name: cells.name.slice(0, 200) } : {}),
      ...(code ? { code } : {}),
      ...(cells.phone ? { phone: cells.phone } : {}),
      ...(cells.email ? { email: cells.email } : {}),
      amount,
      ...(cells.day ? { day: cells.day } : {}),
      ...(cells.dueDay ? { dueDay: cells.dueDay } : {}),
      ...(cells.branch ? { branch: cells.branch } : {}),
      ...(reference ? { reference } : {}),
      ...(cells.note ? { note: cells.note.slice(0, 1000) } : {}),
    },
    warnings,
  };
}

/** The sample file's rows: the template's header and two made-up parties. */
export function openingDueSampleRows(party: OpeningDueImportParty): string[][] {
  const columns = openingDueTemplateColumns(party);
  const rows: Array<Partial<Record<OpeningDueImportField, string>>> =
    party === "customer"
      ? [
          { name: "Customer A", phone: "+8801700000001", amount: "1250.50", day: "2026-01-01", reference: "OLD-1001", note: "From the old ledger" },
          { name: "Customer B", email: "customer.b@example.com", amount: "300", day: "2026-01-01", branch: "MAIN" },
        ]
      : [
          { name: "Supplier A", code: "SUP-A", amount: "5400", day: "2026-01-01", dueDay: "2026-01-31", reference: "INV-77" },
          { name: "Supplier B", phone: "+8801800000002", amount: "800.75", day: "2026-01-01" },
        ];
  return [columns.map((column) => column.header), ...rows.map((row) => columns.map((column) => row[column.field] ?? ""))];
}
