/**
 * BT Wave 2 Lane H3 (D-785): a hotel's operations as the back office reads them (packages/contracts/src/routes/hotel-ops.ts),
 * and the small pure steps of their screens. Money and percentages arrive as decimal strings.
 */

export const OPS_SECTIONS = ["housekeeping", "lost-found", "out-of-order", "reports"] as const;
export type OpsSection = (typeof OPS_SECTIONS)[number];

export interface OpsCan {
  housekeeping: boolean;
  lostFound: boolean;
  reports: boolean;
  setup: boolean;
  /** BT H6 (D-790): inspect, reopen and the room checklists (`hotel.housekeeping_supervise`). */
  supervise: boolean;
  /** BT H6 (D-790): open a maintenance ticket with a downtime (`inventory.maintenance`). */
  maintenance: boolean;
}

export interface OpsBranch {
  id: string;
  name: string;
}

export type TaskStatus = "open" | "assigned" | "in_progress" | "done" | "inspected" | "cancelled";
export const TASK_STATUSES: readonly TaskStatus[] = ["open", "assigned", "in_progress", "done", "inspected", "cancelled"];

export interface Task {
  id: string;
  roomId: string;
  roomNumber: string;
  floor: string | null;
  kind: "turnover" | "stay_over" | "touch_up";
  day: string;
  status: TaskStatus;
  priority: "normal" | "rush";
  assignedTo: string | null;
  assignedName: string | null;
  startedAt: string | null;
  doneAt: string | null;
  doneBy: string | null;
  inspectedAt: string | null;
  reopenCount: number;
  lastReopenReason: string | null;
  notes: string | null;
  cleaningMinutes: number | null;
  can: { assign: boolean; start: boolean; finish: boolean; inspect: boolean; reopen: boolean; cancel: boolean };
}

export interface BoardRoom {
  roomId: string;
  number: string;
  floor: string | null;
  roomType: string;
  occupancy: "vacant" | "occupied";
  housekeeping: "clean" | "dirty" | "inspected";
  outOfOrderToday: boolean;
  task: Task | null;
}

export interface Board {
  locationId: string;
  day: string;
  floors: Array<{ floor: string | null; rooms: BoardRoom[] }>;
  counts: Record<"clean" | "dirty" | "inspected" | "outOfOrder" | "open" | "assigned" | "inProgress" | "done" | "inspectedTasks", number>;
}

export type LostStatus = "stored" | "returned" | "disposed" | "donated";
export const LOST_CATEGORIES = ["electronics", "jewellery", "documents", "money", "clothing", "bag", "keys", "other"] as const;

export interface LostItem {
  id: string;
  number: string;
  roomId: string | null;
  roomNumber: string | null;
  place: string | null;
  description: string;
  category: (typeof LOST_CATEGORIES)[number];
  foundAt: string;
  foundByName: string | null;
  storageSpot: string | null;
  holderName: string | null;
  keepUntil: string;
  daysToKeep: number;
  status: LostStatus;
  returnedTo: string | null;
  closeNote: string | null;
  can: { move: boolean; giveBack: boolean; letGo: boolean };
}

export interface RoomBlock {
  id: string;
  roomId: string;
  roomNumber: string;
  floor: string | null;
  source: "manual" | "maintenance";
  status: "active" | "ended" | "cancelled" | "refused";
  fromDay: string | null;
  untilDay: string | null;
  reason: string | null;
  refusal: string | null;
  reservations: string[];
  assetName: string | null;
  ticketId: string | null;
  ticketNumber: string | null;
  technician: string | null;
  downtimeOpen: boolean;
}

export interface RoomAsset {
  linkId: string;
  assetId: string;
  assetNumber: string;
  assetName: string;
  warranty: { provider: string; endsOn: string; state: "covered" | "expired" | "not_started" } | null;
  downNow: boolean;
  openTickets: number;
}

export interface Figures {
  roomNights: number;
  outOfOrderNights: number;
  availableNights: number;
  soldNights: number;
  revenue: string;
  occupancyPercent: string;
  adr: string;
  revpar: string;
}

export interface PmsReport {
  fromDay: string;
  toDay: string;
  nights: number;
  branches: Array<Figures & { locationId: string; locationName: string | null; rooms: number }>;
  whole: Figures & { rooms: number };
  byNight: Array<Figures & { night: string; arrivals: number; departures: number }>;
  movement: { arrivals: number; departures: number; noShows: number; cancellations: number; noShowList: BookingLine[]; cancellationList: BookingLine[] };
  housekeeping: { tasksDone: number; inspected: number; reopened: number; averageCleaningMinutes: number | null; averageInspectionWaitMinutes: number | null; byStaff: Array<{ staffId: string; name: string; tasksDone: number; averageCleaningMinutes: number | null }> };
  outOfOrder: Array<{ roomId: string; number: string; nights: number; reasons: string[] }>;
}

export interface BookingLine {
  id: string;
  number: string;
  bookerName: string;
  arrival: string;
  departure: string;
  status: string;
  roomTotal: string;
}

/** A task status's badge tone. */
export function taskTone(status: TaskStatus | null | undefined): "danger" | "warning" | "info" | "neutral" | "success" {
  switch (status) {
    case "open":
      return "danger";
    case "assigned":
      return "warning";
    case "in_progress":
      return "info";
    case "done":
    case "inspected":
      return "success";
    default:
      return "neutral";
  }
}

/** A room's cleaning state's badge tone. */
export function roomTone(state: BoardRoom["housekeeping"], outOfOrder: boolean): "danger" | "warning" | "success" | "neutral" {
  if (outOfOrder) return "neutral";
  return state === "dirty" ? "danger" : state === "clean" ? "warning" : "success";
}

/** The first day and the day after today of the month so far (the report's default period). */
export function monthSoFar(today: string): { fromDay: string; toDay: string } {
  const next = new Date(`${today}T00:00:00Z`);
  next.setUTCDate(next.getUTCDate() + 1);
  return { fromDay: `${today.slice(0, 7)}-01`, toDay: next.toISOString().slice(0, 10) };
}

/** A decimal string as a number. */
export const num = (value: string | number | null | undefined): number => (value === null || value === undefined || value === "" ? 0 : Number(value));
