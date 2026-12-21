import { withApi } from "@/lib/api/handler";
import { successResponse } from "@/lib/api/response";
import { validateQuery } from "@/lib/api/validate";
import { restaurantQrFloorContract as FLOOR } from "@/lib/restaurant/contracts";
import { readQrFloor } from "@/lib/restaurant/qr-orders";
import { floorWorkerOf, gateOf } from "@/lib/restaurant/restaurant-route";

/** GET /api/restaurant/qr/floor?locationId= — rst-t6: the QR orders waiting for the staff and the calls not yet answered. */
export const GET = withApi(gateOf(FLOOR), async ({ request, session }) => {
  const query = validateQuery(request, FLOOR.query);
  return successResponse(await readQrFloor(await floorWorkerOf(request, session), query.locationId));
});
