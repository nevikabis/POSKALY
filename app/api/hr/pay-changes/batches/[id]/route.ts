import { withApi } from "@/lib/api/handler";
import { successResponse } from "@/lib/api/response";
import { accountingViewerOf } from "@/lib/accounting/accounting-actor";
import { assertHrFeature, assertHrOn } from "@/lib/hr/hr-switch";
import { getPayChangeBatch } from "@/lib/hr/pay-changes";

/** GET /api/hr/pay-changes/batches/:id — one batch and its lines of the viewer's branches. */
export const GET = withApi<{ id: string }>({ auth: "user", permission: "hr.view_pay", rateLimit: { action: "hr:pay-changes", preset: "lenient" } }, async ({ params, session }) => {
  await assertHrOn();
  await assertHrFeature("payChanges");
  return successResponse({ batch: await getPayChangeBatch(params.id, accountingViewerOf(session.user)) });
});
