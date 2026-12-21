import { isLate, type WaitContext } from "./kitchen-board";
import type { KitchenTicket } from "./restaurant-view";

/**
 * CG-36 (D-467): what the kitchen display tells the kitchen beyond the board, pure. A new ticket chimes (a rush or a
 * re-fire with a chime of its own, CG-10); a ticket still in the kitchen's hands (new or being made) that turns overdue
 * (past the branch's "Late after", 20 minutes by default) chimes once and stands out in red until it moves on (POS-032:
 * the pulse is gone). A ticket already at the pass is no longer the kitchen's to hurry, a void ticket is only
 * acknowledged, and a ticket left over from an earlier business day is cleared, not chimed.
 */

export type NewTicketChime = "ticket" | "urgent";

/** The chime a new ticket's event (`kds.ticket.created`) asks for. */
export function chimeOfNewTicket(data: unknown): NewTicketChime {
  const fields = data && typeof data === "object" ? (data as { priority?: unknown; kind?: unknown }) : {};
  return fields.priority === "rush" || fields.kind === "refire" ? "urgent" : "ticket";
}

type AlertTicket = Pick<KitchenTicket, "id" | "kind" | "status" | "firedAt" | "businessDay">;

/** Whether a ticket is overdue (past "Late after") and still in the kitchen's hands, and not one left over from an earlier day. */
export function isOverdueAlert(ticket: Omit<AlertTicket, "id">, now: number, context: WaitContext): boolean {
  return isLate(ticket, now, context);
}

/**
 * What the screen remembers between two checks: the station it showed and the tickets already told overdue (only
 * those still on the board). A screen that opens, or turns to another station, takes the tickets already overdue
 * there as told: only a ticket that turns overdue while it is watched chimes.
 */
export interface OverdueWatch {
  stationId: string | null;
  alerted: ReadonlySet<string>;
}

export function watchOverdue<T extends AlertTicket>(previous: OverdueWatch | null, tickets: readonly T[], stationId: string | null, now: number, context: WaitContext): { watch: OverdueWatch; fresh: T[] } {
  const overdue = tickets.filter((ticket) => isOverdueAlert(ticket, now, context));
  if (!previous || previous.stationId !== stationId) return { watch: { stationId, alerted: new Set(overdue.map((ticket) => ticket.id)) }, fresh: [] };
  const fresh = overdue.filter((ticket) => !previous.alerted.has(ticket.id));
  if (fresh.length === 0 && overdue.length === previous.alerted.size) return { watch: previous, fresh };
  return { watch: { stationId, alerted: new Set(overdue.map((ticket) => ticket.id)) }, fresh };
}
