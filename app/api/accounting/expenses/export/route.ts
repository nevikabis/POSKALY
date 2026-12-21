import * as z from "zod";
import { withApi } from "@/lib/api/handler";
import { validateQuery } from "@/lib/api/validate";
import { accountingViewerOf } from "@/lib/accounting/accounting-actor";
import { accountingContext } from "@/lib/accounting/accounting-context";
import { fileAnswer } from "@/lib/accounting/statements/statement-request";
import { EXPORT_FORMATS, EXPORT_MAX_ROWS } from "@/lib/exports/report-document";
import { expenseListDocument } from "@/lib/expenses/expense-documents";
import { EXPENSE_LIST_TABS, expenseListQueryOf, listExpenses } from "@/lib/expenses/expenses";

const recordId = z.string().regex(/^[0-9a-f]{24}$/i, "Not a valid id");

/** The screen's own query (its tab, search, category, branch and date filter), plus the file's format and language. */
const ExpenseExportQuerySchema = z.object({
  format: z.enum(EXPORT_FORMATS).default("csv"),
  /** The language the file is written in (the screen's); else the locale cookie's. */
  locale: z.string().trim().max(10).optional(),
  view: z.enum(EXPENSE_LIST_TABS).optional(),
  search: z.string().trim().max(60).optional(),
  category: recordId.optional(),
  location: recordId.optional(),
  /** A preset ("this_month") or a range ("2026-10-01_2026-10-19"), as the list's date filter. */
  date: z.string().trim().max(40).optional(),
});

/**
 * GET /api/accounting/expenses/export — the expense list as a CSV or PDF
 * (Money review gap 3): exactly the list on screen, every page of it up to
 * the export limit, in the viewer's branches only. One line per expense:
 * number, date, branch, category, description, payee, reference, amount,
 * status and the account it was paid from.
 */
export const GET = withApi(
  { auth: "user", permission: ["accounting.expenses", "accounting.view"], rateLimit: { action: "accounting:expenses:export", preset: "moderate" } },
  async ({ request, session }) => {
    const query = validateQuery(request, ExpenseExportQuerySchema);
    const viewer = accountingViewerOf(session.user);
    const { timezone } = await accountingContext();
    const { query: listQuery, view, days } = expenseListQueryOf(query, { page: 1, limit: EXPORT_MAX_ROWS, now: new Date(), timezone });
    const list = await listExpenses(listQuery, viewer);
    return fileAnswer({
      format: query.format,
      locale: query.locale,
      cookies: request.cookies,
      scope: viewer.scope,
      locationId: query.location ?? null,
      build: (ctx) => expenseListDocument({ rows: list.items, sum: list.sum, currency: list.currency, view, days, search: query.search || null }, ctx),
      landscape: true,
    });
  },
);
