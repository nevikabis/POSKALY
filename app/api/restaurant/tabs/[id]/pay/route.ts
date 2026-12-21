import { withApi } from "@/lib/api/handler";
import { createdResponse, successResponse } from "@/lib/api/response";
import { validateBody } from "@/lib/api/validate";
import { posActorOf } from "@/lib/pos/pos-actor";
import { restaurantTabsPayContract as PAY } from "@/lib/restaurant/contracts";
import { gateOf, tabWire, tillRegisterOf, validateParams } from "@/lib/restaurant/restaurant-route";
import { assertPayingRegister, requireTab } from "@/lib/restaurant/tab-store";
import { payTabSale } from "@/lib/restaurant/tab-pay";
import { saleDetail } from "@/lib/sales/sale-read";

/**
 * POST /api/restaurant/tabs/:id/pay — a tab paid at the till: `createSale` with the tab as its `draftId` and the version
 * read as its `draftVersion`, so the sale sells the tab's lines at their prices as taken and closes the tab and frees
 * its table in its own transaction. `billTotal` is what the tab's bill came to when the till showed it: a sale that now
 * comes to another sum is refused (409 TAB_BILL_STALE), not charged.
 *
 * Before the sale: the tab is one the person may see (another branch's, or a draft that is no restaurant tab, is 404),
 * and the sale's `registerId` is the till's own `X-Register-Id` (400 when they differ); a payment naming no till is a
 * manager's only (400 REGISTER_REQUIRED). The sale then refuses a register that is switched off, not the person's or of
 * another branch, a payer without `restaurant.tables`, a register that does not own the tab (409 TAB_OWNED_ELSEWHERE),
 * items not yet sent (409 TAB_HAS_UNSENT), a changed tab (409) and a switched-off restaurant (409 RESTAURANT_OFF). The
 * sale is 201; the same `clientRequestId` again answers the first sale with 200.
 */
export const POST = withApi<{ id: string }>(gateOf(PAY), async ({ request, params, session }) => {
  const { id } = validateParams(params, PAY.params);
  const body = await validateBody(request, PAY.body);
  const actor = await posActorOf(request, session);
  await requireTab(actor, id);
  assertPayingRegister({ operator: actor.operator, registerId: tillRegisterOf(request, actor.operator) }, body.registerId);
  // rst-t3: the service charge a line of the sale, a tip on top kept beside it (lib/restaurant/tab-pay.ts).
  const result = await payTabSale(actor, id, body);
  const answer = { ...(await saleDetail(result.sale)), replayed: result.replayed, tab: tabWire(await requireTab(actor, id)) };
  return result.replayed ? successResponse(answer) : createdResponse(answer);
});
