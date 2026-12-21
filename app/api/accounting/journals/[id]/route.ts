import { withApi } from "@/lib/api/handler";
import { successResponse } from "@/lib/api/response";
import { accountingViewerOf } from "@/lib/accounting/accounting-actor";
import { getJournal } from "@/lib/accounting/journal-read";

/** GET /api/accounting/journals/{id} — one journal's lines (a scoped caller sees its branches' lines only; 404 when none). */
export const GET = withApi<{ id: string }>(
  { auth: "user", permission: "accounting.view", rateLimit: { action: "accounting:journals:get", preset: "lenient" } },
  async ({ params, session }) => successResponse({ journal: await getJournal(params.id, accountingViewerOf(session.user)) }),
);
