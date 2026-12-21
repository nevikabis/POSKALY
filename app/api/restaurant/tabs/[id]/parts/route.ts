import { withApi } from "@/lib/api/handler";
import { createdResponse, successResponse } from "@/lib/api/response";
import { validateBody } from "@/lib/api/validate";
import { posActorOf } from "@/lib/pos/pos-actor";
import { restaurantTabsPartsContract as LIST, restaurantTabsPayPartContract as PAY } from "@/lib/restaurant/contracts";
import { gateOf, readerOf, tabActorOf, tabWire, validateParams } from "@/lib/restaurant/restaurant-route";
import { payTabPart, tabParts } from "@/lib/restaurant/tab-parts";

/** GET /api/restaurant/tabs/:id/parts — rst-t3 (CG-47): the parts of the tab's bill paid so far, and what is left. */
export const GET = withApi<{ id: string }>(gateOf(LIST), async ({ request, params, session }) => {
  const { id } = validateParams(params, LIST.params);
  const { operator } = await readerOf(request, session);
  return successResponse(await tabParts({ operator }, id));
});

/**
 * POST /api/restaurant/tabs/:id/parts — a part of the bill paid (an amount, one of N equal parts, a seat's bill) at the
 * register that owns the tab; the part that pays the rest makes the tab's one sale (201 with `saleId`).
 */
export const POST = withApi<{ id: string }>(gateOf(PAY), async ({ request, params, session }) => {
  const { id } = validateParams(params, PAY.params);
  const body = await validateBody(request, PAY.body);
  const actor = await tabActorOf(request, session);
  const pos = await posActorOf(request, session);
  const result = await payTabPart(actor, pos, id, body);
  const answer = { ...result, tab: tabWire(result.tab) };
  return result.replayed ? successResponse(answer) : createdResponse(answer);
});
