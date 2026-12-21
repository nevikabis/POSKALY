import { withApi } from "@/lib/api/handler";
import { successResponse } from "@/lib/api/response";
import { validateBody } from "@/lib/api/validate";
import { restaurantTipsPayoutsVoidContract as VOID } from "@/lib/restaurant/contracts";
import { floorWorkerOf, gateOf, validateParams } from "@/lib/restaurant/restaurant-route";
import { voidTipPayout } from "@/lib/restaurant/tips";

/** POST /api/restaurant/tips/payouts/:id/void — rst-t3 (RSTF1): a payout made by mistake voided; its cash goes back. */
export const POST = withApi<{ id: string }>(gateOf(VOID), async ({ request, params, session }) => {
  const { id } = validateParams(params, VOID.params);
  const body = await validateBody(request, VOID.body);
  return successResponse(await voidTipPayout(await floorWorkerOf(request, session), id, body));
});
