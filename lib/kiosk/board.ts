import "server-only";

import { and, asc, eq, inArray } from "drizzle-orm";
import { getDb } from "@/lib/pg/client";
import { kioskOrders } from "@/lib/pg/schema";
import type { KioskDeviceDto } from "./contracts";

export interface KioskBoardOrder {
  ticket: string;
  businessDate: string;
}

/** The public board intentionally exposes no order id, name, money, or staff data. */
export async function listKioskBoardOrders(device: KioskDeviceDto): Promise<KioskBoardOrder[]> {
  const rows = await getDb()
    .select({ ticket: kioskOrders.ticket, businessDate: kioskOrders.businessDate })
    .from(kioskOrders)
    .where(and(eq(kioskOrders.locationId, device.locationId), inArray(kioskOrders.status, ["paid", "ready"])))
    .orderBy(asc(kioskOrders.businessDate), asc(kioskOrders.paidAt), asc(kioskOrders.ticket))
    .limit(200);
  return rows;
}
