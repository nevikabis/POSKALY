import { withApi } from "@/lib/api/handler";
import { NotFoundError } from "@/lib/api/errors";
import { successResponse } from "@/lib/api/response";
import { validateBody } from "@/lib/api/validate";
import { accountingActorOf, assertWholeBusiness } from "@/lib/accounting/accounting-actor";
import { accountingEvents } from "@/lib/accounting/post-events";
import { retryPosting } from "@/lib/accounting/reliability";
import { RecoveryRetrySchema } from "@/lib/accounting/statements/statement-schemas";
import { STATEMENT_PERMISSIONS } from "@/lib/accounting/statements/statement-permissions";

/**
 * POST /api/accounting/reliability/recoveries { key } | { kind, sourceId } —
 * posts what a waiting posting (or a document's missing journal) lacks, now.
 * Safe to repeat: the rules post only journals not on the books. What it
 * posts is audited under the caller; what still fails waits in its recovery
 * row (409 with the reason).
 */
export const POST = withApi(
  {
    auth: "user",
    permission: STATEMENT_PERMISSIONS.reliabilityRepair,
    rateLimit: { action: "accounting:reliability:retry", preset: "moderate" },
    demo: "block-mutations",
  },
  async ({ request, session }) => {
    const actor = accountingActorOf(request, session);
    assertWholeBusiness(actor, "post the books' waiting entries");
    const body = await validateBody(request, RecoveryRetrySchema);
    if ("kind" in body && !accountingEvents().includes(body.kind)) throw new NotFoundError("Accounting event");
    const result = await retryPosting("key" in body ? { key: body.key } : { event: body.kind, sourceId: body.sourceId }, { audit: actor.audit });
    return successResponse(result);
  },
);
