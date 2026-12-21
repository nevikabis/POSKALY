import { scopeOf } from "@/lib/access/scope";
import { withApi } from "@/lib/api/handler";
import { successResponse } from "@/lib/api/response";
import { validateQuery } from "@/lib/api/validate";
import { KitchenSetupQuery } from "@/lib/restaurant/kitchen-contracts";
import { KITCHEN_LIMITS, kitchenCallerOf } from "@/lib/restaurant/kitchen-request";
import { readKitchenSetup } from "@/lib/restaurant/stations";

/**
 * GET /api/restaurant/kitchen/setup?locationId= — the branch's switched-on stations with the kitchen's rules (the accept
 * step, "Late after", the business's time zone, the courses). The kitchen display reads it again with every board read, and a save of Settings →
 * Restaurant moves the branch's change counter (notify.ts `bumpAllBranchChanges`), so a change there reaches a running
 * screen on its next poll, with no reload. A cook, the floor, or a paired kitchen screen of the branch: the
 * stations route beside it (`/api/restaurant/stations`) is for a signed-in person and cannot be called by a screen.
 */
export const GET = withApi(
  { auth: "optional" },
  async ({ request, session }) => {
    const caller = await kitchenCallerOf(request, session, ["restaurant.kitchen", "restaurant.tables"], KITCHEN_LIMITS.setup);
    const query = validateQuery(request, KitchenSetupQuery);
    return successResponse(await readKitchenSetup(query.locationId, scopeOf(caller.operator)));
  },
);
