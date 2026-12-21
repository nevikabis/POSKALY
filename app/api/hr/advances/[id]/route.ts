import { withApi } from "@/lib/api/handler";
import { successResponse } from "@/lib/api/response";
import { accountingViewerOf } from "@/lib/accounting/accounting-actor";
import { getAdvance } from "@/lib/hr/advances";
import { assertHrOn } from "@/lib/hr/hr-switch";

/** GET /api/hr/advances/{id} — one advance with its repayments, write-offs and pay run recoveries. */
export const GET = withApi<{ id: string }>(
  { auth: "user", permission: "hr.view_pay", rateLimit: { action: "hr:advances:read", preset: "lenient" } },
  async ({ params, session }) => {
    await assertHrOn();
    return successResponse({ advance: await getAdvance(params.id, accountingViewerOf(session.user)) });
  },
);
