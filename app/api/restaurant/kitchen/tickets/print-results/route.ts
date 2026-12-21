import { withApi } from "@/lib/api/handler";
import { successResponse } from "@/lib/api/response";
import { validateBody } from "@/lib/api/validate";
import { PrintResultBody } from "@/lib/restaurant/kitchen-contracts";
import { recordTicketPrints } from "@/lib/restaurant/kitchen-printing";
import { tabActorOf } from "@/lib/restaurant/kitchen-request";

/** POST /api/restaurant/kitchen/tickets/print-results — a till reports what printed (printed) and what did not (its claim given back). */
export const POST = withApi(
  { auth: "user", permission: "pos.access", rateLimit: { action: "restaurant:kitchen:print", preset: "browse" } },
  async ({ request, session }) => {
    const body = await validateBody(request, PrintResultBody);
    return successResponse(await recordTicketPrints(await tabActorOf(request, session), body));
  },
);
