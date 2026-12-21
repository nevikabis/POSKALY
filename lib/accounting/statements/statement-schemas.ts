import * as z from "zod";
import { AS_OF_PRESETS, STATEMENT_PRESETS, STATEMENT_VIEWS } from "@/lib/accounting/statements/statement-period";

/**
 * The statements' query strings, shared by the routes and the pages (a
 * pasted URL shows what the file would hold). `format` picks the answer:
 * JSON (the API), or the CSV / PDF file of the same figures. Client-safe.
 */

const recordId = z.string().regex(/^[0-9a-f]{24}$/i, "Not a valid id");
const day = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, "Choose a date");
const flag = z
  .enum(["1", "0", "true", "false"])
  .optional()
  .transform((value) => value === "1" || value === "true");

export const STATEMENT_FORMATS = ["json", "csv", "pdf"] as const;
export type StatementFormat = (typeof STATEMENT_FORMATS)[number];

const common = {
  location: recordId.optional(),
  format: z.enum(STATEMENT_FORMATS).default("json"),
  /** The language the file is written in (the screen's); else the locale cookie's. */
  locale: z.string().trim().max(10).optional(),
};

const periodFields = {
  period: z.enum(STATEMENT_PRESETS).optional(),
  from: day.optional(),
  to: day.optional(),
};

/** The columns (statement-columns.ts): a statement reads a view it does not offer as its total. */
const view = z.enum(STATEMENT_VIEWS).optional();

export const PeriodStatementQuerySchema = z.object({ ...periodFields, ...common });

export const ProfitAndLossQuerySchema = z.object({ ...periodFields, ...common, view, byLocation: flag });

export const BalanceSheetQuerySchema = z.object({
  asOf: day.optional(),
  preset: z.enum(AS_OF_PRESETS).optional(),
  ...common,
  view,
});

export const CashBookQuerySchema = z.object({
  ...periodFields,
  ...common,
  account: recordId.optional(),
  page: z.coerce.number().int().min(1).default(1),
  limit: z.coerce.number().int().min(1).max(500).default(100),
});

export const ExpenseReportQuerySchema = z.object({ ...periodFields, ...common, view, costOfSales: flag });

export const CashFlowQuerySchema = z.object({ ...periodFields, ...common, view });

export const ChangesInEquityQuerySchema = CashFlowQuerySchema;

export const TaxReportQuerySchema = PeriodStatementQuerySchema;

export const ReliabilityQuerySchema = z.object({
  /** Check the documents (slow on a long history); without it only the cheap checks run. */
  documents: flag,
  /** Seconds the document check may take before it stops and says so. */
  budget: z.coerce.number().int().min(1).max(300).default(25),
});

/** "Post now": a recovery row by its key, or a document's missing journals by its reconcile kind and id. */
export const RecoveryRetrySchema = z.union([
  z.object({ key: z.string().trim().min(1).max(300) }),
  z.object({ kind: z.string().trim().regex(/^[a-z_]{1,60}$/), sourceId: z.string().trim().min(1).max(240) }),
]);

const fileFormat = z.enum(["csv", "pdf"]).default("csv");

/** G2's aging as a file: one branch, one party, or everyone. */
export const AgingExportQuerySchema = z.object({
  location: recordId.optional(),
  party: recordId.optional(),
  format: fileFormat,
  locale: z.string().trim().max(10).optional(),
});

/** G2's customer or supplier statement as a file, for business days (none: from the first document). */
export const PartyStatementExportQuerySchema = z.object({
  from: day.optional(),
  to: day.optional(),
  format: fileFormat,
  locale: z.string().trim().max(10).optional(),
});
