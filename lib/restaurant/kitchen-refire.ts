import "server-only";

import { and, eq } from "drizzle-orm";
import { AuthorizationError, ConflictError, ValidationError } from "@/lib/api/errors";
import { auditInTransaction } from "@/lib/audit";
import { newId } from "@/lib/ids";
import { db } from "@/lib/pg/client";
import { rstKitchenRefires, rstKitchenTickets } from "@/lib/pg/schema";
import { withTransaction } from "@/lib/pg/transaction";
import { readKitchenTicket, sentItemsOfLines, ticketsOfRefire, writeTickets, type FireItem, type KitchenTicketView } from "./kitchen";
import { screenAuditMetadataOf, staffIdOf } from "./kitchen-screen";
import { bumpBranchChanges } from "./notify";
import type { TabActor } from "./restaurant-actor";
import { uniqueClashOf } from "./restaurant-actor";
import { RESTAURANT_AUDIT } from "./restaurant-audit";
import { ACTIVE_TICKET_STATUSES, isRefireReason, isTicketPriority, type RefireReason, type TicketPriority } from "./restaurant-values";
import { mayDo, requireTab } from "./tab-store";

/**
 * A kitchen ticket's priority and re-fires (Posmic CG-10, D-460).
 *
 * Priority: normal or rush. A tab's send sets it (tab-lines.ts `sendTab`); the kitchen display toggles it on a ticket
 * still on the board. Rush tickets sort first and stand out; the printed ticket says RUSH. Each change moves the
 * branch's change counter and is a line in the Activity log, in its own transaction.
 *
 * Re-fire: items already sent are made again (made wrong, dropped, sent back, gone cold), as a new ticket of kind
 * `refire` with the reason, to the station that made them, under the branch's next order number. The bill and the
 * stock do not change (a re-fire writes no sale line, no tab line and no stock movement), every re-fire is a row of
 * `rst_kitchen_refires` and a line in the Activity log, and the printed ticket says RE-FIRE. From the display: one
 * ticket's items (all not voided by default). From the till: a tab's sent lines, each to the stations whose order
 * tickets had it.
 *
 * Like a tab's send (`rst_tab_sends`), a re-fire carries the device's request key: the same key again answers that
 * re-fire's tickets and makes none, so a till or a screen whose answer was lost asks again safely.
 *
 * In this app: the audit entry commits with the re-fire (Posmic writes it after); a paired kitchen screen is no member of
 * staff, so its re-fire names nobody as `refired_by` (the Activity log's actor is the system) and its entry's metadata
 * carries the screen's id and name.
 */

const REQUEST_KEY = /^[A-Za-z0-9_-]{8,64}$/;
const NOTE_MAX = 200;

const idOf = (value: unknown): string => String(value ?? "").trim().toLowerCase();

function keyOf(value: unknown): string | null {
  if (value === undefined || value === null || value === "") return null;
  if (typeof value !== "string" || !REQUEST_KEY.test(value)) throw new ValidationError({ clientRequestId: ["The request key is malformed"] });
  return value;
}

function reasonOf(value: unknown): RefireReason {
  if (!isRefireReason(value)) throw new ValidationError({ reason: ["Choose why it is made again"] });
  return value;
}

function noteOf(value: unknown): string | null {
  const text = typeof value === "string" ? value.trim() : "";
  return text ? text.slice(0, NOTE_MAX) : null;
}

function priorityOf(value: unknown, fallback: TicketPriority): TicketPriority {
  if (value === undefined || value === null) return fallback;
  if (!isTicketPriority(value)) throw new ValidationError({ priority: ["Choose normal or rush"] });
  return value;
}

/** What a re-fire was made from: a ticket on the display, or a tab's lines at the till (no ticket). */
interface RefireSource {
  locationId: string;
  ticketId: string | null;
  draftId: string | null;
}

/**
 * The re-fire a request key already made, answered as it was (`replayed`), but only to the request it was made for: the
 * key is unique across branches, so a key another ticket, tab or branch took is a 409 that says nothing of that re-fire.
 * The caller has read the source (ticket or tab) with its own right to the branch before it asks.
 */
async function refireByKey(key: string | null, source: RefireSource): Promise<{ tickets: KitchenTicketView[]; replayed: true } | null> {
  if (!key) return null;
  const [found] = await db
    .select({ id: rstKitchenRefires._id, locationId: rstKitchenRefires.locationId, ticketId: rstKitchenRefires.ticketId, draftId: rstKitchenRefires.draftId })
    .from(rstKitchenRefires)
    .where(eq(rstKitchenRefires.clientRequestId, key))
    .limit(1);
  if (!found) return null;
  if (found.locationId !== source.locationId || found.ticketId !== source.ticketId || found.draftId !== source.draftId) {
    throw new ConflictError("This request key was used for another re-fire");
  }
  return { tickets: await ticketsOfRefire(found.id), replayed: true };
}

interface RefireWrite {
  locationId: string;
  label: string;
  draftId: string | null;
  saleId: string | null;
  sourceTicketId: string | null;
  key: string | null;
  reason: RefireReason;
  note: string | null;
  priority: TicketPriority;
  byStation: Map<string, FireItem[]>;
}

/** Writes the re-fire's row, its tickets and its Activity log line in one transaction; a key another request took first answers that one. */
async function writeRefire(actor: Pick<TabActor, "operator" | "audit">, write: RefireWrite, now: Date): Promise<{ tickets: KitchenTicketView[]; replayed: boolean }> {
  const by = staffIdOf(actor.operator);
  try {
    const tickets = await withTransaction("restaurant.kitchen.refire", async (tx) => {
      const refireId = newId();
      await tx.insert(rstKitchenRefires).values({
        _id: refireId,
        locationId: write.locationId,
        ticketId: write.sourceTicketId,
        draftId: write.draftId,
        clientRequestId: write.key,
        reason: write.reason,
        note: write.note,
        refiredBy: by,
        refiredAt: now,
      });
      // writeTickets moves the branch's change counter: the board and the tabs holding these items hear it.
      const written = await writeTickets(
        tx,
        {
          locationId: write.locationId,
          label: write.label,
          draftId: write.draftId,
          saleId: write.saleId,
          kind: "refire",
          firedBy: by,
          now,
          priority: write.priority,
          refire: { id: refireId, reason: write.reason, note: write.note },
        },
        write.byStation,
      );
      const items = written.flatMap((ticket) => ticket.lines.map((line) => `${Number(line.qty)} × ${line.name}`));
      await auditInTransaction(tx, actor.audit, {
        action: "CREATE",
        resource: RESTAURANT_AUDIT.kitchenTicket,
        resourceId: written[0]?.id ?? refireId,
        resourceName: write.label,
        changes: {
          after: { refireId, reason: write.reason, note: write.note, priority: write.priority, tickets: written.map((ticket) => ({ id: ticket.id, number: ticket.number, stationId: ticket.stationId })), items },
          summary: `Re-fired to the kitchen (${write.reason}${write.note ? `: ${write.note}` : ""}): ${items.join(", ")}`,
        },
        metadata: { sourceTicketId: write.sourceTicketId, tabId: write.draftId, saleId: write.saleId, ...screenAuditMetadataOf(actor.operator) },
      });
      return written;
    });
    return { tickets, replayed: false };
  } catch (error) {
    // The same re-fire sent twice at once: the first one stands.
    if (uniqueClashOf(error) === "rst_kitchen_refires_request_key") {
      const replay = await refireByKey(write.key, { locationId: write.locationId, ticketId: write.sourceTicketId, draftId: write.draftId });
      if (replay) return replay;
    }
    throw error;
  }
}

/**
 * Re-fires a ticket's items from the kitchen display (the cook's `restaurant.kitchen`, or the floor's
 * `restaurant.tables`): those named, else every item not voided, to the ticket's station as a new ticket. A void ticket
 * is not re-fired. Its priority is the one asked, else the first ticket's.
 */
export async function refireKitchenTicket(
  actor: Pick<TabActor, "operator" | "audit">,
  ticketId: string,
  input: { itemIds?: readonly unknown[] | null; reason: unknown; note?: unknown; priority?: unknown; clientRequestId?: unknown },
  options: { now?: Date } = {},
): Promise<{ tickets: KitchenTicketView[]; replayed: boolean }> {
  if (!mayDo(actor, "restaurant.kitchen") && !mayDo(actor, "restaurant.tables")) throw new AuthorizationError("You cannot re-fire kitchen tickets");
  const key = keyOf(input.clientRequestId);
  const ticket = await readKitchenTicket(actor, idOf(ticketId));
  const replay = await refireByKey(key, { locationId: ticket.locationId, ticketId: ticket.id, draftId: ticket.tabId });
  if (replay) return replay;
  const reason = reasonOf(input.reason);
  if (ticket.kind === "void") throw new ConflictError("A void ticket is not made again", { kind: ticket.kind });
  const named = input.itemIds && input.itemIds.length > 0 ? new Set(input.itemIds.map(idOf)) : null;
  const lines = ticket.lines.filter((line) => line.status !== "void" && (!named || named.has(line.id)));
  if (named && lines.length !== named.size) throw new ValidationError({ itemIds: ["Choose items of this ticket that were not voided"] });
  if (lines.length === 0) throw new ValidationError({ itemIds: ["Nothing on this ticket to make again"] });
  const byStation = new Map<string, FireItem[]>([
    [
      ticket.stationId,
      lines.map((line) => ({
        productId: line.productId ?? "",
        variantId: line.variantId,
        name: line.name,
        qty: line.qty,
        modifiers: line.modifiers,
        note: line.note,
        prepInstructions: line.prepInstructions,
        allergens: line.allergens,
        dietary: line.dietary,
        seat: line.seat,
        // The course it was sent in.
        course: line.course,
      })),
    ],
  ]);
  return writeRefire(
    actor,
    {
      locationId: ticket.locationId,
      label: ticket.label,
      draftId: ticket.tabId,
      saleId: ticket.saleId,
      sourceTicketId: ticket.id,
      key,
      reason,
      note: noteOf(input.note),
      priority: priorityOf(input.priority, ticket.priority),
      byStation,
    },
    options.now ?? new Date(),
  );
}

/**
 * Re-fires a tab's sent lines from the till (`restaurant.tables`): each line's items as its order tickets carried them,
 * to the stations that made them, all of the line or `qty` of it (a combo's parts in proportion). The tab itself is not
 * written: no version is claimed and its bill stays as it is.
 */
export async function refireTabLines(
  actor: TabActor,
  tabId: string,
  input: { lines: ReadonlyArray<{ lineId: unknown; qty?: unknown }>; reason: unknown; note?: unknown; priority?: unknown; clientRequestId?: unknown },
  options: { now?: Date } = {},
): Promise<{ tickets: KitchenTicketView[]; replayed: boolean }> {
  if (!mayDo(actor, "restaurant.tables")) throw new AuthorizationError("You cannot take tables' orders");
  const key = keyOf(input.clientRequestId);
  const tab = await requireTab(actor, tabId);
  const replay = await refireByKey(key, { locationId: tab.locationId, ticketId: null, draftId: tab.id });
  if (replay) return replay;
  const reason = reasonOf(input.reason);
  if (tab.status !== "open") throw new ConflictError("The tab is closed", { status: tab.status });
  if (!Array.isArray(input.lines) || input.lines.length === 0) throw new ValidationError({ lines: ["Choose the items to make again"] });
  const asked = input.lines.map((entry) => {
    const line = tab.lines.find((candidate) => candidate.id === idOf(entry?.lineId));
    if (!line || (line.status !== "sent" && line.status !== "fulfilled") || !line.kitchenLineId) throw new ValidationError({ lines: ["Only items already sent to the kitchen are made again"] });
    const qty = entry.qty === undefined || entry.qty === null ? line.qty : Number(entry.qty);
    if (!Number.isFinite(qty) || qty <= 0 || qty > line.qty) throw new ValidationError({ lines: [`${line.name}: make again from 1 to ${line.qty}`] });
    return { line, qty };
  });
  const sent = await sentItemsOfLines(db, [...new Set(asked.map((entry) => entry.line.kitchenLineId!))]);
  const byStation = new Map<string, FireItem[]>();
  for (const { line, qty } of asked) {
    const share = qty / line.qty;
    // The line's items on its first order ticket at each station (a split line's parts share its tickets).
    const seen = new Set<string>();
    for (const each of sent.filter((row) => row.draftLineId === line.kitchenLineId)) {
      const slot = `${each.stationId}:${each.item.name}`;
      if (seen.has(slot)) continue;
      seen.add(slot);
      const items = byStation.get(each.stationId) ?? [];
      items.push({
        productId: each.item.productId ?? "",
        variantId: each.item.variantId,
        name: each.item.name,
        qty: Math.round(each.item.qty * share * 1e6) / 1e6 || each.item.qty,
        modifiers: each.item.modifiers,
        note: each.item.note,
        draftLineId: each.draftLineId,
        prepInstructions: each.item.prepInstructions,
        allergens: each.item.allergens,
        dietary: each.item.dietary,
        seat: each.item.seat,
        course: each.item.course,
      });
      byStation.set(each.stationId, items);
    }
  }
  if (byStation.size === 0) throw new ValidationError({ lines: ["No kitchen station made these items"] });
  return writeRefire(
    actor,
    { locationId: tab.locationId, label: tab.label, draftId: tab.id, saleId: null, sourceTicketId: null, key, reason, note: noteOf(input.note), priority: priorityOf(input.priority, "normal"), byStation },
    options.now ?? new Date(),
  );
}

/**
 * Sets a ticket's priority from the kitchen display (`restaurant.kitchen`, or the floor's `restaurant.tables`): a ticket
 * still on the board only. The same priority again is answered as it stands.
 */
export async function setKitchenTicketPriority(
  actor: Pick<TabActor, "operator" | "audit">,
  ticketId: string,
  input: { priority: unknown },
  options: { now?: Date } = {},
): Promise<KitchenTicketView> {
  if (!mayDo(actor, "restaurant.kitchen") && !mayDo(actor, "restaurant.tables")) throw new AuthorizationError("You cannot change kitchen tickets");
  if (!isTicketPriority(input.priority)) throw new ValidationError({ priority: ["Choose normal or rush"] });
  const priority = input.priority;
  const ticket = await readKitchenTicket(actor, idOf(ticketId));
  if (ticket.priority === priority) return ticket;
  // An accepted ticket is still on the board.
  if (!(ACTIVE_TICKET_STATUSES as readonly string[]).includes(ticket.status)) throw new ConflictError(`This ticket is already ${ticket.status}`, { status: ticket.status });
  const now = options.now ?? new Date();
  await withTransaction("restaurant.kitchen.priority", async (tx) => {
    const [moved] = await tx
      .update(rstKitchenTickets)
      .set({ priority, updatedAt: now })
      .where(and(eq(rstKitchenTickets._id, ticket.id), eq(rstKitchenTickets.status, ticket.status)))
      .returning({ id: rstKitchenTickets._id });
    if (!moved) throw new ConflictError("This ticket was moved meanwhile", { status: null });
    await auditInTransaction(tx, actor.audit, {
      action: "UPDATE",
      resource: RESTAURANT_AUDIT.kitchenTicket,
      resourceId: ticket.id,
      resourceName: `#${ticket.number} ${ticket.label}`,
      changes: { before: { priority: ticket.priority }, after: { priority }, summary: `Kitchen ticket #${ticket.number} ${ticket.label}: ${priority === "rush" ? "rushed" : "back to its turn"}` },
      metadata: screenAuditMetadataOf(actor.operator),
    });
    await bumpBranchChanges(tx, ticket.locationId, now);
  });
  return readKitchenTicket(actor, ticket.id);
}
