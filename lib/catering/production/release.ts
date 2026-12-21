import { and, eq } from "drizzle-orm";
import { ctrProductionRuns } from "@/lib/pg/schema";
import type { Tx } from "@/lib/pg/transaction";
import { isValidId } from "@/lib/ids";

/**
 * BT Catering C3 (D-807; docs/business-types/19-catering.md §৫ "একটা session বাতিল বা সরানো", §৯.5): a session cancelled or
 * moved to another day gives up its cooking. Called by C1's session cancel and move, inside their transaction.
 *
 * A run not issued (`planned`) is voided: nothing left stock, and a moved session is planned again for its new day. An issued
 * or closed run stays as it is: its ingredients left stock (the kitchen closes it with what came back). Calling it again does
 * nothing more.
 */
export async function releaseSessionProduction(tx: Tx, sessionId: string): Promise<void> {
  if (!isValidId(sessionId)) return;
  const now = new Date();
  await tx
    .update(ctrProductionRuns)
    .set({ status: "void", voidedAt: now, voidReason: "The session was cancelled or moved", updatedAt: now })
    .where(and(eq(ctrProductionRuns.sessionId, sessionId.toLowerCase()), eq(ctrProductionRuns.status, "planned")));
}
