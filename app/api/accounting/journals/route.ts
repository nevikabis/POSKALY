import { withApi } from "@/lib/api/handler";
import { createdResponse, successResponse } from "@/lib/api/response";
import { validateBody, validateQuery } from "@/lib/api/validate";
import { accountingActorOf, accountingViewerOf } from "@/lib/accounting/accounting-actor";
import { JournalListQuerySchema, ManualJournalSchema } from "@/lib/accounting/accounting-schemas";
import { listJournals } from "@/lib/accounting/journal-read";
import { journalListDocument } from "@/lib/accounting/ledger-documents";
import { createManualJournal } from "@/lib/accounting/manual-journal";
import { accountingContext } from "@/lib/accounting/accounting-context";
import { fileAnswer } from "@/lib/accounting/statements/statement-request";
import { EXPORT_MAX_ROWS } from "@/lib/exports/report-document";

/**
 * GET /api/accounting/journals — newest first, filtered by source, days,
 * branch, account; scoped. With `format=csv|pdf` (and `locale`), the file of
 * the filtered list, every row up to the export limit.
 */
export const GET = withApi(
  { auth: "user", permission: "accounting.view", rateLimit: { action: "accounting:journals:list", preset: "lenient" } },
  async ({ request, session }) => {
    const query = validateQuery(request, JournalListQuerySchema);
    const viewer = accountingViewerOf(session.user);
    if (query.format === "json") return successResponse(await listJournals(query, viewer));
    const [list, { currency }] = await Promise.all([listJournals({ ...query, page: 1, limit: EXPORT_MAX_ROWS }, viewer), accountingContext()]);
    return fileAnswer({
      format: query.format,
      locale: query.locale,
      cookies: request.cookies,
      scope: viewer.scope,
      locationId: query.location ?? null,
      build: (ctx) => journalListDocument(list.items, ctx, currency),
      landscape: true,
    });
  },
);

/**
 * POST /api/accounting/journals — a journal typed by hand: balanced, active
 * accounts, an open period, the caller's branches. The same Idempotency-Key
 * posts once.
 */
export const POST = withApi(
  {
    auth: "user",
    permission: "accounting.journal",
    rateLimit: { action: "accounting:journals:create", preset: "moderate" },
    idempotency: { routeId: "accounting.journals.create", required: true },
  },
  async ({ request, session }) => {
    const input = await validateBody(request, ManualJournalSchema);
    const key = request.headers.get("idempotency-key")?.trim();
    const journal = await createManualJournal(
      { ...input, ...(key ? { requestKey: `${session.user.id}:${key}`.slice(0, 200) } : {}) },
      accountingActorOf(request, session),
    );
    return createdResponse({ journal: { id: String(journal._id), number: journal.number } });
  },
);
