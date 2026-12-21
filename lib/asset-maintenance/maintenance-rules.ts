import {
  DOWNTIME_STATUSES,
  MAINTENANCE_PAID_WITH,
  MAINTENANCE_PRIORITIES,
  MAINTENANCE_TICKET_STATUSES,
  SERVICE_PLAN_STATUSES,
  type DowntimeStatus,
  type MaintenancePaidWith,
  type MaintenancePriority,
  type MaintenanceTicketStatus,
  type ServicePlanStatus,
} from "@/lib/pg/vocab/asset-maintenance/maintenance-types";

/**
 * BT Wave 1 Lane S (D-778): asset maintenance's pure rules (no database), shared by the services, the screens and the tests.
 *
 * - A ticket is `open` until closed (with its cost, 0 or more, and how it was paid when above 0) or cancelled (only while
 *   open). A closed ticket may be reopened: open again, its cost taken back by a reversal row.
 * - A service plan is due every `everyDays` days: the next due day is the last done day plus that (a new plan: the day it
 *   starts). `dueState` says overdue, due today, due soon (within `soonDays`) or later.
 * - A downtime covers the instants from its start up to (not including) its end; an open-ended one covers everything after
 *   its start. Ended and cancelled ones cover nothing after their end (an ended one keeps its window for the history; a
 *   cancelled one never counted).
 */

export {
  DOWNTIME_STATUSES,
  MAINTENANCE_PAID_WITH,
  MAINTENANCE_PRIORITIES,
  MAINTENANCE_TICKET_STATUSES,
  SERVICE_PLAN_STATUSES,
  type DowntimeStatus,
  type MaintenancePaidWith,
  type MaintenancePriority,
  type MaintenanceTicketStatus,
  type ServicePlanStatus,
};

export const TICKET_PREFIX = "MT-";
export const MAX_EVERY_DAYS = 3650;
/** How far ahead an open-ended downtime blocks its resource (the block is cut to the real end when the downtime ends). */
export const OPEN_DOWNTIME_BLOCK_DAYS = 365;

export interface TicketInput {
  assetId: string;
  title: string;
  problem?: string | null;
  priority?: MaintenancePriority;
  technicianId?: string | null;
  technicianName?: string | null;
  notes?: string | null;
  servicePlanId?: string | null;
  /** Open a downtime with the ticket (the asset is out of use from now, or from `downFrom`, until the ticket closes). */
  takeDown?: boolean;
  downFrom?: string | null;
  downUntil?: string | null;
  requestKey?: string | null;
}

export interface TicketCloseInput {
  cost: number;
  paidWith?: MaintenancePaidWith | null;
  vendorName?: string | null;
  closeNote?: string | null;
  /** End the ticket's open downtime now (default true). */
  endDowntime?: boolean;
}

export function isPriority(value: unknown): value is MaintenancePriority {
  return typeof value === "string" && (MAINTENANCE_PRIORITIES as readonly string[]).includes(value);
}

export function isPaidWith(value: unknown): value is MaintenancePaidWith {
  return typeof value === "string" && (MAINTENANCE_PAID_WITH as readonly string[]).includes(value);
}

export function ticketProblems(input: Partial<TicketInput>): Record<string, string[]> {
  const errors: Record<string, string[]> = {};
  const title = (input.title ?? "").trim();
  if (!title) errors.title = ["Say what is wrong or what is to be done"];
  else if (title.length > 200) errors.title = ["At most 200 characters"];
  if (input.priority !== undefined && !isPriority(input.priority)) errors.priority = ["Low, normal, high or urgent"];
  if ((input.problem ?? "").length > 2000) errors.problem = ["At most 2,000 characters"];
  if ((input.notes ?? "").length > 4000) errors.notes = ["At most 4,000 characters"];
  if ((input.technicianName ?? "").trim().length > 200) errors.technicianName = ["At most 200 characters"];
  if (input.downFrom && Number.isNaN(Date.parse(input.downFrom))) errors.downFrom = ["A date and time"];
  if (input.downUntil && Number.isNaN(Date.parse(input.downUntil))) errors.downUntil = ["A date and time"];
  if (input.downFrom && input.downUntil && !(Date.parse(input.downUntil) > Date.parse(input.downFrom))) errors.downUntil = ["After the start"];
  return errors;
}

export function closeProblems(input: TicketCloseInput): Record<string, string[]> {
  const errors: Record<string, string[]> = {};
  const cost = Number(input.cost);
  if (!Number.isFinite(cost) || cost < 0) errors.cost = ["The cost is 0 or more"];
  else if (cost > 0 && !isPaidWith(input.paidWith)) errors.paidWith = ["Paid from cash, from the bank, or owed"];
  if ((input.vendorName ?? "").trim().length > 200) errors.vendorName = ["At most 200 characters"];
  if ((input.closeNote ?? "").length > 1000) errors.closeNote = ["At most 1,000 characters"];
  return errors;
}

/** Which moves a ticket may make from its status. */
export function ticketMoves(status: MaintenanceTicketStatus): { close: boolean; reopen: boolean; cancel: boolean; edit: boolean } {
  return { close: status === "open", reopen: status === "closed", cancel: status === "open", edit: status === "open" };
}

export function addDays(day: string, days: number): string {
  const date = new Date(`${day}T00:00:00Z`);
  date.setUTCDate(date.getUTCDate() + Math.trunc(days));
  return date.toISOString().slice(0, 10);
}

export function daysBetween(from: string, to: string): number {
  return Math.round((Date.parse(`${to}T00:00:00Z`) - Date.parse(`${from}T00:00:00Z`)) / 86_400_000);
}

export function isDay(value: unknown): value is string {
  return typeof value === "string" && /^\d{4}-\d{2}-\d{2}$/.test(value) && !Number.isNaN(Date.parse(`${value}T00:00:00Z`));
}

export function planProblems(input: { title?: string; everyDays?: number; startDay?: string | null }): Record<string, string[]> {
  const errors: Record<string, string[]> = {};
  const title = (input.title ?? "").trim();
  if (!title) errors.title = ["Name the service"];
  else if (title.length > 200) errors.title = ["At most 200 characters"];
  const every = Number(input.everyDays);
  if (!Number.isInteger(every) || every < 1 || every > MAX_EVERY_DAYS) errors.everyDays = [`Every 1 to ${MAX_EVERY_DAYS} days`];
  if (input.startDay !== undefined && input.startDay !== null && !isDay(input.startDay)) errors.startDay = ["A day as YYYY-MM-DD"];
  return errors;
}

/** The next due day after a service done on `doneDay`. */
export function nextDueAfter(doneDay: string, everyDays: number): string {
  return addDays(doneDay, everyDays);
}

export type DueState = "overdue" | "today" | "soon" | "later";

export function dueState(nextDueDay: string, today: string, soonDays = 7): DueState {
  const days = daysBetween(today, nextDueDay);
  if (days < 0) return "overdue";
  if (days === 0) return "today";
  return days <= soonDays ? "soon" : "later";
}

export interface DowntimeWindow {
  startsAt: number;
  endsAt: number | null;
  status: DowntimeStatus;
}

/** Whether the window holds the instant `at` (see the module comment). */
export function downtimeCovers(window: DowntimeWindow, at: number): boolean {
  if (window.status === "cancelled") return false;
  if (at < window.startsAt) return false;
  return window.endsAt === null || at < window.endsAt;
}

/** The asset is available at `at` when no downtime covers it. */
export function availableAt(windows: readonly DowntimeWindow[], at: number): boolean {
  return !windows.some((window) => downtimeCovers(window, at));
}

/** The block a downtime writes into its resource's `blocks` (appointments' own shape; `repeat: none`). */
export function resourceBlockOf(downtime: { id: string; startsAt: Date; endsAt: Date | null; reason: string }, now: Date = new Date()): { id: string; from: string; to: string; reason: string; repeat: "none" } {
  const end = downtime.endsAt ?? new Date(Math.max(now.getTime(), downtime.startsAt.getTime()) + OPEN_DOWNTIME_BLOCK_DAYS * 86_400_000);
  return { id: blockIdOf(downtime.id), from: downtime.startsAt.toISOString(), to: end.toISOString(), reason: `Maintenance: ${downtime.reason}`.slice(0, 120), repeat: "none" };
}

/**
 * The block id a downtime's block carries in the resource's list: the downtime's own id (appointments' block ids are 24-hex ids,
 * ResourceSchema), so it is found and ended with the downtime. Removed by hand on the resource, the downtime stays open.
 */
export function blockIdOf(downtimeId: string): string {
  return downtimeId;
}

// ── BT Wave 2 Lane H3 (D-785) ──────────────────────────────────────────────────────────────

/** A downtime's note (the shape of `asset_downtimes.notes`): what it found in its way, listed, never moved. */
export interface DowntimeNoteShape {
  kind: "appointments" | "hotel_room";
  text: string;
  refs: string[];
}

/** The note a new downtime keeps when bookings of its resource are already made in its window. */
export function appointmentClashNote(resourceName: string, numbers: readonly string[]): DowntimeNoteShape {
  const shown = numbers.slice(0, 10).join(", ");
  const more = numbers.length > 10 ? ` and ${numbers.length - 10} more` : "";
  return { kind: "appointments", text: `${resourceName || "The resource"} is booked in this window: ${shown}${more}. Move or call them; they were not moved.`, refs: [...numbers] };
}

export interface WarrantyInput {
  provider: string;
  startsOn: string;
  endsOn: string;
  terms?: string | null;
  reference?: string | null;
}

export function warrantyProblems(input: Partial<WarrantyInput>): Record<string, string[]> {
  const errors: Record<string, string[]> = {};
  const provider = (input.provider ?? "").trim();
  if (!provider) errors.provider = ["Who gives the warranty"];
  else if (provider.length > 200) errors.provider = ["At most 200 characters"];
  if (!isDay(input.startsOn)) errors.startsOn = ["A day as YYYY-MM-DD"];
  if (!isDay(input.endsOn)) errors.endsOn = ["A day as YYYY-MM-DD"];
  else if (isDay(input.startsOn) && input.endsOn < input.startsOn) errors.endsOn = ["On or after the first day"];
  if ((input.terms ?? "").length > 2000) errors.terms = ["At most 2,000 characters"];
  if ((input.reference ?? "").trim().length > 100) errors.reference = ["At most 100 characters"];
  return errors;
}

export type WarrantyState = "covered" | "expired" | "not_started";

/** Whether a warranty covers a day (its first and last day included). */
export function warrantyCovers(warranty: { startsOn: string; endsOn: string } | null | undefined, day: string): boolean {
  return Boolean(warranty) && day >= warranty!.startsOn && day <= warranty!.endsOn;
}

export function warrantyState(warranty: { startsOn: string; endsOn: string }, today: string): WarrantyState {
  if (today < warranty.startsOn) return "not_started";
  return today > warranty.endsOn ? "expired" : "covered";
}

/** The days left on a warranty from `today` (0 on its last day; negative once expired). */
export function warrantyDaysLeft(warranty: { endsOn: string }, today: string): number {
  return daysBetween(today, warranty.endsOn);
}
