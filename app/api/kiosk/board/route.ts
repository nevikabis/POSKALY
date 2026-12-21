import { NextResponse } from "next/server";
import { successResponse } from "@/lib/api/response";
import { listKioskBoardOrders } from "@/lib/kiosk/board";
import { recordKioskHeartbeat } from "@/lib/kiosk/kiosk-auth";
import { requireKiosk, kioskRoute } from "@/lib/kiosk/request";
import { readOrderBoard } from "@/lib/restaurant/order-board";
import { restaurantOn } from "@/lib/restaurant/restaurant-switch";

/**
 * A paired board remains readable while intake is disabled; it has no customer data. rst-t4 (posmic CG-36, D-467): at a
 * restaurant the board is the customers' order board (`board`: Preparing and Ready numbers: counter sales, kiosk orders,
 * pickups and deliveries), read for the device's branch.
 */
export async function GET(request: import("next/server").NextRequest): Promise<NextResponse> {
  return kioskRoute(request, async () => {
    const device = await requireKiosk(request, { kind: "board" });
    await recordKioskHeartbeat(device);
    const board = (await restaurantOn()) ? await readOrderBoard(device.locationId) : null;
    return successResponse({ orders: await listKioskBoardOrders(device), board });
  }, { rate: "browse" });
}
