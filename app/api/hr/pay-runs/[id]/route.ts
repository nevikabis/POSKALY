import { withApi } from "@/lib/api/handler";
import { successResponse } from "@/lib/api/response";
import { accountingViewerOf } from "@/lib/accounting/accounting-actor";
import { assertHrOn } from "@/lib/hr/hr-switch";
import { getPayRun } from "@/lib/hr/pay-runs";

/** GET /api/hr/pay-runs/{id} — one pay run: each person's lines, its warnings and its payments. */
export const GET = withApi<{ id: string }>(
  { auth: "user", permission: "hr.view_pay", rateLimit: { action: "hr:pay-runs:read", preset: "lenient" } },
  async ({ params, session }) => {
    await assertHrOn();
    return successResponse({ payRun: await getPayRun(params.id, accountingViewerOf(session.user)) });
  },
);
