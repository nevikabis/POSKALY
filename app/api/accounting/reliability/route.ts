import { withApi } from "@/lib/api/handler";
import { successResponse } from "@/lib/api/response";
import { validateQuery } from "@/lib/api/validate";
import { accountingViewerOf, assertWholeBusiness } from "@/lib/accounting/accounting-actor";
import { reliabilityReport } from "@/lib/accounting/reliability";
import { ReliabilityQuerySchema } from "@/lib/accounting/statements/statement-schemas";
import { STATEMENT_PERMISSIONS } from "@/lib/accounting/statements/statement-permissions";

/**
 * GET /api/accounting/reliability?documents=1&budget=25 — the books check:
 * the cheap checks always, every document through the rules with
 * `documents=1` (stopping after `budget` seconds). The whole business's.
 */
export const GET = withApi(
  { auth: "user", permission: STATEMENT_PERMISSIONS.reliability, rateLimit: { action: "accounting:reliability", preset: "strict" } },
  async ({ request, session }) => {
    const query = validateQuery(request, ReliabilityQuerySchema);
    assertWholeBusiness(accountingViewerOf(session.user), "check the books");
    return successResponse(await reliabilityReport({ documents: query.documents, budgetMs: query.budget * 1000 }));
  },
);
