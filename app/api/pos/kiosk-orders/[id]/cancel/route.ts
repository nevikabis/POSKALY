import { withApi } from "@/lib/api/handler";
import { successResponse } from "@/lib/api/response";
import { validateBody } from "@/lib/api/validate";
import { KioskCancelBodySchema } from "@/lib/kiosk/staff-schemas";
import { cancelStaffKioskOrder } from "@/lib/kiosk/staff-orders";
import { posActorOf } from "@/lib/pos/pos-actor";

export const POST = withApi<{ id: string }>(
  { auth: "user", permission: "pos.access", rateLimit: { action: "pos:kiosk-orders:cancel", preset: "moderate" }, requestScope: true },
  async ({ request, params, session }) => {
    const actor = await posActorOf(request, session);
    const body = await validateBody(request, KioskCancelBodySchema);
    await cancelStaffKioskOrder({ actor, orderId: params.id, ...body });
    return successResponse({ cancelled: true });
  },
);
