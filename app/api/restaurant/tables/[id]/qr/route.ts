import { withApi } from "@/lib/api/handler";
import { successResponse } from "@/lib/api/response";
import { restaurantQrRotateContract as ROTATE } from "@/lib/restaurant/contracts";
import { manageActorOf, setupGateOf, validateParams } from "@/lib/restaurant/restaurant-route";
import { rotateTableQrCode } from "@/lib/restaurant/table-qr";

/** POST /api/restaurant/tables/:id/qr — rst-t6: the table's QR code replaced; the old one opens nothing from now on. */
export const POST = withApi<{ id: string }>(setupGateOf(ROTATE), async ({ request, params, session }) => {
  const { id } = validateParams(params, ROTATE.params);
  return successResponse({ table: await rotateTableQrCode(manageActorOf(request, session), id) });
});
