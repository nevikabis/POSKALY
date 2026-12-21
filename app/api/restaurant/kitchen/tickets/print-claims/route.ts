import { withApi } from "@/lib/api/handler";
import { successResponse } from "@/lib/api/response";
import { validateBody } from "@/lib/api/validate";
import { PrintClaimBody } from "@/lib/restaurant/kitchen-contracts";
import { claimTicketPrints } from "@/lib/restaurant/kitchen-printing";
import { tabActorOf } from "@/lib/restaurant/kitchen-request";

/**
 * POST /api/restaurant/kitchen/tickets/print-claims — a till claims tickets of its register's branch before printing
 * them (by id, or a counter sale's); a ticket another till holds is skipped with the reason. The person at the till only.
 */
export const POST = withApi(
  { auth: "user", permission: "pos.access", rateLimit: { action: "restaurant:kitchen:print", preset: "browse" } },
  async ({ request, session }) => {
    const body = await validateBody(request, PrintClaimBody);
    return successResponse(await claimTicketPrints(await tabActorOf(request, session), body));
  },
);
