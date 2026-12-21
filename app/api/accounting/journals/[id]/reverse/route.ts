import { withApi } from "@/lib/api/handler";
import { successResponse } from "@/lib/api/response";
import { validateBody } from "@/lib/api/validate";
import { accountingActorOf } from "@/lib/accounting/accounting-actor";
import { ReverseJournalSchema } from "@/lib/accounting/accounting-schemas";
import { reverseManualJournal } from "@/lib/accounting/manual-journal";

/** POST /api/accounting/journals/{id}/reverse — reverses a journal typed by hand, once (automatic ones follow their documents). */
export const POST = withApi<{ id: string }>(
  {
    auth: "user",
    permission: "accounting.journal",
    rateLimit: { action: "accounting:journals:reverse", preset: "moderate" },
    idempotency: { routeId: "accounting.journals.reverse", required: true },
  },
  async ({ request, params, session }) => {
    const { memo } = await validateBody(request, ReverseJournalSchema);
    const journal = await reverseManualJournal(params.id, accountingActorOf(request, session), { memo });
    return successResponse({ journal: { id: String(journal._id), number: journal.number } });
  },
);
