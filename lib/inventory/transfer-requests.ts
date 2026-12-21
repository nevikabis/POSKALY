import "server-only";

import { and, count, eq, inArray } from "drizzle-orm";
import * as z from "zod";
import { AuthorizationError, ConflictError, isUniqueViolation, ValidationError } from "@/lib/api/errors";
import { audit, auditCreate } from "@/lib/audit";
import { isValidId, newId } from "@/lib/ids";
import type { InventoryActor, InventoryViewer } from "@/lib/inventory/inventory-actor";
import { MAX_TRANSFER_LINES, TransferLineInputSchema, recordId } from "@/lib/inventory/inventory-schemas";
import { actorOf, idOf, locationNames } from "@/lib/inventory/stock-db";
import { decideTransferRequest, transferAccess } from "@/lib/inventory/transfer-rules";
import {
  CHANGED,
  claimTransferStatus,
  insertTransfer,
  loadTransfer,
  newEvent,
  requireEnds,
  scopeSet,
  snapshotItems,
  transferByRequestKey,
  viewTransfer,
  type TransferDoc,
  type TransferView,
} from "@/lib/inventory/transfers";
import { notifyTransferAnswered, notifyTransferRequested } from "@/lib/notifications/transfer-request-events";
import { db } from "@/lib/pg/client";
import { transfers } from "@/lib/pg/schema";
import { nextDocumentNumberFor } from "@/lib/settings/document-numbers";

/**
 * G3 (branch scope audit): asking another branch for stock. The branch that
 * needs it writes a transfer in `requested` (from the branch that holds it,
 * to its own). The source's senders hear of it (the bell) and answer:
 * approving makes it ready to ship, so the units are promised (G5) and the
 * usual ship and receive follow; declining ends it with a reason. The asking
 * end may withdraw it while it waits. Nothing moves stock until it ships.
 *
 * The workflow rules are lib/inventory/transfer-rules.ts; the transfer
 * document and its views are lib/inventory/transfers.ts.
 */

export const TransferRequestSchema = z.object({
  fromLocationId: recordId,
  toLocationId: recordId,
  items: z.array(TransferLineInputSchema).min(1, "Add at least one item").max(MAX_TRANSFER_LINES),
  note: z.string().trim().max(2000).optional(),
});
export type TransferRequestInput = z.infer<typeof TransferRequestSchema>;

export const TransferAnswerSchema = z.object({ note: z.string().trim().max(2000).optional() });

async function branchName(id: string): Promise<string> {
  return (await locationNames([id])).get(id) ?? "";
}

/** A new request, from the branch that holds the stock to one the asker works at. */
export async function createTransferRequest(
  input: TransferRequestInput & { requestKey?: string },
  actor: InventoryActor,
): Promise<TransferView> {
  if (input.requestKey) {
    const existing = await transferByRequestKey(input.requestKey);
    if (existing) return viewTransfer(await loadTransfer(existing._id, actor), actor);
  }
  await requireEnds(input.fromLocationId, input.toLocationId);
  const decision = decideTransferRequest(input, scopeSet(actor));
  if (!decision.allowed) throw new AuthorizationError(decision.reason);
  const items = await snapshotItems(input.items);
  const number = await nextDocumentNumberFor("transfer", { seedFrom: { column: transfers.number }, locationId: input.fromLocationId });
  const createdBy = actorOf(actor, isValidId);

  let saved: TransferDoc;
  try {
    saved = await insertTransfer(
      {
        _id: newId(),
        number,
        fromLocationId: idOf(input.fromLocationId),
        toLocationId: idOf(input.toLocationId),
        status: "requested",
        note: input.note?.trim() || null,
        createdByUserId: createdBy.userId,
        createdByName: createdBy.name,
        events: [newEvent("requested", actor, input.note ? { note: input.note } : {})],
        requestKey: input.requestKey ?? null,
      },
      items,
    );
  } catch (error) {
    if (input.requestKey && isUniqueViolation(error)) {
      const winner = await transferByRequestKey(input.requestKey);
      if (winner) return viewTransfer(winner, actor);
    }
    throw error;
  }
  await auditCreate(actor.audit, "transfer", saved._id, { number: saved.number, status: saved.status, lines: saved.items.length }, saved.number);
  const [fromName, toName] = await Promise.all([branchName(saved.fromLocationId), branchName(saved.toLocationId)]);
  await notifyTransferRequested({
    id: saved._id,
    number: saved.number,
    fromLocationId: saved.fromLocationId,
    fromName,
    toName,
    requestedBy: actor.name,
    lines: saved.items.length,
  });
  return viewTransfer(saved, actor);
}

type Answer = "approved" | "declined" | "withdrawn";

/** The one status change a waiting request takes, claimed so two answers cannot both land. */
async function answer(id: string, actor: InventoryActor, kind: Answer, note?: string): Promise<TransferView> {
  const current = await loadTransfer(id, actor);
  const access = transferAccess({ fromLocationId: current.fromLocationId, toLocationId: current.toLocationId }, scopeSet(actor));
  if (kind === "withdrawn" ? !access.canWithdrawRequest : !access.canAnswerRequest) {
    throw new AuthorizationError(
      kind === "withdrawn" ? "Only the branch that asked can withdraw this request" : "Only the branch asked for the stock can answer this request",
    );
  }
  if (current.status !== "requested") {
    throw new ValidationError({ status: ["This request has already been answered"] });
  }
  if (kind === "declined" && !note) throw new ValidationError({ note: ["Say why it is declined"] });

  const to = kind === "approved" ? "ready_to_ship" : kind === "declined" ? "declined" : "cancelled";
  const saved = await claimTransferStatus(
    db,
    current._id,
    "requested",
    to,
    [newEvent(kind, actor, note ? { note } : {})],
    to === "cancelled" ? { cancelledAt: new Date() } : {},
  );
  if (!saved) throw new ConflictError(CHANGED);

  await audit(actor.audit, {
    action: "STATUS_CHANGE",
    resource: "transfer",
    resourceId: id,
    resourceName: saved.number,
    changes: { before: { status: "requested" }, after: { status: to }, summary: `Stock request ${saved.number} ${kind}` },
  });
  if (kind !== "withdrawn") {
    await notifyTransferAnswered({
      id: saved._id,
      number: saved.number,
      answer: kind,
      requesterId: saved.createdByUserId ?? null,
      toLocationId: saved.toLocationId,
      fromName: await branchName(saved.fromLocationId),
      answeredBy: actor.name,
      ...(note ? { note } : {}),
    });
  }
  return viewTransfer(saved, actor);
}

/** The source will send it: the request becomes a transfer ready to ship. */
export const approveTransferRequest = (id: string, actor: InventoryActor, note?: string) => answer(id, actor, "approved", note);

/** The source will not send it; a reason is required, and the asker reads it. */
export const declineTransferRequest = (id: string, actor: InventoryActor, note?: string) => answer(id, actor, "declined", note);

/** The asking end no longer needs it. */
export const withdrawTransferRequest = (id: string, actor: InventoryActor, note?: string) => answer(id, actor, "withdrawn", note);

/** Requests waiting on the viewer's branches to answer: the Transfers page's inbox line. */
export async function countRequestsWaiting(viewer: Pick<InventoryViewer, "scope">): Promise<number> {
  const ids = viewer.scope.locationIds;
  const [row] = await db
    .select({ count: count() })
    .from(transfers)
    .where(and(eq(transfers.status, "requested"), ids === null ? undefined : inArray(transfers.fromLocationId, ids.map(idOf))));
  return row?.count ?? 0;
}
