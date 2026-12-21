import "server-only";

import { and, eq, inArray, isNull, sql } from "drizzle-orm";
import { rstDeliveries } from "@/lib/pg/schema";
import type { Tx } from "@/lib/pg/transaction";
import { emitTabUpdated } from "./tab-store";

/**
 * Posmic CG-35 (D-469): what the tab services write on a tab's delivery row in their own transactions, kept apart from
 * the delivery service (deliveries.ts) so the tab's files reach it without a cycle: the items sent (preparing, and an
 * order for later counted as sent), the tab paid (its sale), the tab cancelled; and the branch told (posify has no
 * events: the branch's change counter moves, as a tab's write does, and the board polls it).
 */

type DeliveryRow = typeof rstDeliveries.$inferSelect;

/** Tells the branch's tills and boards a delivery changed, in the change's transaction. */
export async function emitDeliveryUpdated(tx: Tx, row: Pick<DeliveryRow, "locationId">, now: Date): Promise<void> {
  await emitTabUpdated(tx, { locationId: row.locationId }, now);
}

/**
 * A tab's items went to the kitchen (a send, the job at an order's time): a delivery still `received` is `preparing`,
 * and its sending time is kept once (an order for later is not sent again by the job). Nothing for a tab without one.
 */
export async function markDeliverySent(tx: Tx, draftId: string, now: Date): Promise<void> {
  const [row] = await tx
    .update(rstDeliveries)
    .set({
      status: sql`case when ${rstDeliveries.status} = 'received' then 'preparing' else ${rstDeliveries.status} end`,
      firedAt: sql`coalesce(${rstDeliveries.firedAt}, ${now.toISOString()}::timestamptz)`,
      version: sql`${rstDeliveries.version} + 1`,
      updatedAt: now,
    })
    .where(and(eq(rstDeliveries.draftId, draftId), inArray(rstDeliveries.status, ["received", "preparing", "ready"])))
    .returning();
  if (row) await emitDeliveryUpdated(tx, row, now);
}

/** The hand-in's sale key for a delivery (deliveries.ts `handInKeyOf`). */
const HAND_IN_PREFIX = "dlv-";

/**
 * A tab with a delivery was paid (at the till, or at the rider's hand-in): its sale is the delivery's, once. A hand-in's
 * sale (its key `dlv-<id>`, a delivery delivered unpaid) marks it handed in too, by whom and at which register.
 */
export async function recordDeliverySale(tx: Tx, draftId: string, saleId: string, now: Date, sale: { clientRequestId?: string | null; registerId?: string | null; by?: string | null } = {}): Promise<void> {
  const handIn = sale.clientRequestId === `${HAND_IN_PREFIX}${draftId}`;
  const [row] = await tx
    .update(rstDeliveries)
    .set({
      saleId,
      ...(handIn ? { handedInAt: now, handedInBy: sale.by || null, handedInRegisterId: sale.registerId ?? null } : {}),
      version: sql`${rstDeliveries.version} + 1`,
      updatedAt: now,
    })
    .where(and(eq(rstDeliveries.draftId, draftId), isNull(rstDeliveries.saleId)))
    .returning();
  if (row) await emitDeliveryUpdated(tx, row, now);
}

/** A tab with a delivery was cancelled: the delivery is too (one delivered stays delivered). */
export async function cancelDeliveryOfTab(tx: Tx, draftId: string, reason: string | null, now: Date): Promise<void> {
  const [row] = await tx
    .update(rstDeliveries)
    .set({ status: "cancelled", cancelledAt: now, cancelReason: reason ? reason.slice(0, 300) : null, version: sql`${rstDeliveries.version} + 1`, updatedAt: now })
    .where(and(eq(rstDeliveries.draftId, draftId), inArray(rstDeliveries.status, ["received", "preparing", "ready", "failed"])))
    .returning();
  if (row) await emitDeliveryUpdated(tx, row, now);
}
