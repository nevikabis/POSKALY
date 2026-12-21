import { eq, sql } from "drizzle-orm";
import { ctrEventChanges, ctrEvents, cateringMoveAllowed, type CateringChangeKind, type CateringEventStatus } from "@/lib/pg/schema";
import type { Tx } from "@/lib/pg/transaction";
import { ConflictError } from "@/lib/api/errors";
import { audit } from "@/lib/audit";
import { newId } from "@/lib/ids";
import type { CateringActor } from "../catering-actor";
import { lockEventInTx } from "./event-read";

/**
 * BT C1 Catering (D-805; §9.5): the one writer of an event's status, and its change log (`ctr_event_changes`, append-only).
 * Every lane moves an event through `setEventStatusInTx` (C2's close to `closed`, C3's production to `in_production`): a
 * move `CATERING_EVENT_MOVES` does not allow is 409; the same status again does nothing.
 */

/** One line of the event's history, in the caller's transaction. */
export async function recordChangeInTx(
  tx: Tx,
  input: { eventId: string; sessionId?: string | null; kind: CateringChangeKind; detail?: Record<string, unknown>; reason?: string | null },
  actor: Pick<CateringActor, "operator">,
): Promise<void> {
  await tx.insert(ctrEventChanges).values({
    _id: newId(),
    eventId: input.eventId,
    sessionId: input.sessionId ?? null,
    kind: input.kind,
    detail: input.detail ?? {},
    reason: input.reason ? input.reason.slice(0, 300) : null,
    actorId: actor.operator.id || null,
    actorName: actor.operator.name ? actor.operator.name.slice(0, 160) : null,
  });
}

/** Bumps the event's version (every change does: a stale version is 409). */
export async function touchEventInTx(tx: Tx, eventId: string, patch: Partial<typeof ctrEvents.$inferInsert> = {}): Promise<void> {
  await tx
    .update(ctrEvents)
    .set({ ...patch, version: sql`${ctrEvents.version} + 1`, updatedAt: new Date() })
    .where(eq(ctrEvents._id, eventId));
}

const WORDS: Record<CateringEventStatus, string> = {
  inquiry: "an inquiry",
  quoted: "quoted",
  confirmed: "confirmed",
  in_production: "in production",
  served: "served",
  closed: "closed",
  cancelled: "cancelled",
};

/** Moves the event's status (§9.5); writes its change, its audit row and bumps its version. */
export async function setEventStatusInTx(tx: Tx, eventId: string, status: CateringEventStatus, actor: CateringActor, note?: string | null): Promise<void> {
  const row = await lockEventInTx(tx, eventId);
  if (row.status === status) return;
  if (!cateringMoveAllowed(row.status, status)) throw new ConflictError(`This event is ${WORDS[row.status]}: it cannot become ${WORDS[status]}`, { status: row.status });
  const now = new Date();
  const patch: Partial<typeof ctrEvents.$inferInsert> = { status };
  if (status === "cancelled") {
    patch.cancelledAt = now;
    patch.cancelledBy = actor.operator.id || null;
    patch.cancelReason = note ? note.slice(0, 300) : null;
  }
  if (status === "confirmed" && !row.confirmedAt) {
    patch.confirmedAt = now;
    patch.confirmedBy = actor.operator.id || null;
  }
  await touchEventInTx(tx, row._id, patch);
  await recordChangeInTx(tx, { eventId: row._id, kind: status === "cancelled" ? "cancelled" : status === "confirmed" ? "confirmed" : "status", detail: { before: row.status, after: status }, reason: note ?? null }, actor);
  await audit(
    actor.audit,
    { action: "STATUS_CHANGE", resource: "cateringEvent", resourceId: row._id, resourceName: row.number, changes: { before: { status: row.status }, after: { status }, summary: `Event ${row.number} ${WORDS[status]}${note ? `: ${note}` : ""}` } },
    { tx },
  );
}
