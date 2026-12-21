import { withApi } from "@/lib/api/handler";
import { successResponse } from "@/lib/api/response";
import { validateBody } from "@/lib/api/validate";
import { restaurantTabsVoidContract as VOID } from "@/lib/restaurant/contracts";
import { gateOf, tabActorOf, tabWire, validateParams } from "@/lib/restaurant/restaurant-route";
import { voidTabLines } from "@/lib/restaurant/tab-lines";

/**
 * POST /api/restaurant/tabs/:id/void — items voided. A sent one takes a reason and `pos.void` (else a colleague's PIN
 * as `approval`), is recorded in the Activity log and sends a void ticket to its stations.
 */
export const POST = withApi<{ id: string }>(gateOf(VOID), async ({ request, params, session }) => {
  const { id } = validateParams(params, VOID.params);
  const body = await validateBody(request, VOID.body);
  const { tab, tickets } = await voidTabLines(await tabActorOf(request, session), id, body);
  return successResponse({ tab: tabWire(tab), tickets });
});
