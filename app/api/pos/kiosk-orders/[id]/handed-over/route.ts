import { withApi } from "@/lib/api/handler";
import { successResponse } from "@/lib/api/response";
import { validateBody } from "@/lib/api/validate";
import { fulfillKioskOrder } from "@/lib/kiosk/fulfillment";
import { KioskFulfillmentBodySchema } from "@/lib/kiosk/staff-schemas";
import { posActorOf } from "@/lib/pos/pos-actor";

export const POST = withApi<{ id: string }>(
  { auth: "user", permission: "pos.access", rateLimit: { action: "pos:kiosk-orders:handed-over", preset: "moderate" }, requestScope: true },
  async ({ request, params, session }) => {
    const actor = await posActorOf(request, session);
    const body = await validateBody(request, KioskFulfillmentBodySchema);
    return successResponse({ order: await fulfillKioskOrder({ actor, orderId: params.id, action: "hand_over", ...body }) });
  },
);
