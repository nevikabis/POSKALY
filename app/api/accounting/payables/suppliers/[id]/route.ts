import { withApi } from "@/lib/api/handler";
import { successResponse } from "@/lib/api/response";
import { validateQuery } from "@/lib/api/validate";
import { accountingViewerOf } from "@/lib/accounting/accounting-actor";
import { StatementQuerySchema } from "@/lib/accounting/money-schemas";
import { supplierStatement } from "@/lib/payables/statements";

/** GET /api/accounting/payables/suppliers/{id}[?from=&to=] — a supplier's statement (business days) and their aging. */
export const GET = withApi<{ id: string }>(
  { auth: "user", permission: ["accounting.view", "purchasing.view"], rateLimit: { action: "accounting:statement", preset: "lenient" } },
  async ({ request, params, session }) => {
    const { from, to } = validateQuery(request, StatementQuerySchema);
    return successResponse({ statement: await supplierStatement(params.id, accountingViewerOf(session.user), { fromDay: from ?? null, toDay: to ?? null }) });
  },
);
