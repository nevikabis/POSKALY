import { withApi } from "@/lib/api/handler";
import { successResponse } from "@/lib/api/response";
import { validateBody } from "@/lib/api/validate";
import { restaurantTabsMergeContract as MERGE } from "@/lib/restaurant/contracts";
import { gateOf, tabActorOf, tabWire, validateParams } from "@/lib/restaurant/restaurant-route";
import { mergeTabs } from "@/lib/restaurant/tab-moves";

/** POST /api/restaurant/tabs/:id/merge — other tabs merged into this one, each at the version read; they close cancelled. */
export const POST = withApi<{ id: string }>(gateOf(MERGE), async ({ request, params, session }) => {
  const { id } = validateParams(params, MERGE.params);
  const body = await validateBody(request, MERGE.body);
  return successResponse(tabWire(await mergeTabs(await tabActorOf(request, session), id, body)));
});
