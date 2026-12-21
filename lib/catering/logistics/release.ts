import { and, eq, notExists, sql } from "drizzle-orm";
import { cateringEquipmentAllocations, cateringEquipmentReturns, cateringSessionStaff } from "@/lib/pg/schema";
import type { Tx } from "@/lib/pg/transaction";

/**
 * BT Catering lane C4 (D-808; 19-catering.md §৫ "একটা session বাতিল বা সরানো", §9.5): C1's session cancel or move calls this
 * inside its own transaction (C1 audits the cancel or the move).
 *
 * - Every active equipment allocation of the session from which nothing has come back yet is `released`: it holds nothing any
 *   more, so the same things are free for other events at once. A moved session allocates again for its new day, and that
 *   allocation is checked against what is free then (the "re-checked" of §৫).
 * - An allocation some of which already came back stays active: the rest is physically out and still has to be returned.
 * - Every active staff row of the session is `released` (the roster shift it named is HR's and stays as it is).
 * - The session's vehicle, driver and departure are C1's columns and are left alone (a cancelled session's are not read by
 *   the reports; a moved session's are changed on its logistics tab).
 *
 * Running it twice changes nothing more.
 */
export async function releaseSessionLogistics(tx: Tx, sessionId: string): Promise<void> {
  const now = new Date();
  await tx
    .update(cateringEquipmentAllocations)
    .set({ status: "released", releasedAt: now })
    .where(
      and(
        eq(cateringEquipmentAllocations.sessionId, sessionId),
        eq(cateringEquipmentAllocations.status, "active"),
        notExists(tx.select({ one: sql`1` }).from(cateringEquipmentReturns).where(eq(cateringEquipmentReturns.allocationId, cateringEquipmentAllocations._id))),
      ),
    );
  await tx
    .update(cateringSessionStaff)
    .set({ status: "released", releasedAt: now })
    .where(and(eq(cateringSessionStaff.sessionId, sessionId), eq(cateringSessionStaff.status, "active")));
}
