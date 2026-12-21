import * as z from "zod";
import { withApi } from "@/lib/api/handler";
import { successResponse } from "@/lib/api/response";
import { validateQuery } from "@/lib/api/validate";
import { assertHrOn } from "@/lib/hr/hr-switch";
import { ownClockState } from "@/lib/hr/time-clock";
import { resolvePosOperator } from "@/lib/pos/operator";
import { loadTillRegister } from "@/lib/pos/register-session";

const QuerySchema = z.object({ registerId: z.string().regex(/^[0-9a-f]{24}$/i, "Not a valid id") });

/**
 * GET /api/hr/clock/me?registerId= — where the person working this till
 * stands on the clock (docs/HRM_PLAN.md §4.3 "small helps"): the shift gate
 * and the cashier switch remind someone who has not clocked in. Null for
 * someone without an HR file at this branch.
 */
export const GET = withApi(
  { auth: "user", permission: "pos.access", rateLimit: { action: "hr:clock:read", preset: "lenient" } },
  async ({ request, session }) => {
    await assertHrOn();
    const { registerId } = validateQuery(request, QuerySchema);
    const operator = await resolvePosOperator(session.user, request.cookies);
    const { locationId } = await loadTillRegister(registerId, operator);
    return successResponse(await ownClockState(operator.id, locationId));
  },
);
