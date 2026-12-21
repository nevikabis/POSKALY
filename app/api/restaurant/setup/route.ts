import { scopeOf } from "@/lib/access/scope";
import { withApi } from "@/lib/api/handler";
import { successResponse } from "@/lib/api/response";
import { restaurantSetupStatusContract as STATUS } from "@/lib/restaurant/contracts";
import { gateOf } from "@/lib/restaurant/restaurant-route";
import { readRestaurantSetupStatus } from "@/lib/restaurant/setup-status";

/**
 * GET /api/restaurant/setup — Settings → Restaurant's set-up checklist: tables and stations within the branches the
 * person works at, modifier groups across the business.
 */
export const GET = withApi(gateOf(STATUS), async ({ session }) => successResponse(await readRestaurantSetupStatus(scopeOf(session.user))));
