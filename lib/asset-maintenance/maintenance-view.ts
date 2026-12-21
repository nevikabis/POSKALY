/**
 * BT Wave 1 Lane S (D-778): asset maintenance as the back office reads it (packages/contracts/src/routes/asset-maintenance.ts),
 * and the small pure steps of its screens. Money arrives as a decimal string.
 */

export type TicketStatus = "open" | "closed" | "cancelled";
export type Priority = "low" | "normal" | "high" | "urgent";
export type PaidWith = "cash" | "bank" | "payable";
export type DueState = "overdue" | "today" | "soon" | "later";
export const PRIORITIES: readonly Priority[] = ["low", "normal", "high", "urgent"];
export const PAID_WITH: readonly PaidWith[] = ["cash", "bank", "payable"];

export interface MaintainedAsset {
  id: string;
  number: string;
  name: string;
  locationId: string | null;
  locationName: string | null;
  openTickets: number;
  downNow: boolean;
  nextDueDay: string | null;
  resourceId: string | null;
  resourceName: string | null;
}

/** BT H3 (D-785): what a downtime found in its way (bookings already made, a hotel room it could not take out). */
export interface DowntimeNote {
  kind: "appointments" | "hotel_room";
  text: string;
  refs: string[];
}

/** BT H3 (D-785): an asset's warranty. */
export interface Warranty {
  id: string;
  provider: string;
  startsOn: string;
  endsOn: string;
  terms: string | null;
  reference: string | null;
  state: "covered" | "expired" | "not_started";
  daysToGo: number;
}

export interface Downtime {
  id: string;
  assetId: string;
  assetName: string;
  assetNumber: string;
  locationName: string | null;
  ticketId: string | null;
  ticketNumber: string | null;
  startsAt: string;
  endsAt: string | null;
  reason: string;
  status: "open" | "ended" | "cancelled";
  resourceId: string | null;
  resourceName: string | null;
  notes?: DowntimeNote[];
}

export interface Ticket {
  id: string;
  number: string;
  assetId: string;
  assetName: string;
  assetNumber: string;
  locationName: string | null;
  status: TicketStatus;
  priority: Priority;
  title: string;
  problem: string | null;
  technician: string | null;
  technicianName: string | null;
  notes: string | null;
  servicePlanId: string | null;
  cost: string | number;
  paidWith: PaidWith | null;
  vendorName: string | null;
  openedAt: string;
  closedAt: string | null;
  closeNote: string | null;
  reopenCount: number;
  can: { close: boolean; reopen: boolean; cancel: boolean; edit: boolean };
  underWarranty?: boolean;
  warrantyProvider?: string | null;
  downNotes?: DowntimeNote[];
}

export interface ServicePlan {
  id: string;
  assetId: string;
  assetName: string;
  assetNumber: string;
  title: string;
  everyDays: number;
  lastDoneDay: string | null;
  nextDueDay: string;
  status: "active" | "paused" | "ended";
  note: string | null;
  due: DueState | null;
  openTicketId: string | null;
}

export interface AssetLink {
  resourceId: string;
  resourceName: string;
  resourceType: string;
}

export interface AssetMaintenance {
  asset: { id: string; number: string; name: string; status: "active" | "disposed" | "voided"; locationName: string | null };
  link: AssetLink | null;
  tickets: Ticket[];
  plans: ServicePlan[];
  downtimes: Downtime[];
  available: boolean;
  warranty?: Warranty | null;
}

export function num(value: string | number | null | undefined): number {
  const parsed = typeof value === "number" ? value : Number(value ?? 0);
  return Number.isFinite(parsed) ? parsed : 0;
}

/** A priority's or a due state's badge tone. */
export function toneOf(value: Priority | DueState | TicketStatus): "danger" | "warning" | "info" | "neutral" | "success" {
  switch (value) {
    case "urgent":
    case "overdue":
      return "danger";
    case "high":
    case "today":
      return "warning";
    case "soon":
    case "open":
      return "info";
    case "closed":
      return "success";
    default:
      return "neutral";
  }
}

/** A window as one line ("2026-12-01 09:00 → open"). */
export function windowText(startsAt: string, endsAt: string | null, openWord: string): string {
  const show = (value: string) => value.slice(0, 16).replace("T", " ");
  return `${show(startsAt)} → ${endsAt ? show(endsAt) : openWord}`;
}

/** The close form's problems before sending (the server checks again). */
export function closeFormProblem(cost: string, paidWith: PaidWith | ""): "cost" | "paidWith" | null {
  const value = Number(cost.trim() === "" ? "0" : cost);
  if (!Number.isFinite(value) || value < 0) return "cost";
  if (value > 0 && !paidWith) return "paidWith";
  return null;
}
