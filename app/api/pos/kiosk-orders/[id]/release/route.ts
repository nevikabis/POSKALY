import { withApi } from "@/lib/api/handler";
import { successResponse } from "@/lib/api/response";
import { validateBody } from "@/lib/api/validate";
import { releaseKioskClaim } from "@/lib/kiosk/order-claims";
import { KioskClaimMutationBodySchema } from "@/lib/kiosk/staff-schemas";
import { posActorOf } from "@/lib/pos/pos-actor";

export const POST = withApi<{ id: string }>(
  { auth: "user", permission: "pos.access", rateLimit: { action: "pos:kiosk-orders:release", preset: "moderate" }, requestScope: true },
  async ({ request, params, session }) => {
    const actor = await posActorOf(request, session);
    const body = await validateBody(request, KioskClaimMutationBodySchema);
    await releaseKioskClaim({ actor, orderId: params.id, ...body });
    return successResponse({ released: true });
  },
);
