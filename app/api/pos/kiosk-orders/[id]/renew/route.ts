import { withApi } from "@/lib/api/handler";
import { successResponse } from "@/lib/api/response";
import { validateBody } from "@/lib/api/validate";
import { renewKioskClaim } from "@/lib/kiosk/order-claims";
import { KioskClaimMutationBodySchema } from "@/lib/kiosk/staff-schemas";
import { posActorOf } from "@/lib/pos/pos-actor";

export const POST = withApi<{ id: string }>(
  { auth: "user", permission: "pos.access", rateLimit: { action: "pos:kiosk-orders:renew", preset: "lenient" }, requestScope: true },
  async ({ request, params, session }) => {
    const actor = await posActorOf(request, session);
    const body = await validateBody(request, KioskClaimMutationBodySchema);
    return successResponse({ claim: await renewKioskClaim({ actor, orderId: params.id, ...body }) });
  },
);
