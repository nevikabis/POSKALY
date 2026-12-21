import { withApi } from "@/lib/api/handler";
import { createdResponse, successResponse } from "@/lib/api/response";
import { validateBody, validateQuery } from "@/lib/api/validate";
import { accountingActorOf, accountingViewerOf } from "@/lib/accounting/accounting-actor";
import { requestKeyOf } from "@/lib/accounting/money-docs";
import { CreateExpenseSchema, ExpenseListQuerySchema } from "@/lib/accounting/money-schemas";
import { createExpense, listExpenses } from "@/lib/expenses/expenses";

/** GET /api/accounting/expenses — expenses newest first (branch, category, paid/unpaid, days, templates), with their sum. */
export const GET = withApi(
  { auth: "user", permission: ["accounting.expenses", "accounting.view"], rateLimit: { action: "accounting:expenses:list", preset: "lenient" } },
  async ({ request, session }) => {
    const query = validateQuery(request, ExpenseListQuerySchema);
    return successResponse(
      await listExpenses(
        { ...query, categoryAccountId: query.category, fromDay: query.from, toDay: query.to },
        accountingViewerOf(session.user),
      ),
    );
  },
);

/**
 * POST /api/accounting/expenses — a cost: paid from a cash or bank account,
 * or not paid yet (a payable). The same Idempotency-Key records once.
 */
export const POST = withApi(
  {
    auth: "user",
    permission: "accounting.expenses",
    rateLimit: { action: "accounting:expenses:create", preset: "moderate" },
    idempotency: { routeId: "accounting.expenses.create", required: true },
  },
  async ({ request, session }) => {
    const body = await validateBody(request, CreateExpenseSchema);
    const expense = await createExpense(
      { ...body, requestKey: requestKeyOf(session.user.id, request.headers.get("idempotency-key")) },
      accountingActorOf(request, session),
    );
    return createdResponse({ expense });
  },
);
