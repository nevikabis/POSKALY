import { withApi } from "@/lib/api/handler";
import { successResponse } from "@/lib/api/response";
import { validateQuery } from "@/lib/api/validate";
import { restaurantWaitlistTablesContract as TABLES } from "@/lib/restaurant/contracts";
import { floorWorkerOf, gateOf } from "@/lib/restaurant/restaurant-route";
import { waitlistTables } from "@/lib/restaurant/waitlist";

/** GET /api/restaurant/waitlist/tables?locationId=&partySize= — the branch's free tables for a party, those that fit first. */
export const GET = withApi(gateOf(TABLES), async ({ request, session }) => {
  const query = validateQuery(request, TABLES.query);
  return successResponse({ tables: await waitlistTables(await floorWorkerOf(request, session), query) });
});
