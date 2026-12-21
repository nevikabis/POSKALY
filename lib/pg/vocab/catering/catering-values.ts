/**
 * BT C1 Catering (D-805; docs/business-types/19-catering.md §9): the words of the catering tables (`schema/catering.ts`
 * re-exports them). Pure, so the web reaches them through core's catering rules without the database schema.
 *
 * An event moves `inquiry → quoted → confirmed → in_production → served → closed`, or to `cancelled` from any state before
 * `served`. A session is `planned`, `served` or `cancelled`. A menu line is a package (priced per guest), a dish chosen for a
 * package's section (priced in the package, or its extra price), or an extra dish sold on its own.
 */

export const CATERING_EVENT_STATUSES = ["inquiry", "quoted", "confirmed", "in_production", "served", "closed", "cancelled"] as const;
export type CateringEventStatus = (typeof CATERING_EVENT_STATUSES)[number];

/** The statuses an event may still change in: every one but closed and cancelled. */
export const CATERING_OPEN_STATUSES = ["inquiry", "quoted", "confirmed", "in_production", "served"] as const satisfies readonly CateringEventStatus[];

export const CATERING_SESSION_STATUSES = ["planned", "served", "cancelled"] as const;
export type CateringSessionStatus = (typeof CATERING_SESSION_STATUSES)[number];

export const CATERING_EVENT_TYPES = ["wedding", "holud", "reception", "akika", "birthday", "office", "religious", "other"] as const;
export type CateringEventType = (typeof CATERING_EVENT_TYPES)[number];

export const CATERING_MENU_LINE_KINDS = ["package", "dish", "extra"] as const;
export type CateringMenuLineKind = (typeof CATERING_MENU_LINE_KINDS)[number];

export const CATERING_PACKAGE_STATUSES = ["active", "archived"] as const;
export type CateringPackageStatus = (typeof CATERING_PACKAGE_STATUSES)[number];

/** Which guest count the final bill uses (Settings → Catering `billGuests`, Q3: the larger of guaranteed and served). */
export const CATERING_BILL_GUESTS = ["max", "guaranteed", "served"] as const;
export type CateringBillGuests = (typeof CATERING_BILL_GUESTS)[number];

/** What `ctr_event_changes` records, append-only. */
export const CATERING_CHANGE_KINDS = [
  "created",
  "updated",
  "status",
  "session_added",
  "session_updated",
  "session_moved",
  "session_cancelled",
  "session_served",
  "guests",
  "menu",
  "quoted",
  "terms_accepted",
  "confirmed",
  "cancelled",
] as const;
export type CateringChangeKind = (typeof CATERING_CHANGE_KINDS)[number];

/** The moves of an event's status the services make (setEventStatusInTx refuses any other). */
export const CATERING_EVENT_MOVES: Readonly<Record<CateringEventStatus, readonly CateringEventStatus[]>> = Object.freeze({
  inquiry: ["quoted", "confirmed", "cancelled"],
  quoted: ["inquiry", "confirmed", "cancelled"],
  confirmed: ["quoted", "in_production", "served", "cancelled"],
  in_production: ["confirmed", "served", "cancelled"],
  served: ["in_production", "closed"],
  closed: [],
  cancelled: [],
});

export function cateringMoveAllowed(from: CateringEventStatus, to: CateringEventStatus): boolean {
  return from === to || CATERING_EVENT_MOVES[from].includes(to);
}
