import type { KitchenTicketView } from "./kitchen";
import type { KitchenWaitLimits } from "./restaurant-values";

/** A kitchen ticket as the display holds it: the server's view, its times as ISO strings (JSON). */
export type KitchenTicket = {
  [K in keyof KitchenTicketView]: KitchenTicketView[K] extends Date ? string : KitchenTicketView[K] extends Date | null ? string | null : KitchenTicketView[K];
};

/**
 * RST7 (D-337): the kitchen display's board, pure. A branch's tickets not yet served stand in three columns,
 * oldest first: new, preparing, ready. A cook moves an order's ticket forward (start, ready, served) or one step back;
 * a void ticket (items sent before and now cancelled) is only acknowledged, new → served. A served ticket leaves the
 * board and is brought back from the recall list: an order's to ready, a void ticket's to new. These are the server's
 * moves (restaurant-values.ts `TICKET_MOVES`, kitchen.ts `mayMove`); the server still decides, and answers 409 when
 * another screen moved the ticket first. Pure: the kitchen display (W4) and the server's tests read the same rules,
 * "Late after" (Settings → Restaurant `kitchenLateMinutes`, as `kitchenWaitLimits`) included.
 */

export const BOARD_COLUMNS = ["new", "preparing", "ready"] as const;
export type BoardColumn = (typeof BOARD_COLUMNS)[number];
export type TicketStatus = KitchenTicket["status"];

/**
 * CG-47 (D-500): the statuses that stand on the board. An accepted ticket (Settings → Restaurant's accept step) stays in
 * the New column, said "Accepted", until it is started.
 */
const ON_BOARD: readonly string[] = ["new", "accepted", "preparing", "ready"];

/** The column a ticket stands in: an accepted one in New. */
export function columnOf(status: string): BoardColumn | null {
  if (status === "accepted") return "new";
  return (BOARD_COLUMNS as readonly string[]).includes(status) ? (status as BoardColumn) : null;
}

/** A move the board offers, by what the button says. CG-47 (D-500): + accept. */
export type MoveAction = "accept" | "start" | "ready" | "served" | "acknowledge" | "back" | "recall";
export interface BoardMove {
  to: Exclude<TicketStatus, "void">;
  action: MoveAction;
}

export function isOnBoard(ticket: Pick<KitchenTicket, "status">): boolean {
  return ON_BOARD.includes(ticket.status);
}

/** The board's tickets once one is read again: put in or replaced, or taken off when it is served or void. */
export function withTicket(tickets: readonly KitchenTicket[], ticket: KitchenTicket): KitchenTicket[] {
  const rest = tickets.filter((each) => each.id !== ticket.id);
  return isOnBoard(ticket) ? [...rest, ticket] : rest;
}

/** The order the board shows: CG-10 (D-460) rush tickets first, then the oldest first, then by the day's number. */
function byAge(a: KitchenTicket, b: KitchenTicket): number {
  const rush = Number(b.priority === "rush") - Number(a.priority === "rush");
  return rush || Date.parse(a.firedAt) - Date.parse(b.firedAt) || a.number - b.number || a.id.localeCompare(b.id);
}

/** The columns of one station's board (`stationId`), or every station's (null). */
export function boardOf(tickets: readonly KitchenTicket[], stationId: string | null): Record<BoardColumn, KitchenTicket[]> {
  const board: Record<BoardColumn, KitchenTicket[]> = { new: [], preparing: [], ready: [] };
  for (const ticket of [...tickets].sort(byAge)) {
    if (stationId !== null && ticket.stationId !== stationId) continue;
    const column = columnOf(ticket.status);
    if (column) board[column].push(ticket);
  }
  return board;
}

/**
 * The ticket's next step: start it, mark it ready, serve it; a void ticket is acknowledged. Null when there is none.
 * CG-47 (D-500): with the accept step on, a new ticket is accepted first.
 */
export function forwardOf(ticket: Pick<KitchenTicket, "kind" | "status">, options: { accept?: boolean } = {}): BoardMove | null {
  if (ticket.kind === "void") return ticket.status === "new" ? { to: "served", action: "acknowledge" } : null;
  if (ticket.status === "new") return options.accept ? { to: "accepted", action: "accept" } : { to: "preparing", action: "start" };
  if (ticket.status === "accepted") return { to: "preparing", action: "start" };
  if (ticket.status === "preparing") return { to: "ready", action: "ready" };
  if (ticket.status === "ready") return { to: "served", action: "served" };
  return null;
}

/** One step back, for a tap made by mistake: preparing → new (CG-47, D-500: → accepted with the step on), accepted → new, ready → preparing. */
export function backOf(ticket: Pick<KitchenTicket, "kind" | "status">, options: { accept?: boolean } = {}): BoardMove | null {
  if (ticket.kind === "void") return null;
  if (ticket.status === "accepted") return { to: "new", action: "back" };
  if (ticket.status === "preparing") return { to: options.accept ? "accepted" : "new", action: "back" };
  if (ticket.status === "ready") return { to: "preparing", action: "back" };
  return null;
}

/** CG-10 (D-460): a ticket the board may rush or put back in its turn: one still on it, not a void ticket. */
export function mayRush(ticket: Pick<KitchenTicket, "kind" | "status">): boolean {
  return ticket.kind !== "void" && isOnBoard(ticket);
}

/** CG-10 (D-460): a ticket whose items may be made again (a re-fire): any but a void ticket. */
export function mayRefire(ticket: Pick<KitchenTicket, "kind" | "lines">): boolean {
  return ticket.kind !== "void" && ticket.lines.some((line) => line.status !== "void");
}

/** A served ticket brought back to the board: an order's to the pass (ready), a void ticket's to new. */
export function recallOf(ticket: Pick<KitchenTicket, "kind" | "status">): BoardMove | null {
  if (ticket.status !== "served") return null;
  return { to: ticket.kind === "void" ? "new" : "ready", action: "recall" };
}

/** Whole minutes since the ticket was fired, never below 0 (a clock a little behind the server's). */
export function minutesWaiting(firedAt: string, now: number): number {
  return Math.max(0, Math.floor((now - Date.parse(firedAt)) / 60_000));
}

/**
 * POS-032: how old a ticket looks. By its minutes alone: calm, warm from half of the branch's "Late after" time, late
 * from it (core's `kitchenWaitLimits`; the kitchen times report counts overdue by the same line, CG-03, D-458).
 */
export type WaitLevel = "calm" | "warm" | "late";

export function waitLevel(firedAt: string, now: number, limits: KitchenWaitLimits): WaitLevel {
  const minutes = minutesWaiting(firedAt, now);
  if (minutes >= limits.late) return "late";
  if (minutes >= limits.warm) return "warm";
  return "calm";
}

/** The age bar's fill, 0 to 100: the wait as a share of "Late after". */
export function waitProgress(firedAt: string, now: number, limits: KitchenWaitLimits): number {
  return Math.min(100, Math.round((minutesWaiting(firedAt, now) / limits.late) * 100));
}

/** What the age levels are read against: the branch's limits and today's business day. */
export interface WaitContext {
  limits: KitchenWaitLimits;
  /** Today's business day (YYYY-MM-DD) in the branch's time zone. */
  today: string;
}

/**
 * A ticket from a business day before today's and at least this many hours old: nobody is making it; it is cleared, not
 * hurried. The age matters: a business open past midnight fires at 23:50 and still makes it at 00:05, when its business
 * day is already yesterday's.
 */
export const STALE_AFTER_HOURS = 12;

/** A ticket left over from an earlier business day (see `STALE_AFTER_HOURS`). */
export function isStale(ticket: Pick<KitchenTicket, "businessDay" | "firedAt">, now: number, today: string): boolean {
  return ticket.businessDay < today && now - Date.parse(ticket.firedAt) >= STALE_AFTER_HOURS * 3_600_000;
}

/** Whole days from a business day to today (both YYYY-MM-DD). */
export function staleDays(businessDay: string, today: string): number {
  return Math.round((Date.parse(`${today}T00:00:00Z`) - Date.parse(`${businessDay}T00:00:00Z`)) / 86_400_000);
}

export type AgeLevel = WaitLevel | "stale";

/** Whether the kitchen still has a ticket in its hands: new, accepted or being made, and not a cancellation. */
function inKitchenHands(ticket: Pick<KitchenTicket, "kind" | "status">): boolean {
  return ticket.kind !== "void" && (ticket.status === "new" || ticket.status === "accepted" || ticket.status === "preparing");
}

/**
 * The age level a card paints. A ticket from an earlier day is stale; one the kitchen no longer has in its hands (at the
 * pass, or a cancellation to acknowledge) is calm whatever its minutes; the rest follow their wait.
 */
export function ageLevelOf(ticket: Pick<KitchenTicket, "firedAt" | "businessDay" | "kind" | "status">, now: number, context: WaitContext): AgeLevel {
  if (isStale(ticket, now, context.today)) return "stale";
  return inKitchenHands(ticket) ? waitLevel(ticket.firedAt, now, context.limits) : "calm";
}

/** A ticket still new or being made whose wait has reached "Late after": the board's overdue, and its chime. */
export function isLate(ticket: Pick<KitchenTicket, "firedAt" | "businessDay" | "kind" | "status">, now: number, context: WaitContext): boolean {
  return ageLevelOf(ticket, now, context) === "late";
}

/** An age said in words: minutes under an hour, hours and minutes under a day. The caller's catalogue words it. */
export type AgeWords = { unit: "minutes"; minutes: number } | { unit: "hours"; hours: number; minutes: number };

/** The words for a wait; null from a day on (such a ticket is from an earlier day: it says which, not "4191 min"). */
export function ageWords(minutes: number): AgeWords | null {
  if (minutes < 60) return { unit: "minutes", minutes };
  if (minutes < 24 * 60) return { unit: "hours", hours: Math.floor(minutes / 60), minutes: minutes % 60 };
  return null;
}

/** The first name of who fired a ticket, from the name the server resolved; null when it did not (an id is never shown). */
export function firedByFirstName(ticket: Partial<Pick<KitchenTicket, "firedBy" | "firedByName">>): string | null {
  const first = ticket.firedByName?.trim().split(/\s+/)[0];
  return first || null;
}

/**
 * A line that says nothing beyond its name, quantity and options: no note, no standing prep instruction, no allergen or
 * dietary mark. Only such lines may be folded away on a long ticket; a cook never marks a ticket ready past an unseen warning.
 */
export function isPlainLine(line: { note?: string | null; prepInstructions?: string | null; allergens?: readonly unknown[] | null; dietary?: readonly unknown[] | null }): boolean {
  return !line.note?.trim() && !line.prepInstructions?.trim() && !line.allergens?.length && !line.dietary?.length;
}

/** A ticket's lines up to this many show whole; longer, the first `LINES_SHOWN` show and the rest wait behind a button. */
export const LINES_WHOLE = 12;
export const LINES_SHOWN = 10;

/** The lines a card draws, and how many wait behind "Show more": a long ticket is folded unless the cook opened it. */
export function collapseLines<T>(lines: readonly T[], expanded: boolean, isPlain: (line: T) => boolean): { shown: T[]; hidden: number } {
  if (expanded || lines.length <= LINES_WHOLE) return { shown: [...lines], hidden: 0 };
  const shown = lines.filter((line, index) => index < LINES_SHOWN || !isPlain(line));
  return { shown, hidden: lines.length - shown.length };
}

/** A column's one-line summary: how many tickets are late, and how long the oldest has waited (stale tickets left out). */
export interface ColumnSummary {
  overdue: number;
  oldestMinutes: number | null;
}

/**
 * POS-032: the summary at the end of a column header. In the kitchen's columns (new, preparing) the late ones are counted
 * and the oldest is by firing; in Ready the oldest is the longest at the pass (since it became ready), and none is late.
 */
export function columnSummary(column: BoardColumn, tickets: readonly KitchenTicket[], now: number, context: WaitContext): ColumnSummary {
  const current = tickets.filter((ticket) => !isStale(ticket, now, context.today));
  const since = (ticket: KitchenTicket): string => (column === "ready" ? (ticket.readyAt ?? ticket.firedAt) : ticket.firedAt);
  const waits = current.map((ticket) => minutesWaiting(since(ticket), now));
  return {
    overdue: column === "ready" ? 0 : current.filter((ticket) => isLate(ticket, now, context)).length,
    oldestMinutes: waits.length > 0 ? Math.max(...waits) : null,
  };
}

/**
 * Whether a kitchen event concerns the board a screen shows (its station, or every station). RST9 (D-375): with
 * `shown`, only the stations the display shows (a printer-only station's tickets are paper only).
 */
export function concernsBoard(data: unknown, stationId: string | null, shown: ReadonlySet<string> | null = null): data is { stationId: string } {
  if (!data || typeof data !== "object" || typeof (data as { stationId?: unknown }).stationId !== "string") return false;
  const station = (data as { stationId: string }).stationId;
  if (shown && !shown.has(station)) return false;
  return stationId === null || station === stationId;
}

/**
 * RST9 (RG-12, DEC-5, D-375; amends D-337 (5)): the stations the kitchen display shows: switched on, with a screen
 * (`screen` or `both`). A printer-only station's tickets are paper only, so they stand on no board, chip or recall
 * list.
 */
export function displayStations<S extends { isActive: boolean; output: string }>(stations: readonly S[]): S[] {
  return stations.filter((station) => station.isActive && station.output !== "printer");
}

/** The tickets of the stations the display shows (`shown`: their ids). */
export function onDisplay<T extends Pick<KitchenTicket, "stationId">>(tickets: readonly T[], shown: ReadonlySet<string>): T[] {
  return tickets.filter((ticket) => shown.has(ticket.stationId));
}

/**
 * RST11 (RG-09, D-374): what tapping an item of a ticket does: a new item is marked ready, a ready one goes back to
 * new; nothing on a void ticket, a served one, or a voided item.
 */
export function itemMoveOf(ticket: Pick<KitchenTicket, "kind" | "status">, item: Pick<KitchenTicket["lines"][number], "status">): "ready" | "new" | null {
  // CG-10 (D-460): a re-fire's items are marked as an order's.
  if (ticket.kind === "void" || !isOnBoard(ticket)) return null;
  if (item.status === "new") return "ready";
  if (item.status === "ready") return "new";
  return null;
}
