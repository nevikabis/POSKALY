import { ValidationError } from "@/lib/api/errors";
import { withApi } from "@/lib/api/handler";
import { successResponse } from "@/lib/api/response";
import { getStaffKioskOrder } from "@/lib/kiosk/staff-orders";
import { posActorOf } from "@/lib/pos/pos-actor";

/** A staff-only detail: the register query is mandatory so an id never widens scope. */
export const GET = withApi<{ id: string }>(
  { auth: "user", permission: "pos.access", rateLimit: { action: "pos:kiosk-orders:detail", preset: "lenient" } },
  async ({ request, params, session }) => {
    const actor = await posActorOf(request, session);
    const registerId = new URL(request.url).searchParams.get("registerId")?.trim();
    if (!registerId) throw new ValidationError("Choose the register this till is using");
    return successResponse({ order: await getStaffKioskOrder({ actor, registerId, orderId: params.id }) });
  },
);
