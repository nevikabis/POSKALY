import { withApi } from "@/lib/api/handler";
import { successResponse } from "@/lib/api/response";
import { accountingActorOf } from "@/lib/accounting/accounting-actor";
import { completeReconciliation } from "@/lib/accounting/bank-reconciliation";

/** POST /api/accounting/bank-reconciliation/{id}/complete — finishes a statement whose difference is 0. */
export const POST = withApi<{ id: string }>(
  { auth: "user", permission: "accounting.journal", rateLimit: { action: "accounting:reconciliation:complete", preset: "moderate" } },
  async ({ request, params, session }) =>
    successResponse({ reconciliation: await completeReconciliation(params.id, accountingActorOf(request, session)) }),
);
