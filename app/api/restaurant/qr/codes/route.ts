import { withApi } from "@/lib/api/handler";
import { successResponse } from "@/lib/api/response";
import { validateQuery } from "@/lib/api/validate";
import { restaurantQrCodesContract as CODES } from "@/lib/restaurant/contracts";
import { manageActorOf, gateOf } from "@/lib/restaurant/restaurant-route";
import { readTableQrCodes } from "@/lib/restaurant/table-qr";

/** GET /api/restaurant/qr/codes?locationId=&floorId=&tableId= — rst-t6: a branch's tables' QR codes, floor by floor, to print. */
export const GET = withApi(gateOf(CODES), async ({ request, session }) => {
  const query = validateQuery(request, CODES.query);
  return successResponse(await readTableQrCodes(manageActorOf(request, session).scope, { locationId: query.locationId, floorId: query.floorId ?? null, tableId: query.tableId ?? null }));
});
