import { withApi } from "@/lib/api/handler";
import { successResponse } from "@/lib/api/response";
import { createAuditContext } from "@/lib/audit";
import { approveDrawerVariance } from "@/lib/pos/drawer-actions";
import { saleViewerOf } from "@/lib/sales/sale-access";

/**
 * POST /api/sales/register-sessions/[id]/approve — approve a drawer closed
 * offline whose count was off past Settings → POS's limit, which no one could
 * approve at the counter (shift R4, `pos.approve_variance`). Logged in the
 * Activity log.
 */
export const POST = withApi<{ id: string }>(
  { auth: "user", permission: "pos.approve_variance", rateLimit: { action: "sales:register-sessions:approve", preset: "moderate" } },
  async ({ request, params, session }) => {
    const approved = await approveDrawerVariance({
      sessionId: params.id,
      userId: session.user.id,
      scope: saleViewerOf(session.user).scope,
      audit: createAuditContext(request, session),
    });
    return successResponse(approved);
  },
);
