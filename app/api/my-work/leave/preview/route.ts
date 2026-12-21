import { withApi } from "@/lib/api/handler";
import { successResponse } from "@/lib/api/response";
import { validateQuery } from "@/lib/api/validate";
import { accountingViewerOf } from "@/lib/accounting/accounting-actor";
import { assertHrOn } from "@/lib/hr/hr-switch";
import { MyLeavePreviewSchema, previewMyLeave } from "@/lib/hr/my-work";

/** GET /api/my-work/leave/preview — what a leave request of the signed-in person's would take, and what stands in its way. */
export const GET = withApi({ auth: "user", rateLimit: { action: "my-work:leave:preview", preset: "lenient" } }, async ({ request, session }) => {
  await assertHrOn();
  const query = validateQuery(request, MyLeavePreviewSchema);
  return successResponse({ check: await previewMyLeave(accountingViewerOf(session.user), query) });
});
