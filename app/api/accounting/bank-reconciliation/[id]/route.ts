import { withApi } from "@/lib/api/handler";
import { successResponse } from "@/lib/api/response";
import { validateBody } from "@/lib/api/validate";
import { accountingActorOf } from "@/lib/accounting/accounting-actor";
import { discardReconciliation, updateReconciliation } from "@/lib/accounting/bank-reconciliation";
import { UpdateReconciliationSchema } from "@/lib/accounting/books-tools-schemas";

/** PATCH /api/accounting/bank-reconciliation/{id} — ticks or unticks lines, or changes the statement's day or balance (a draft only). */
export const PATCH = withApi<{ id: string }>(
  { auth: "user", permission: "accounting.journal", rateLimit: { action: "accounting:reconciliation:update", preset: "lenient" } },
  async ({ request, params, session }) => {
    const body = await validateBody(request, UpdateReconciliationSchema);
    return successResponse({ reconciliation: await updateReconciliation(params.id, body, accountingActorOf(request, session)) });
  },
);

/** DELETE /api/accounting/bank-reconciliation/{id} — throws away a draft and its ticks. */
export const DELETE = withApi<{ id: string }>(
  // A draft's ticks only, never the books: a demo visitor may throw away what they ticked.
  { auth: "user", permission: "accounting.journal", rateLimit: { action: "accounting:reconciliation:discard", preset: "moderate" }, demo: "allow" },
  async ({ request, params, session }) => {
    await discardReconciliation(params.id, accountingActorOf(request, session));
    return successResponse({ discarded: true });
  },
);
