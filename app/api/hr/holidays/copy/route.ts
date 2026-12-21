import * as z from "zod";
import { withApi } from "@/lib/api/handler";
import { successResponse } from "@/lib/api/response";
import { validateQuery } from "@/lib/api/validate";
import { accountingViewerOf } from "@/lib/accounting/accounting-actor";
import { holidayCopyProposal } from "@/lib/hr/holidays";
import { assertHrOn } from "@/lib/hr/hr-switch";

const CopyQuerySchema = z.object({ year: z.coerce.number().int().min(1901).max(9999) });

/** GET /api/hr/holidays/copy?year= — the year before's holidays moved one year on, to be checked before they are added (P22). */
export const GET = withApi({ auth: "user", permission: "hr.manage_leave", rateLimit: { action: "hr:holidays:copy", preset: "lenient" } }, async ({ request, session }) => {
  await assertHrOn();
  const { year } = validateQuery(request, CopyQuerySchema);
  return successResponse({ rows: await holidayCopyProposal(year, accountingViewerOf(session.user)) });
});
