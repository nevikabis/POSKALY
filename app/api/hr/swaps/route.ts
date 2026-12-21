import { withApi } from "@/lib/api/handler";
import { successResponse } from "@/lib/api/response";
import { validateQuery } from "@/lib/api/validate";
import { assertHrOn } from "@/lib/hr/hr-switch";
import { SwapListQuerySchema, branchSwaps } from "@/lib/hr/shift-swaps";

/**
 * GET /api/hr/swaps?locationId= — a branch's shift swaps (docs/HRM_PLAN.md
 * P19): the open ones and those decided lately, at the branches the viewer
 * works at. Approving and refusing take `hr.manage_roster`.
 */
export const GET = withApi({ auth: "user", permission: "hr.view" }, async ({ request, session }) => {
  await assertHrOn();
  return successResponse({ swaps: await branchSwaps(session.user, validateQuery(request, SwapListQuerySchema)) });
});
