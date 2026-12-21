import { withApi } from "@/lib/api/handler";
import { successResponse } from "@/lib/api/response";
import { validateBody } from "@/lib/api/validate";
import { accountingActorOf } from "@/lib/accounting/accounting-actor";
import { SettleExpenseSchema, VersionSchema } from "@/lib/accounting/money-schemas";
import { settleExpense, unsettleExpense } from "@/lib/expenses/expenses";

const options = (action: string, permission: "accounting.expenses" | "accounting.reverse") =>
  ({
    auth: "user",
    permission,
    rateLimit: { action: `accounting:expenses:${action}`, preset: "moderate" },
    idempotency: { routeId: `accounting.expenses.${action}`, required: true },
    // Undoing a payment is a status change, as marking one paid is: the demo allows both.
    demo: "allow",
  }) as const;

/** POST /api/accounting/expenses/{id}/settle — an unpaid bill paid, on a day, from a cash or bank account (its own dated event). */
export const POST = withApi<{ id: string }>(options("settle", "accounting.expenses"), async ({ request, params, session }) => {
  const body = await validateBody(request, SettleExpenseSchema);
  return successResponse({ expense: await settleExpense(params.id, body, accountingActorOf(request, session)) }, "Marked as paid");
});

/**
 * DELETE /api/accounting/expenses/{id}/settle — that payment undone: the bill
 * is owed again. A reversal, so `accounting.reverse` (Money review gap 1).
 */
export const DELETE = withApi<{ id: string }>(options("unsettle", "accounting.reverse"), async ({ request, params, session }) => {
  const body = await validateBody(request, VersionSchema);
  return successResponse({ expense: await unsettleExpense(params.id, body, accountingActorOf(request, session)) }, "Marked as unpaid");
});
