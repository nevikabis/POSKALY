import { withApi } from "@/lib/api/handler";
import { successResponse } from "@/lib/api/response";
import { restaurantTablesClearContract as CLEAR } from "@/lib/restaurant/contracts";
import { floorWorkerOf, gateOf, validateParams } from "@/lib/restaurant/restaurant-route";
import { clearTable } from "@/lib/restaurant/table-state";

/**
 * POST /api/restaurant/tables/:id/clear — the table's "needs clearing" mark goes (RST16); a table already clear answers
 * as it is, another branch's is not found.
 */
export const POST = withApi<{ id: string }>(gateOf(CLEAR), async ({ request, params, session }) => {
  const { id } = validateParams(params, CLEAR.params);
  return successResponse(await clearTable(await floorWorkerOf(request, session), id));
});
