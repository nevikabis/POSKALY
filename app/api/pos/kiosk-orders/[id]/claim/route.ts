import { withApi } from "@/lib/api/handler";
import { successResponse } from "@/lib/api/response";
import { validateBody } from "@/lib/api/validate";
import { claimKioskOrder } from "@/lib/kiosk/order-claims";
import { KioskClaimBodySchema } from "@/lib/kiosk/staff-schemas";
import { posActorOf } from "@/lib/pos/pos-actor";

export const POST = withApi<{ id: string }>(
  { auth: "user", permission: "pos.access", rateLimit: { action: "pos:kiosk-orders:claim", preset: "moderate" }, requestScope: true },
  async ({ request, params, session }) => {
    const actor = await posActorOf(request, session);
    const body = await validateBody(request, KioskClaimBodySchema);
    return successResponse({ claim: await claimKioskOrder({ actor, orderId: params.id, ...body }) });
  },
);
