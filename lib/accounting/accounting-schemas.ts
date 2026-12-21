import * as z from "zod";
import { ACCOUNT_TYPES } from "@/lib/accounting/account-types";
import { JOURNAL_SOURCE_KINDS } from "@/lib/accounting/journal-sources";

/**
 * The accounting API's request shapes, shared by the routes and the pages'
 * server components (a pasted URL shows what the API would answer).
 * Client-safe (the manual journal form reads its line limit here).
 */

export const recordId = z.string().regex(/^[0-9a-f]{24}$/i, "Not a valid id");
const day = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, "Choose a date");
const month = z.string().regex(/^\d{4}-(0[1-9]|1[0-2])$/, "Choose a month");
const text = (max: number) => z.string().trim().max(max);
const page = z.coerce.number().int().min(1).default(1);
const amount = z.number().finite("Must be a number").min(0, "Cannot be negative").max(1e12);
/** A list or report as the screen's JSON, or as a file of what it shows (G12). */
const fileQuery = {
  format: z.enum(["json", "csv", "pdf"]).default("json"),
  /** The language a file is written in (the screen's); else the locale cookie's. */
  locale: z.string().trim().max(10).optional(),
};

/** Lines on one journal typed by hand. */
export const MAX_MANUAL_LINES = 100;

export const AccountCreateSchema = z.object({
  code: text(20).min(1, "Enter a code"),
  name: text(120).min(1, "Enter a name"),
  type: z.enum(ACCOUNT_TYPES),
  subtype: z.string().trim().min(1, "Choose what the account is for").max(40),
  parentId: recordId.nullish(),
  description: text(500).nullish(),
});

export const AccountUpdateSchema = z
  .object({
    code: text(20).min(1, "Enter a code"),
    name: text(120).min(1, "Enter a name"),
    type: z.enum(ACCOUNT_TYPES),
    subtype: z.string().trim().min(1).max(40),
    parentId: recordId.nullable(),
    description: text(500).nullable(),
    isActive: z.boolean(),
  })
  .partial();

export const JournalListQuerySchema = z.object({
  page,
  limit: z.coerce.number().int().min(1).max(100).default(25),
  search: text(60).optional(),
  source: z.enum([...JOURNAL_SOURCE_KINDS, "all"]).optional(),
  date: text(40).optional(),
  location: recordId.optional(),
  account: recordId.optional(),
  /** A clicked column header. */
  sortBy: z.enum(["number", "day"]).optional(),
  sortOrder: z.enum(["asc", "desc"]).optional(),
  ...fileQuery,
});

export const ManualJournalLineSchema = z.object({
  accountId: recordId,
  debit: amount.optional(),
  credit: amount.optional(),
  memo: text(500).nullish(),
  locationId: recordId.nullish(),
  // A customer or a supplier, whose ids the service checks; an employee's lines come only from the HR documents.
  partyType: z.enum(["customer", "supplier"]).nullish(),
  partyId: recordId.nullish(),
});

export const ManualJournalSchema = z.object({
  day,
  memo: text(500).min(1, "Say what the journal is for"),
  lines: z.array(ManualJournalLineSchema).min(2, "A journal needs at least two lines").max(MAX_MANUAL_LINES),
});

export const ReverseJournalSchema = z.object({ memo: text(500).nullish() });

export const LedgerQuerySchema = z.object({
  account: recordId,
  from: day.optional(),
  to: day.optional(),
  location: recordId.optional(),
  page,
  limit: z.coerce.number().int().min(1).max(200).default(50),
  ...fileQuery,
});

export const TrialBalanceQuerySchema = z.object({
  asOf: day.optional(),
  from: day.optional(),
  location: recordId.optional(),
  byLocation: z
    .enum(["1", "0", "true", "false"])
    .optional()
    .transform((value) => value === "1" || value === "true"),
  ...fileQuery,
});

export const ClosePeriodSchema = z.object({
  month,
  note: text(500).nullish(),
  /** Close although the checks found something (the note says why). */
  closeAnyway: z.boolean().optional(),
});
/** The first business day of the completed financial year to lock. */
export const CloseFiscalYearSchema = z.object({ fiscalYearStart: day });
export const PeriodChecksQuerySchema = z.object({ month });
export const ReopenPeriodSchema = z.object({ label: month });
