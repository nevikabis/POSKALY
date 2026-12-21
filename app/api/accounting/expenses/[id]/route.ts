import { withApi } from "@/lib/api/handler";
import { successResponse } from "@/lib/api/response";
import { validateBody } from "@/lib/api/validate";
import { accountingActorOf, accountingViewerOf } from "@/lib/accounting/accounting-actor";
import { UpdateExpenseSchema } from "@/lib/accounting/money-schemas";
import { getExpense, updateExpense } from "@/lib/expenses/expenses";

/** GET /api/accounting/expenses/{id} — one expense (404 outside the viewer's branches). */
export const GET = withApi<{ id: string }>(
  { auth: "user", permission: ["accounting.expenses", "accounting.view"], rateLimit: { action: "accounting:expenses:get", preset: "lenient" } },
  async ({ params, session }) => successResponse({ expense: await getExpense(params.id, accountingViewerOf(session.user)) }),
);

/**
 * PATCH /api/accounting/expenses/{id} — an edit, naming the `version` read
 * (409 when someone saved since). One that moves money posts the reversal of
 * the journal on the books and the new revision.
 */
export const PATCH = withApi<{ id: string }>(
  {
    auth: "user",
    permission: "accounting.expenses",
    rateLimit: { action: "accounting:expenses:update", preset: "moderate" },
    idempotency: { routeId: "accounting.expenses.update", required: true },
  },
  async ({ request, params, session }) => {
    const body = await validateBody(request, UpdateExpenseSchema);
    return successResponse({ expense: await updateExpense(params.id, body, accountingActorOf(request, session)) });
  },
);
