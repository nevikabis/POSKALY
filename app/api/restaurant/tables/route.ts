import { withApi } from "@/lib/api/handler";
import { createdResponse } from "@/lib/api/response";
import { validateBody } from "@/lib/api/validate";
import { restaurantTablesCreateContract as CREATE } from "@/lib/restaurant/contracts";
import { createTable } from "@/lib/restaurant/floor-plan";
import { setupGateOf, manageActorOf } from "@/lib/restaurant/restaurant-route";

/** POST /api/restaurant/tables — a table added to a floor (of a branch the manager works at), with its QR code. */
export const POST = withApi(setupGateOf(CREATE), async ({ request, session }) => {
  const body = await validateBody(request, CREATE.body);
  return createdResponse(await createTable(manageActorOf(request, session), body));
});
