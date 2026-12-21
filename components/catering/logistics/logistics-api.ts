import { apiFetch } from "@/lib/api/fetch";
import { refusalOfBody } from "@/lib/api/refusal";

/**
 * BT Catering lane C4 (D-808): the logistics screens' calls to `/api/v1/catering/logistics/*` and `/api/v1/catering/reports/*`
 * (packages/contracts/src/routes/catering-logistics.ts), through the app's `apiFetch` (its session, its tenant), a refusal
 * thrown as Posify's `ApiClientError` (`describeApiError` reads it). Money and quantities come back as decimal strings.
 */

type Query = Record<string, string | number | boolean | null | undefined>;

function queryString(query?: Query): string {
  if (!query) return "";
  const params = new URLSearchParams();
  for (const [key, value] of Object.entries(query)) if (value !== undefined && value !== null && value !== "") params.set(key, String(value));
  const text = params.toString();
  return text ? `?${text}` : "";
}

async function call<T>(method: "GET" | "POST" | "PUT", path: string, options: { query?: Query; body?: unknown } = {}): Promise<T> {
  const init: RequestInit = { method };
  if (options.body !== undefined) {
    init.headers = { "Content-Type": "application/json" };
    init.body = JSON.stringify(options.body);
  }
  const response = await apiFetch(`/api/catering${path}${queryString(options.query)}`, init);
  const json = (await response.json().catch(() => null)) as unknown;
  if (!response.ok) throw refusalOfBody(json as never, response);
  const envelope = json as { data?: unknown } | null;
  return (envelope && typeof envelope === "object" && "data" in envelope ? envelope.data : json) as T;
}

export const cGet = <T>(path: string, query?: Query) => call<T>("GET", path, { query });
export const cPost = <T>(path: string, body: unknown) => call<T>("POST", path, { body });
export const cPut = <T>(path: string, body: unknown) => call<T>("PUT", path, { body });

/** A decimal string (or number) as a number. */
export const num = (value: string | number | null | undefined): number => (value === null || value === undefined || value === "" ? 0 : Number(value));

export const fmtQty = (value: string | number | null | undefined) => num(value).toLocaleString(undefined, { maximumFractionDigits: 3 });

export function fmtWhen(iso: string | null | undefined): string {
  if (!iso) return "—";
  const date = new Date(iso);
  return Number.isNaN(date.getTime()) ? "—" : date.toLocaleString(undefined, { dateStyle: "medium", timeStyle: "short" });
}

export function fmtDay(day: string | null | undefined): string {
  if (!day) return "—";
  const date = new Date(`${day.slice(0, 10)}T00:00:00`);
  return Number.isNaN(date.getTime()) ? day : date.toLocaleDateString(undefined, { weekday: "short", day: "numeric", month: "short", year: "numeric" });
}

const WALL_CLOCK = /^(\d{1,2}):(\d{2})(?::\d{2}(?:\.\d+)?)?$/;

/**
 * A time to show. A session's `serveAt` and `endsAt` are wall-clock times ("19:00:00"), shown as they are with no time zone
 * (D-817: read as UTC before, they moved by the shop's offset); a timestamp (a roster shift) in the browser's own time.
 */
export function fmtTime(iso: string | null | undefined): string {
  if (!iso) return "—";
  const wall = WALL_CLOCK.exec(iso.trim());
  if (wall) return new Date(2000, 0, 1, Number(wall[1]), Number(wall[2])).toLocaleTimeString(undefined, { hour: "numeric", minute: "2-digit" });
  const date = new Date(iso);
  return Number.isNaN(date.getTime()) ? "—" : date.toLocaleTimeString(undefined, { hour: "numeric", minute: "2-digit" });
}

/** An ISO instant as the value of a `datetime-local` input (the browser's zone), and back. */
export function toLocalInput(iso: string | null | undefined): string {
  if (!iso) return "";
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return "";
  return new Date(date.getTime() - date.getTimezoneOffset() * 60_000).toISOString().slice(0, 16);
}
export function fromLocalInput(value: string): string | null {
  if (!value) return null;
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? null : date.toISOString();
}

/** A fresh idempotency key for one press of a write. */
export function requestKey(): string {
  return typeof crypto !== "undefined" && "randomUUID" in crypto ? crypto.randomUUID() : `${Date.now()}-${Math.random().toString(16).slice(2)}`;
}

export const STAFF_ROLES = ["supervisor", "cook", "helper", "waiter", "driver", "cleaner", "other"] as const;
export type StaffRole = (typeof STAFF_ROLES)[number];

// ------------------------------------------------------------------ the wire's shapes

export interface EquipmentReturn {
  id: string;
  returnedQty: string;
  damagedQty: string;
  lostQty: string;
  customerAtFault: boolean;
  charge: string;
  lossCost: string;
  note: string | null;
  returnedAt: string;
}

export interface Allocation {
  id: string;
  eventId: string;
  sessionId: string;
  locationId: string;
  productId: string;
  variantId: string | null;
  productName: string;
  variantName: string | null;
  sku: string | null;
  qty: string;
  returnedQty: string;
  damagedQty: string;
  lostQty: string;
  outstanding: string;
  outAt: string;
  dueBackAt: string;
  status: "active" | "closed" | "released";
  overrideReason: string | null;
  note: string | null;
  createdAt: string;
  returns: EquipmentReturn[];
}

export interface StaffRow {
  id: string;
  sessionId: string;
  shiftId: string | null;
  employeeId: string | null;
  staffId: string | null;
  name: string;
  role: StaffRole;
  headcount: number;
  hours: string | null;
  cost: string;
  status: "active" | "released";
  note: string | null;
  shiftStartsAt: string | null;
  shiftEndsAt: string | null;
}

export interface SessionFacts {
  id: string;
  eventId: string;
  name: string;
  serveDate: string;
  serveAt: string | null;
  endsAt: string | null;
  venue: string | null;
  address: string | null;
  guestsExpected: number | null;
  guestsGuaranteed: number | null;
  guestsServed: number | null;
  status: string;
  vehicleId: string | null;
  driverStaffId: string | null;
  departAt: string | null;
  sortOrder: number;
}

export interface SessionLogistics extends SessionFacts {
  vehicleName: string | null;
  driverName: string | null;
  defaultOutAt: string;
  defaultDueBackAt: string;
  equipment: Allocation[];
  staff: StaffRow[];
  staffCost: string;
}

export interface PostedCost {
  sourceKind: string;
  sourceId: string;
  kind: string;
  day: string;
  description: string;
  amount: string;
  status: string;
}

export interface EventLogistics {
  eventId: string;
  number: string;
  status: string;
  locationId: string;
  projectId: string | null;
  hrOn: boolean;
  sessions: SessionLogistics[];
  costs: PostedCost[];
  can: { allocate: boolean; override: boolean; logistics: boolean };
}

export interface PickerItem {
  productId: string;
  variantId: string | null;
  name: string;
  sku: string | null;
  onHand: string;
}

export interface Availability {
  onHand: string;
  heldElsewhere: string;
  available: string;
  holders: Array<{ allocationId: string; eventId: string; eventNumber: string | null; sessionName: string | null; outstanding: string; outAt: string; dueBackAt: string }>;
}

export interface VehicleOptions {
  vehicles: Array<{ id: string; registration: string; name: string | null; status: string; defaultDriverId: string | null }>;
  drivers: Array<{ id: string; name: string }>;
}

export interface RosterShift {
  id: string;
  employeeId: string;
  name: string;
  startsAt: string;
  endsAt: string;
  hours: string;
  status: string;
  label: string | null;
}

export interface EquipmentOutRow extends Allocation {
  eventNumber: string;
  eventStatus: string;
  customerName: string | null;
  sessionName: string;
  serveDate: string;
  locationName: string | null;
  overdue: boolean;
}

export interface ReportsSummary {
  today: string;
  sessionsNext7: number;
  guestsNext7: number;
  instalmentsOverdue: number;
  owedOverdue: string;
  equipmentOverdue: number;
  revenueThisMonth: string;
  eventsClosedThisMonth: number;
}

export interface PrintBusiness {
  name: string;
  phone: string | null;
  email: string | null;
  address: string | null;
}

export interface PrintEvent {
  id: string;
  number: string;
  customerName: string | null;
  customerPhone: string | null;
  locationName: string | null;
  contactName: string | null;
  contactPhone: string | null;
  eventType: string | null;
  status: string;
  contractTotal: string;
}

export interface EventSheetData {
  business: PrintBusiness;
  printedOn: string;
  event: PrintEvent;
  sessions: Array<
    SessionFacts & {
      vehicleName: string | null;
      driverName: string | null;
      menu: Array<{ id: string; kind: string; packageName: string | null; sectionName: string | null; itemName: string | null; portionPerGuest: string | null; qty: string; unit: string | null }>;
      equipment: Allocation[];
      staff: StaffRow[];
    }
  >;
}

export interface EventContractData {
  business: PrintBusiness;
  printedOn: string;
  event: PrintEvent;
  sessions: SessionFacts[];
  terms: { revision: number | null; acceptedAt: string | null; lines: Array<{ description: string; qty: string | null; unitPrice: string | null; amount: string | null }>; text: string | null; total: string } | null;
  instalments: Array<{ dueDate: string; amount: string; waived: boolean }>;
  cancelSteps: Array<{ daysBefore: number; keepPercent: number }>;
}
