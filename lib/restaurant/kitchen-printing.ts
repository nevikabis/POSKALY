import "server-only";

import { and, asc, eq, gte, inArray, isNull, lte, or, sql } from "drizzle-orm";
import { AuthorizationError, ValidationError } from "@/lib/api/errors";
import { canAccessLocation } from "@/lib/access/scope";
import { db } from "@/lib/pg/client";
import { rstKitchenTickets } from "@/lib/pg/schema";
import { withTransaction } from "@/lib/pg/transaction";
import { loadTillRegister } from "@/lib/pos/register-session";
import { withItems, type KitchenTicketView } from "./kitchen";
import { bumpBranchChanges } from "./notify";
import type { TabActor } from "./restaurant-actor";
import { ACTIVE_TICKET_STATUSES, KITCHEN_PRINT, KITCHEN_PRINT_BATCH, isUnprinted } from "./restaurant-values";
import { isId, mayDo, scopeOfActor } from "./tab-store";

/**
 * CG-KP (D-473): kitchen tickets printed exactly once, by whichever till prints them.
 *
 * A ticket of a printing station (its output a printer, alone or beside its screen) is written `waiting` (kitchen.ts
 * `writeTickets`). A till prints it only after claiming it here: the claim is one conditional write (the ticket still
 * waiting, and no other till holding a live claim), so two tills asking at once get it once, and the loser is told who
 * holds it. The till then reports what printed (`printed`, the till and the time) and what did not (its claim given
 * back, so a retry, its own or another till's, may take it). A claim older than `KITCHEN_PRINT.claimLeaseSeconds` (a till
 * closed or cut off mid-print) may be taken again: the kitchen gets a second slip rather than none.
 *
 * Who prints: the till that sent the ticket (a tab's send, a void, a counter sale, a QR order confirmed there, a re-fire
 * at the till) claims its own at once, as it printed them before; the branch's printing till (Settings → Restaurant's
 * `printTills`) prints the rest, those made where no till prints: a QR order confirmed on Restaurant → Tables or sent
 * straight to the kitchen (D-468), a re-fire on the kitchen display, an Android till's send. A ticket still waiting a
 * minute after it was fired is marked "not printed" (`isUnprinted`), read, not written.
 *
 * In this app: a browser till (no paired till device) names its register in the body; the person must work it there
 * (`loadTillRegister`). A printed ticket moves the branch's change counter (notify.ts) instead of Posmic's event.
 */

export interface PrintClaimInput {
  registerId: unknown;
  /** The tickets to claim; or `saleId`: every ticket of that counter sale still waiting (the till that rang it up). */
  ticketIds?: unknown;
  saleId?: unknown;
}

export type PrintSkipReason = "printed" | "claimed" | "not_printing" | "not_found";

export interface PrintClaimResult {
  /** The tickets this till now holds, to print. */
  claimed: KitchenTicketView[];
  /** Those it does not: printed already, another till's live claim, a station that prints nothing, or none of its branch's. */
  skipped: Array<{ id: string; reason: PrintSkipReason }>;
}

export interface PrintResultInput {
  registerId: unknown;
  printed?: unknown;
  failed?: unknown;
}

/** The ids asked for, lower case, once each; at most `KITCHEN_PRINT_BATCH`. */
function ticketIdsOf(value: unknown, field: string, { required }: { required: boolean }): string[] {
  if (value === undefined || value === null) {
    if (required) throw new ValidationError({ [field]: ["Name the tickets"] });
    return [];
  }
  if (!Array.isArray(value) || value.some((id) => !isId(typeof id === "string" ? id.toLowerCase() : id))) throw new ValidationError({ [field]: ["Ticket ids only"] });
  const ids = [...new Set(value.map((id) => String(id).toLowerCase()))];
  if (ids.length > KITCHEN_PRINT_BATCH) throw new ValidationError({ [field]: [`At most ${KITCHEN_PRINT_BATCH} tickets at once`] });
  if (required && ids.length === 0) throw new ValidationError({ [field]: ["Name the tickets"] });
  return ids;
}

/**
 * The tickets a claim names: its ids, or (`saleId`) the counter sale's tickets at the branch still waiting for paper, so
 * the till that rang the sale up claims them without reading the kitchen's list. One of the two, never both.
 */
async function claimedIdsOf(input: PrintClaimInput, locationId: string): Promise<string[]> {
  const bySale = input.saleId !== undefined && input.saleId !== null;
  if (bySale === (input.ticketIds !== undefined && input.ticketIds !== null)) throw new ValidationError({ ticketIds: ["Name the tickets, or the sale"] });
  if (!bySale) return ticketIdsOf(input.ticketIds, "ticketIds", { required: true });
  const saleId = typeof input.saleId === "string" ? input.saleId.toLowerCase() : "";
  if (!isId(saleId)) throw new ValidationError({ saleId: ["Name the sale by its id"] });
  const rows = await db
    .select({ id: rstKitchenTickets._id })
    .from(rstKitchenTickets)
    .where(and(eq(rstKitchenTickets.saleId, saleId), eq(rstKitchenTickets.locationId, locationId), eq(rstKitchenTickets.printStatus, "waiting")))
    .orderBy(asc(rstKitchenTickets.firedAt), asc(rstKitchenTickets._id))
    .limit(KITCHEN_PRINT_BATCH);
  return rows.map((row) => row.id);
}

/**
 * The till that prints: its register, active at an active branch that sells at the counter, which the person works (the
 * till's right there, G6; a paired till's own register only). Its branch is the only one whose tickets it prints.
 */
async function printingTill(actor: Pick<TabActor, "operator" | "registerId">, registerId: unknown): Promise<{ registerId: string; locationId: string }> {
  if (typeof registerId !== "string" || !isId(registerId.toLowerCase())) throw new ValidationError({ registerId: ["Name the till's register"] });
  const id = registerId.toLowerCase();
  if (actor.registerId && actor.registerId !== id) throw new AuthorizationError("A paired till prints for its own register");
  const operator = { ...actor.operator, permissions: [...actor.operator.permissions] };
  const { locationId } = await loadTillRegister(id, operator);
  if (!mayDo({ operator }, "pos.access")) throw new AuthorizationError("You cannot work the till here");
  return { registerId: id, locationId };
}

/**
 * CG-KP (D-473): a till claims tickets of its register's branch to print them. A ticket is claimed when it still waits
 * for paper and no other till holds a live claim on it (none, the same till's again, or one older than the lease); the
 * claims count (`print_attempts`). The answer is the tickets claimed, with their items, and why each other one was not.
 */
export async function claimTicketPrints(actor: Pick<TabActor, "operator" | "registerId">, input: PrintClaimInput, options: { now?: Date } = {}): Promise<PrintClaimResult> {
  const till = await printingTill(actor, input.registerId);
  const ids = await claimedIdsOf(input, till.locationId);
  if (ids.length === 0) return { claimed: [], skipped: [] };
  const now = options.now ?? new Date();
  const leaseEnd = new Date(now.getTime() - KITCHEN_PRINT.claimLeaseSeconds * 1000);
  const claimedIds = await withTransaction("restaurant.kitchen.print.claim", async (tx) => {
    const rows = await tx
      .update(rstKitchenTickets)
      .set({ printClaimedBy: till.registerId, printClaimedAt: now, printAttempts: sql`${rstKitchenTickets.printAttempts} + 1`, updatedAt: now })
      .where(
        and(
          inArray(rstKitchenTickets._id, ids),
          eq(rstKitchenTickets.locationId, till.locationId),
          eq(rstKitchenTickets.printStatus, "waiting"),
          or(isNull(rstKitchenTickets.printClaimedBy), eq(rstKitchenTickets.printClaimedBy, till.registerId), lte(rstKitchenTickets.printClaimedAt, leaseEnd)),
        ),
      )
      .returning({ id: rstKitchenTickets._id });
    return new Set(rows.map((row) => row.id));
  });
  const rows = await db.select().from(rstKitchenTickets).where(and(inArray(rstKitchenTickets._id, ids), eq(rstKitchenTickets.locationId, till.locationId)));
  const byId = new Map(rows.map((row) => [row._id, row]));
  const claimed = await withItems(
    db,
    ids.filter((id) => claimedIds.has(id) && byId.has(id)).map((id) => byId.get(id)!),
  );
  const skipped = ids
    .filter((id) => !claimedIds.has(id))
    .map((id): { id: string; reason: PrintSkipReason } => {
      const row = byId.get(id);
      if (!row) return { id, reason: "not_found" };
      if (row.printStatus === "printed") return { id, reason: "printed" };
      if (row.printStatus === "none") return { id, reason: "not_printing" };
      return { id, reason: "claimed" };
    });
  return { claimed, skipped };
}

/**
 * CG-KP (D-473): a till reports its paper. Printed tickets are `printed` (by this till, now), whoever's claim they were
 * under: a print is a print, a reprint of one never printed included; one printed already stays as it was. A failed
 * print gives back this till's own claim, so the ticket may be claimed again. The kitchen display and the tables hear
 * each ticket printed (`kds.ticket.updated`), and its "not printed" mark goes.
 */
export async function recordTicketPrints(actor: Pick<TabActor, "operator" | "registerId">, input: PrintResultInput, options: { now?: Date } = {}): Promise<{ printed: string[]; released: string[] }> {
  const till = await printingTill(actor, input.registerId);
  const printedIds = ticketIdsOf(input.printed, "printed", { required: false });
  const failedIds = ticketIdsOf(input.failed, "failed", { required: false }).filter((id) => !printedIds.includes(id));
  if (printedIds.length === 0 && failedIds.length === 0) throw new ValidationError({ printed: ["Name the tickets printed or not"] });
  const now = options.now ?? new Date();
  return withTransaction("restaurant.kitchen.print.result", async (tx) => {
    const printed =
      printedIds.length > 0
        ? await tx
            .update(rstKitchenTickets)
            .set({ printStatus: "printed", printedAt: now, printedBy: till.registerId, printClaimedBy: null, printClaimedAt: null, updatedAt: now })
            .where(and(inArray(rstKitchenTickets._id, printedIds), eq(rstKitchenTickets.locationId, till.locationId), eq(rstKitchenTickets.printStatus, "waiting")))
            .returning({ _id: rstKitchenTickets._id })
        : [];
    const released =
      failedIds.length > 0
        ? await tx
            .update(rstKitchenTickets)
            .set({ printClaimedBy: null, printClaimedAt: null, updatedAt: now })
            .where(
              and(
                inArray(rstKitchenTickets._id, failedIds),
                eq(rstKitchenTickets.locationId, till.locationId),
                eq(rstKitchenTickets.printStatus, "waiting"),
                eq(rstKitchenTickets.printClaimedBy, till.registerId),
              ),
            )
            .returning({ id: rstKitchenTickets._id })
        : [];
    // The kitchen display and the tables lose the ticket's "not printed" mark.
    if (printed.length > 0) await bumpBranchChanges(tx, till.locationId, now);
    return { printed: printed.map((row) => row._id), released: released.map((row) => row.id) };
  });
}

export interface PrintQueueView {
  /** The branch's tickets still waiting for paper, oldest first, fired within `KITCHEN_PRINT.markWindowHours`. */
  tickets: KitchenTicketView[];
  /** The server's clock, for the "not printed" marks and the printing till's grace. */
  now: Date;
}

/** The most tickets the print queue answers: a branch's paper backlog is a handful, never hundreds. */
export const PRINT_QUEUE_LIMIT = 200;

/**
 * CG-KP (D-473): a branch's tickets waiting for paper, the kitchen still making them, fired within the last
 * `KITCHEN_PRINT.markWindowHours` hours, oldest first: the printing till's queue, and what Restaurant → Tables marks
 * "not printed" (`isUnprinted`). Read by whoever works the branch's till, its kitchen or its floor.
 */
export async function listPrintQueue(actor: Pick<TabActor, "operator">, query: { locationId: string }, options: { now?: Date } = {}): Promise<PrintQueueView> {
  if (!canAccessLocation(scopeOfActor(actor), query.locationId)) throw new AuthorizationError("You do not work at this branch");
  const now = options.now ?? new Date();
  const since = new Date(now.getTime() - KITCHEN_PRINT.markWindowHours * 3_600_000);
  const rows = await db
    .select()
    .from(rstKitchenTickets)
    .where(
      and(
        eq(rstKitchenTickets.locationId, query.locationId),
        eq(rstKitchenTickets.printStatus, "waiting"),
        gte(rstKitchenTickets.firedAt, since),
        inArray(rstKitchenTickets.status, [...ACTIVE_TICKET_STATUSES]),
      ),
    )
    .orderBy(asc(rstKitchenTickets.firedAt), asc(rstKitchenTickets._id))
    .limit(PRINT_QUEUE_LIMIT);
  return { tickets: await withItems(db, rows), now };
}

/** CG-KP (D-473): the queue's tickets marked "not printed" now. */
export function unprintedOf(queue: PrintQueueView): KitchenTicketView[] {
  return queue.tickets.filter((ticket) => isUnprinted(ticket, queue.now));
}
