import { withApi } from "@/lib/api/handler";
import { successResponse } from "@/lib/api/response";
import { validateQuery } from "@/lib/api/validate";
import { accountingViewerOf } from "@/lib/accounting/accounting-actor";
import { StatementQuerySchema } from "@/lib/accounting/money-schemas";
import { customerSendOptions } from "@/lib/receivables/customer-notices";
import { customerStatement } from "@/lib/receivables/statements";

/**
 * GET /api/accounting/receivables/customers/{id}[?from=&to=] — a customer's statement (business days) and their aging,
 * with what "Send reminder" and "Send statement" can use (`delivery`, Money review C2 item 4).
 */
export const GET = withApi<{ id: string }>(
  { auth: "user", permission: ["accounting.view", "sales.receipt"], rateLimit: { action: "accounting:statement", preset: "lenient" } },
  async ({ request, params, session }) => {
    const { from, to } = validateQuery(request, StatementQuerySchema);
    const [statement, delivery] = await Promise.all([
      customerStatement(params.id, accountingViewerOf(session.user), { fromDay: from ?? null, toDay: to ?? null }),
      customerSendOptions(params.id),
    ]);
    return successResponse({ statement, delivery });
  },
);
