import { withApi } from "@/lib/api/handler";
import { successResponse } from "@/lib/api/response";
import { validateBody } from "@/lib/api/validate";
import { accountingActorOf } from "@/lib/accounting/accounting-actor";
import { VoidExpenseSchema } from "@/lib/accounting/money-schemas";
import { voidExpense } from "@/lib/expenses/expenses";

/**
 * POST /api/accounting/expenses/{id}/void — an expense entered by mistake:
 * everything it posted is reversed, the row kept. Undoing money is
 * `accounting.reverse`'s, not the recorder's (Money review gap 1).
 */
export const POST = withApi<{ id: string }>(
  {
    auth: "user",
    permission: "accounting.reverse",
    rateLimit: { action: "accounting:expenses:void", preset: "moderate" },
    idempotency: { routeId: "accounting.expenses.void", required: true },
  },
  async ({ request, params, session }) => {
    const body = await validateBody(request, VoidExpenseSchema);
    return successResponse({ expense: await voidExpense(params.id, body, accountingActorOf(request, session)) });
  },
);
