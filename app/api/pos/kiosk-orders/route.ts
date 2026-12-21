import { withApi } from "@/lib/api/handler";
import { successResponse } from "@/lib/api/response";
import { ValidationError } from "@/lib/api/errors";
import { posActorOf } from "@/lib/pos/pos-actor";
import { listStaffKioskOrders } from "@/lib/kiosk/staff-orders";

/** GET /api/pos/kiosk-orders — the actual operator's branch-scoped till queue. */
export const GET = withApi(
  { auth: "user", permission: "pos.access", rateLimit: { action: "pos:kiosk-orders", preset: "lenient" } },
  async ({ request, session }) => {
    const actor = await posActorOf(request, session);
    const query = new URL(request.url).searchParams;
    const registerId = query.get("registerId")?.trim();
    if (!registerId) throw new ValidationError("Choose the register this till is using");
    const statuses = query.get("status")?.split(",").map((value) => value.trim()).filter(Boolean) ?? [];
    return successResponse({ orders: await listStaffKioskOrders({ actor, registerId, search: query.get("search"), businessDate: query.get("date"), statuses }) });
  },
);
