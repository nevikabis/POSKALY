import { withApi } from "@/lib/api/handler";
import { successResponse } from "@/lib/api/response";
import { validateBody } from "@/lib/api/validate";
import { restaurantTabsGetContract as READ, restaurantTabsUpdateContract as UPDATE } from "@/lib/restaurant/contracts";
import { gateOf, readerOf, tabActorOf, tabWire, validateParams } from "@/lib/restaurant/restaurant-route";
import { updateTab } from "@/lib/restaurant/tab-moves";
import { requireTab } from "@/lib/restaurant/tab-store";

/** GET /api/restaurant/tabs/:id — a tab with its items; another branch's is not found. */
export const GET = withApi<{ id: string }>(gateOf(READ), async ({ request, params, session }) => {
  const { id } = validateParams(params, READ.params);
  const { operator } = await readerOf(request, session);
  return successResponse(tabWire(await requireTab({ operator }, id)));
});

/** PATCH /api/restaurant/tabs/:id — a tab's name, guests, waiter, customer or notes changed, at the version read. */
export const PATCH = withApi<{ id: string }>(gateOf(UPDATE), async ({ request, params, session }) => {
  const { id } = validateParams(params, UPDATE.params);
  const body = await validateBody(request, UPDATE.body);
  return successResponse(tabWire(await updateTab(await tabActorOf(request, session), id, body)));
});
