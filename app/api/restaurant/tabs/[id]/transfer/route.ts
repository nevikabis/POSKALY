import { withApi } from "@/lib/api/handler";
import { successResponse } from "@/lib/api/response";
import { validateBody } from "@/lib/api/validate";
import { restaurantTabsTransferContract as TRANSFER } from "@/lib/restaurant/contracts";
import { gateOf, tabActorOf, tabWire, validateParams } from "@/lib/restaurant/restaurant-route";
import { transferTab } from "@/lib/restaurant/tab-moves";

/** POST /api/restaurant/tabs/:id/transfer — a tab moved to another table of its branch, or off a table. */
export const POST = withApi<{ id: string }>(gateOf(TRANSFER), async ({ request, params, session }) => {
  const { id } = validateParams(params, TRANSFER.params);
  const body = await validateBody(request, TRANSFER.body);
  return successResponse(tabWire(await transferTab(await tabActorOf(request, session), id, body)));
});
