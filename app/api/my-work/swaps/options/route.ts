import { withApi } from "@/lib/api/handler";
import { successResponse } from "@/lib/api/response";
import { validateQuery } from "@/lib/api/validate";
import { assertHrOn } from "@/lib/hr/hr-switch";
import { SwapOptionsQuerySchema, swapOptions } from "@/lib/hr/shift-swaps";

/**
 * GET /api/my-work/swaps/options?shiftId= — whom one of their shifts may go
 * to: colleagues with a login at its branch, each with the shifts a trade
 * may take. Someone else's shift reads as not there.
 */
export const GET = withApi({ auth: "user", rateLimit: { action: "my-work:swaps", preset: "lenient" } }, async ({ request, session }) => {
  await assertHrOn();
  const { shiftId } = validateQuery(request, SwapOptionsQuerySchema);
  return successResponse(await swapOptions(session.user.id, shiftId));
});
