import { withApi } from "@/lib/api/handler";
import { successResponse } from "@/lib/api/response";
import { validateBody } from "@/lib/api/validate";
import { restaurantTabsVoidPartContract as VOID } from "@/lib/restaurant/contracts";
import { gateOf, tabActorOf, tabWire, validateParams } from "@/lib/restaurant/restaurant-route";
import { voidTabPart } from "@/lib/restaurant/tab-parts";

/** POST /api/restaurant/tabs/:id/parts/:partId/void — rst-t3: a part paid by mistake voided (its money given back) while the tab is open. */
export const POST = withApi<{ id: string; partId: string }>(gateOf(VOID), async ({ request, params, session }) => {
  const { id, partId } = validateParams(params, VOID.params);
  const body = await validateBody(request, VOID.body);
  const result = await voidTabPart(await tabActorOf(request, session), id, partId, body);
  return successResponse({ parts: result.parts, tab: tabWire(result.tab) });
});
