import { withApi } from "@/lib/api/handler";
import { successResponse } from "@/lib/api/response";
import { accountingActorOf } from "@/lib/accounting/accounting-actor";
import { reopenReconciliation } from "@/lib/accounting/bank-reconciliation";

/** POST /api/accounting/bank-reconciliation/{id}/reopen — undoes the latest finished statement of its account (back to a draft). */
export const POST = withApi<{ id: string }>(
  { auth: "user", permission: "accounting.journal", rateLimit: { action: "accounting:reconciliation:reopen", preset: "moderate" } },
  async ({ request, params, session }) =>
    successResponse({ reconciliation: await reopenReconciliation(params.id, accountingActorOf(request, session)) }),
);
