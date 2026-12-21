import { withApi } from "@/lib/api/handler";
import { createdResponse, successResponse } from "@/lib/api/response";
import { validateBody } from "@/lib/api/validate";
import { accountingActorOf } from "@/lib/accounting/accounting-actor";
import { ExpenseCategorySchema } from "@/lib/accounting/money-schemas";
import { createExpenseCategory, expenseCategories } from "@/lib/expenses/expense-categories";

/** GET /api/accounting/expenses/categories[?all=1] — the expense accounts an expense may name (all: the switched-off ones too). */
export const GET = withApi(
  { auth: "user", permission: ["accounting.expenses", "accounting.view"], rateLimit: { action: "accounting:expense-categories", preset: "lenient" } },
  async ({ request }) =>
    successResponse({ categories: await expenseCategories({ includeInactive: new URL(request.url).searchParams.get("all") === "1" }) }),
);

/** POST /api/accounting/expenses/categories — a new category: an expense account under operating expenses (the chart's rules). */
export const POST = withApi(
  {
    auth: "user",
    permission: "accounting.manage_accounts",
    rateLimit: { action: "accounting:expense-categories:create", preset: "moderate" },
    // Demo: the chart of accounts is the business's setup (as accounts and periods are).
    demo: "block-mutations",
    idempotency: { routeId: "accounting.expense-categories.create" },
  },
  async ({ request, session }) => {
    const body = await validateBody(request, ExpenseCategorySchema);
    return createdResponse({ category: await createExpenseCategory(body, accountingActorOf(request, session)) });
  },
);
