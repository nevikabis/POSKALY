import { withApi } from "@/lib/api/handler";
import { successResponse } from "@/lib/api/response";
import { validateQuery } from "@/lib/api/validate";
import { accountingViewerOf } from "@/lib/accounting/accounting-actor";
import { assertHrOn } from "@/lib/hr/hr-switch";
import { previewLeave } from "@/lib/hr/leave-requests";
import { LeavePreviewQuerySchema } from "@/lib/hr/leave-schemas";

/** GET /api/hr/leave/preview — what a request would take: its days, the balance before and after, the problems and the shifts in it. */
export const GET = withApi({ auth: "user", permission: "hr.view", rateLimit: { action: "hr:leave:preview", preset: "lenient" } }, async ({ request, session }) => {
  await assertHrOn();
  const query = validateQuery(request, LeavePreviewQuerySchema);
  return successResponse({ check: await previewLeave(query, accountingViewerOf(session.user)) });
});
