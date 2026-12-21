/**
 * The restaurant set-up's vocabularies and limits (RST1, D-325; docs/restaurant-plan.md).
 * Client-safe: the back office's forms and the till read them. The database's CHECKs hold the same
 * (packages/db/src/schema/restaurant.ts), which core keeps as its own copy as the HR values do.
 */

export const TABLE_SHAPES = ["square", "round", "rectangle"] as const;
export type TableShape = (typeof TABLE_SHAPES)[number];

/** Where a station's tickets go: its screen (the kitchen display), its printer, or both. */
export const STATION_OUTPUTS = ["screen", "printer", "both"] as const;
export type StationOutput = (typeof STATION_OUTPUTS)[number];

export const RESTAURANT_LIMITS = {
  floorName: 60,
  tableName: 30,
  seats: { min: 1, max: 100 },
  /** A table's place on the floor plan, in grid units. */
  place: { max: 1000 },
  size: { min: 1, max: 100 },
  /** GU: how far a table is turned, whole degrees clockwise (the editor's steps are 45°). */
  rotation: { min: 0, max: 359 },
  floorsPerBranch: 20,
  tablesPerFloor: 200,
  groupName: 60,
  optionName: 60,
  optionsPerGroup: 50,
  /** The most a group's least or most choices can be. */
  select: 50,
  /** A unit's price change by an option, either way. */
  priceDelta: 1_000_000_000,
  groupsPerProduct: 10,
  /** RST13 (RG-08): the most items one call puts a group on or takes it off. */
  bulkProducts: 500,
  stationName: 60,
  printerName: 120,
  stationsPerBranch: 20,
  categoriesPerStation: 200,
  /** RST3 (D-328): a tab's label ("T5", "Pickup · Rahim"), its guests, its lines, a line's note, a void's reason. */
  tabLabel: 60,
  guests: { min: 1, max: 500 },
  linesPerTab: 500,
  lineNote: 1000,
  reason: 500,
} as const;

/**
 * CG-17 (D-463): the seat a tab's line is for (`extensions.seat`): 1 to the tab's guests (500 at most without them); none
 * is a line the table shares. A stored value that is no whole number in range reads as shared.
 */
export function seatOfExtensions(extensions: unknown): number | null {
  const seat = extensions && typeof extensions === "object" ? (extensions as Record<string, unknown>).seat : null;
  return typeof seat === "number" && Number.isInteger(seat) && seat >= 1 && seat <= RESTAURANT_LIMITS.guests.max ? seat : null;
}

export function isTableShape(value: unknown): value is TableShape {
  return typeof value === "string" && (TABLE_SHAPES as readonly string[]).includes(value);
}

export function isStationOutput(value: unknown): value is StationOutput {
  return typeof value === "string" && (STATION_OUTPUTS as readonly string[]).includes(value);
}

// ---------------------------------------------------------------------------------------------
// RST3 (D-328): tabs and kitchen tickets.

/**
 * How a tab is served: at a table, eaten in without one, taken away, or (CG-35, D-469) delivered. A tab's sale draft
 * carries it as its fulfilment kind. A delivery tab is opened only as a delivery order (deliveries.ts), never by the
 * till's plain open, and never moved to or from another kind.
 */
export const TAB_KINDS = ["table", "dine_in", "pickup", "delivery"] as const;
export type TabKind = (typeof TAB_KINDS)[number];

/** A tab's line: not yet sent to the kitchen, sent, sold with the tab, or voided. */
export const TAB_LINE_STATUSES = ["open", "sent", "fulfilled", "void"] as const;
export type TabLineStatus = (typeof TAB_LINE_STATUSES)[number];

/**
 * A kitchen ticket's state; a void ticket (a cancellation) is acknowledged by moving it to served. CG-47 (D-500):
 * `accepted`, the kitchen has seen it (new → accepted → preparing → ready → served), only while Settings → Restaurant's
 * accept step is on (`kitchenAccept`, off by default: today's new → preparing).
 */
export const TICKET_STATUSES = ["new", "accepted", "preparing", "ready", "served", "void"] as const;
export type TicketStatus = (typeof TICKET_STATUSES)[number];

/**
 * POS-032: what kind of order a kitchen ticket is for, as the display says it: a tab's kind, or a counter sale's.
 */
export const TICKET_ORDER_TYPES = [...TAB_KINDS, "counter"] as const;
export type TicketOrderType = (typeof TICKET_ORDER_TYPES)[number];

/**
 * The order type of a ticket: its tab's fulfilment kind when it has one the board names; a ticket with a sale and no
 * tab is a counter order; otherwise none (a kind the board does not name, or a ticket with neither).
 */
export function ticketOrderType(draftKind: string | null | undefined, hasSale: boolean): TicketOrderType | null {
  if (draftKind) return (TICKET_ORDER_TYPES as readonly string[]).includes(draftKind) ? (draftKind as TicketOrderType) : null;
  return hasSale ? "counter" : null;
}

/** CG-10 (D-460): a `refire` ticket asks again for items already sent, without changing the bill or the stock. */
export const TICKET_KINDS = ["order", "void", "refire"] as const;
export type TicketKind = (typeof TICKET_KINDS)[number];

/** CG-10 (D-460): rush tickets are made first. */
export const TICKET_PRIORITIES = ["normal", "rush"] as const;
export type TicketPriority = (typeof TICKET_PRIORITIES)[number];

/** CG-10 (D-460): why items are made again. */
export const REFIRE_REASONS = ["wrong", "dropped", "returned", "cold", "other"] as const;
export type RefireReason = (typeof REFIRE_REASONS)[number];

export function isTicketPriority(value: unknown): value is TicketPriority {
  return typeof value === "string" && (TICKET_PRIORITIES as readonly string[]).includes(value);
}

export function isRefireReason(value: unknown): value is RefireReason {
  return typeof value === "string" && (REFIRE_REASONS as readonly string[]).includes(value);
}

/**
 * Where a ticket may go from each status: forward, or one step back (a recall from the pass). A
 * ticket whose items were all voided is `void` and stays so.
 */
export const TICKET_MOVES: Readonly<Record<TicketStatus, readonly TicketStatus[]>> = {
  new: ["accepted", "preparing", "ready", "served"],
  // CG-47 (D-500): accepted, then made; or back to new (a tap by mistake).
  accepted: ["new", "preparing", "ready", "served"],
  preparing: ["new", "accepted", "ready", "served"],
  ready: ["preparing", "served"],
  served: ["ready"],
  void: [],
};

/** The tickets a kitchen display shows: not yet served. CG-47 (D-500): an accepted one too. */
export const ACTIVE_TICKET_STATUSES = ["new", "accepted", "preparing", "ready"] as const satisfies readonly TicketStatus[];

/** CG-47 (D-500): a ticket nobody has started making yet (new, or accepted by the kitchen). */
export const WAITING_TICKET_STATUSES = ["new", "accepted"] as const satisfies readonly TicketStatus[];

// ---------------------------------------------------------------------------------------------
// CG-47 (D-500): courses.

/**
 * A tab's line may carry its course (`extensions.course`): 1 is the first of Settings → Restaurant's courses (starter,
 * main, dessert by default, or the business's own list), up to `MAX_COURSES`. None: no course (sent with whatever goes).
 */
export const MAX_COURSES = 10;

/** A line's course from its extensions; null when it has none (or a malformed one). */
export function courseOfExtensions(extensions: unknown): number | null {
  const course = extensions && typeof extensions === "object" ? (extensions as Record<string, unknown>).course : null;
  return typeof course === "number" && Number.isInteger(course) && course >= 1 && course <= MAX_COURSES ? course : null;
}

/**
 * POS-032: the kitchen display's age limits come from one setting, Settings → Restaurant's "Late after" (whole minutes,
 * 20 by default, the old overdue line). A ticket is calm until half of it, warm until it, late from it. CG-03 (D-458):
 * the kitchen times report counts the tickets that took "Late after" minutes or more to be ready.
 */
export const KITCHEN_LATE_MINUTES = { min: 5, max: 120, default: 20 } as const;

export interface KitchenWaitLimits {
  /** Minutes at which a ticket's age turns warm. */
  warm: number;
  /** Minutes at which it is late. */
  late: number;
}

/** The limits for a "Late after" setting; a value that is not a whole number from 5 to 120 reads as the default. */
export function kitchenWaitLimits(lateAfter: number = KITCHEN_LATE_MINUTES.default): KitchenWaitLimits {
  const valid = Number.isInteger(lateAfter) && lateAfter >= KITCHEN_LATE_MINUTES.min && lateAfter <= KITCHEN_LATE_MINUTES.max;
  const late = valid ? lateAfter : KITCHEN_LATE_MINUTES.default;
  return { warm: Math.round(late / 2), late };
}

// ---------------------------------------------------------------------------------------------
// CG-KP (D-473): a ticket's paper.

/** `none`: its station prints nothing (or it was made before tickets kept their paper); `waiting`: no till printed it yet. */
export const TICKET_PRINT_STATUSES = ["none", "waiting", "printed"] as const;
export type TicketPrintStatus = (typeof TICKET_PRINT_STATUSES)[number];

/**
 * CG-KP (D-473): the paper's clock.
 * - `unprintedAfterSeconds`: a ticket of a printing station still waiting this long after it was fired is marked "not
 *   printed" on the kitchen display and Restaurant → Tables.
 * - `claimLeaseSeconds`: a till's claim on a ticket it is printing; a claim older than this (a till that closed or lost
 *   its line mid-print) may be taken by another till.
 * - `relayGraceSeconds`: the branch's printing till leaves a new ticket this long to the till that sent it (which claims
 *   its own at once) before it claims it itself.
 * - `relayWindowMinutes`: the printing till prints tickets fired this recently; an older one waiting is left marked for a
 *   person to print again (the kitchen is no longer waiting for that paper, as for an offline sale's late ticket, D-348).
 * - `markWindowHours`: how far back the "not printed" marks look (a printer-only station's tickets are never moved on the
 *   board, so an old one would stand marked for good).
 */
export const KITCHEN_PRINT = { unprintedAfterSeconds: 60, claimLeaseSeconds: 120, relayGraceSeconds: 10, relayWindowMinutes: 30, markWindowHours: 12 } as const;

/** The most tickets one claim or one report names. */
export const KITCHEN_PRINT_BATCH = 50;

export function isTicketPrintStatus(value: unknown): value is TicketPrintStatus {
  return typeof value === "string" && (TICKET_PRINT_STATUSES as readonly string[]).includes(value);
}

/** CG-KP (D-473): the ticket's station prints (its output is a printer, alone or beside its screen) and it is switched on with a printer. */
export function stationPrints(station: { output: string; isActive?: boolean; printer?: { name?: string | null } | null }): boolean {
  return station.isActive !== false && station.output !== "screen" && Boolean(station.printer?.name?.trim());
}

/**
 * CG-KP (D-473): a ticket marked "not printed": its station prints, no till has printed it, and it was fired at least
 * `unprintedAfterSeconds` ago (and within `markWindowHours`), while the kitchen still has it (not served or void).
 */
export function isUnprinted(ticket: { printStatus?: string | null; firedAt: Date | string; status: string }, now: Date | number): boolean {
  if (ticket.printStatus !== "waiting" || !(ACTIVE_TICKET_STATUSES as readonly string[]).includes(ticket.status)) return false;
  const fired = ticket.firedAt instanceof Date ? ticket.firedAt.getTime() : Date.parse(ticket.firedAt);
  const at = now instanceof Date ? now.getTime() : now;
  const age = at - fired;
  return Number.isFinite(fired) && age >= KITCHEN_PRINT.unprintedAfterSeconds * 1000 && age <= KITCHEN_PRINT.markWindowHours * 3_600_000;
}

export function isTabKind(value: unknown): value is TabKind {
  return typeof value === "string" && (TAB_KINDS as readonly string[]).includes(value);
}

export function isTicketStatus(value: unknown): value is TicketStatus {
  return typeof value === "string" && (TICKET_STATUSES as readonly string[]).includes(value);
}

export function mayMoveTicket(from: TicketStatus, to: TicketStatus): boolean {
  return TICKET_MOVES[from].includes(to);
}
