import { withApi } from "@/lib/api/handler";
import { successResponse } from "@/lib/api/response";
import { validateBody } from "@/lib/api/validate";
import { restaurantTabsSendContract as SEND } from "@/lib/restaurant/contracts";
import { gateOf, tabActorOf, tabWire, validateParams } from "@/lib/restaurant/restaurant-route";
import { sendTab } from "@/lib/restaurant/tab-lines";

/**
 * POST /api/restaurant/tabs/:id/send — a tab's new items sent to the kitchen, one ticket per station. The same
 * `clientRequestId` again answers that send's tab and tickets (`replayed`), with no new ticket.
 */
export const POST = withApi<{ id: string }>(gateOf(SEND), async ({ request, params, session }) => {
  const { id } = validateParams(params, SEND.params);
  const body = await validateBody(request, SEND.body);
  const { tab, tickets, replayed } = await sendTab(await tabActorOf(request, session), id, body);
  return successResponse({ tab: tabWire(tab), tickets, replayed });
});
