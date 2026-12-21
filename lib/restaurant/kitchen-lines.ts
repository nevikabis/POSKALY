import "server-only";

import { and, eq, inArray, ne, sql } from "drizzle-orm";
import { db } from "@/lib/pg/client";
import { rstKitchenTicketItems, rstKitchenTickets, saleDraftLines } from "@/lib/pg/schema";
import type { Executor } from "@/lib/pg/transaction";

/**
 * A tab line's place in the kitchen (Posmic RST11, D-374, RG-04).
 *
 * The kitchen knows a line by its **kitchen reference** (`extensions.kitchenLineId`): the id of the line a ticket item
 * was made from (its `draft_line_id`). A send stamps it with the line's own id; a part split off a sent line keeps its
 * root's (`kitchenLineId ?? id`), so the root survives any number of splits; a voided part keeps it too. Every kitchen
 * lookup goes through the reference, never the ticket's `draft_id` (a split leaves the ticket naming the tab it was sent
 * from).
 *
 * A line's kitchen status is its reference's items' (each part of a split line at its own quantity): in the kitchen
 * (an item new), ready (every item ready), served (every item's ticket served).
 *
 * W2-T2: ported ahead of the kitchen card (W3-T2, which owns this file) because the tab services read the
 * references. Posmic's `tab.updated` events (`emitKitchenTabUpdates`) are not here: a tab and the tickets holding its
 * lines are at one branch, so the branch's change counter, moved by every kitchen change (kitchen.ts, notify.ts,
 * PLAN.md D6), tells the tabs too.
 */

/** The reference as SQL, exactly as the index `sale_draft_lines_kitchen_line_idx` holds it (the index serves the lookups). */
export const kitchenLineKey = sql<string>`coalesce(${saleDraftLines.extensions} ->> 'kitchenLineId', ${saleDraftLines._id}::text)`;

/** A line's kitchen reference: none while it was never sent (an open line, or a part split off one). */
export function kitchenLineIdOf(line: { _id: string; status: string; extensions?: Record<string, unknown> | null }): string | null {
  const stamped = line.extensions?.kitchenLineId;
  if (typeof stamped === "string" && stamped) return stamped;
  return line.status === "open" ? null : line._id;
}

/** The extensions a part split off `line` (or a voided part of it) carries: its root's reference when the line was sent. */
export function splitPartExtensions(line: { _id: string; status: string; extensions?: Record<string, unknown> | null }): Record<string, unknown> {
  const { kitchenLineId: _stamped, ...rest } = line.extensions ?? {};
  const root = kitchenLineIdOf(line);
  return root ? { ...rest, kitchenLineId: root } : rest;
}

export type LineKitchenStatus = "kitchen" | "ready" | "served";

export interface LineKitchen {
  status: LineKitchenStatus;
  /** The tickets holding it that are ready at the pass: the floor serves these ("served" from the till). */
  readyTicketIds: string[];
  /** When the oldest of those tickets became ready at the pass; null when none of them is ready (or it was never stamped). */
  readyAt: Date | null;
}

/** The kitchen status of each reference named (one query); a reference no order ticket holds is absent (no station took it). */
export async function kitchenOfReferences(references: readonly string[], executor: Executor = db): Promise<Map<string, LineKitchen>> {
  const wanted = [...new Set(references.filter(Boolean))];
  const out = new Map<string, LineKitchen>();
  if (wanted.length === 0) return out;
  const rows = await executor
    .select({ reference: rstKitchenTicketItems.draftLineId, itemStatus: rstKitchenTicketItems.status, ticketId: rstKitchenTickets._id, ticketStatus: rstKitchenTickets.status, ticketReadyAt: rstKitchenTickets.readyAt })
    .from(rstKitchenTicketItems)
    .innerJoin(rstKitchenTickets, eq(rstKitchenTickets._id, rstKitchenTicketItems.ticketId))
    .where(and(inArray(rstKitchenTicketItems.draftLineId, wanted), eq(rstKitchenTickets.kind, "order"), ne(rstKitchenTicketItems.status, "void"), ne(rstKitchenTickets.status, "void")));
  const byReference = new Map<string, typeof rows>();
  for (const row of rows) byReference.set(String(row.reference), [...(byReference.get(String(row.reference)) ?? []), row]);
  for (const [reference, items] of byReference) {
    const served = items.every((item) => item.ticketStatus === "served");
    const ready = items.every((item) => item.ticketStatus === "served" || item.ticketStatus === "ready" || item.itemStatus === "ready");
    const readyItems = items.filter((item) => item.ticketStatus === "ready");
    const readyTimes = readyItems.flatMap((item) => (item.ticketReadyAt ? [item.ticketReadyAt.getTime()] : []));
    out.set(reference, {
      status: served ? "served" : ready ? "ready" : "kitchen",
      readyTicketIds: [...new Set(readyItems.map((item) => item.ticketId))],
      readyAt: readyTimes.length > 0 ? new Date(Math.min(...readyTimes)) : null,
    });
  }
  return out;
}

/** The floor's kitchen count of a tab: items still being made, items ready at the pass, how many lines are ready, items served, and since when food has been ready. */
export interface TabKitchenSummary {
  waitingQty: number;
  readyQty: number;
  readyLines: number;
  /** Sent items the kitchen marked served (an untracked line counts nowhere). */
  servedQty: number;
  /** When the oldest line now ready at the pass became ready; null when none is ready. */
  readySince: Date | null;
}

export const NO_KITCHEN: TabKitchenSummary = { waitingQty: 0, readyQty: 0, readyLines: 0, servedQty: 0, readySince: null };

/** Adds up a tab's sent lines by their kitchen status (an untracked line counts nowhere; a served one counts in `servedQty` only). */
export function kitchenSummaryOf(lines: ReadonlyArray<{ status: string; qty: number; kitchen: LineKitchen | null }>): TabKitchenSummary {
  const summary = { ...NO_KITCHEN };
  for (const line of lines) {
    if (line.status !== "sent" || !line.kitchen) continue;
    if (line.kitchen.status === "kitchen") summary.waitingQty += line.qty;
    else if (line.kitchen.status === "ready") {
      summary.readyQty += line.qty;
      summary.readyLines += 1;
      if (line.kitchen.readyAt && (!summary.readySince || line.kitchen.readyAt < summary.readySince)) summary.readySince = line.kitchen.readyAt;
    } else if (line.kitchen.status === "served") summary.servedQty += line.qty;
  }
  return summary;
}
