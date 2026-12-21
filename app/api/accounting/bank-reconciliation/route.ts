import { withApi } from "@/lib/api/handler";
import { createdResponse, successResponse } from "@/lib/api/response";
import { validateBody, validateQuery } from "@/lib/api/validate";
import { accountingActorOf, accountingViewerOf } from "@/lib/accounting/accounting-actor";
import { reconciliationWorkspace, startReconciliation } from "@/lib/accounting/bank-reconciliation";
import { ReconciliationQuerySchema, StartReconciliationSchema } from "@/lib/accounting/books-tools-schemas";

/** GET /api/accounting/bank-reconciliation?account=… — a bank account's statement being ticked, its open lines and its history. */
export const GET = withApi(
  { auth: "user", permission: "accounting.view", rateLimit: { action: "accounting:reconciliation:get", preset: "lenient" } },
  async ({ request, session }) => {
    const { account } = validateQuery(request, ReconciliationQuerySchema);
    return successResponse({ workspace: await reconciliationWorkspace(account, accountingViewerOf(session.user)) });
  },
);

/** POST /api/accounting/bank-reconciliation — starts ticking a statement (its last day and balance); one at a time per account. */
export const POST = withApi(
  { auth: "user", permission: "accounting.journal", rateLimit: { action: "accounting:reconciliation:start", preset: "moderate" } },
  async ({ request, session }) => {
    const body = await validateBody(request, StartReconciliationSchema);
    return createdResponse({ reconciliation: await startReconciliation(body, accountingActorOf(request, session)) });
  },
);
