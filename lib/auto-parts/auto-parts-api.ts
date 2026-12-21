import { apiFetch } from "@/lib/api/fetch";
import { refusalOfBody } from "@/lib/api/refusal";

/**
 * BT P Auto Parts (D-777): the auto parts screens' calls to `/api/v1/auto-parts/*`, through the app's `apiFetch` (its session,
 * its tenant, its offline handling) with a refusal thrown as Posify's `ApiClientError` (`describeApiError` reads it), the
 * same as `native()` does. Money and quantities come back as decimal strings (the contracts' Money/Quantity): `num` reads
 * them.
 */

type Query = Record<string, string | number | boolean | null | undefined>;

function queryString(query?: Query): string {
  if (!query) return "";
  const params = new URLSearchParams();
  for (const [key, value] of Object.entries(query)) if (value !== undefined && value !== null && value !== "") params.set(key, String(value));
  const text = params.toString();
  return text ? `?${text}` : "";
}

export async function apCall<T>(method: "GET" | "POST" | "PUT", path: string, options: { query?: Query; body?: unknown } = {}): Promise<T> {
  const init: RequestInit = { method };
  if (options.body !== undefined) {
    init.headers = { "Content-Type": "application/json" };
    init.body = JSON.stringify(options.body);
  }
  const response = await apiFetch(`/api/v1/auto-parts${path}${queryString(options.query)}`, init);
  const json = (await response.json().catch(() => null)) as unknown;
  if (!response.ok) throw refusalOfBody(json as never, response);
  const envelope = json as { data?: unknown } | null;
  return (envelope && typeof envelope === "object" && "data" in envelope ? envelope.data : json) as T;
}

export const apGet = <T>(path: string, query?: Query) => apCall<T>("GET", path, { query });
export const apPost = <T>(path: string, body: unknown) => apCall<T>("POST", path, { body });
export const apPut = <T>(path: string, body: unknown) => apCall<T>("PUT", path, { body });

/** A decimal string (or number) as a number; null stays null. */
export const num = (value: string | number | null | undefined): number => (value === null || value === undefined || value === "" ? 0 : Number(value));

// ------------------------------------------------------------------ the wire's shapes (packages/contracts/src/routes/auto-parts.ts)

export interface VehicleModel {
  id: string;
  vehicleType: string;
  make: string;
  model: string;
  yearFrom: number;
  yearTo: number | null;
  engine: string | null;
  engineCc: number | null;
  fuel: string | null;
  note: string | null;
  status: "active" | "archived";
  label: string;
}

export interface Fitment {
  id: string;
  vehicleModel: VehicleModel;
  source: string;
  verified: boolean;
  position: string | null;
  note: string | null;
}

export interface CascadeAnswer {
  makes: string[];
  models: string[];
  years: number[];
  categories: Array<{ id: string | null; name: string; count: number }>;
  parts: Array<{ productId: string; name: string; sku: string | null; categoryId: string | null; price: string; verified: boolean; available: string | null; bin: string | null; fits: string[]; condition: string | null; spec: string }>;
}

export interface CustomerVehicle {
  id: string;
  customer: { id: string; name: string; phone: string | null };
  vehicleModel: { id: string; label: string; make: string; model: string; yearFrom: number; yearTo: number | null } | null;
  registration: string | null;
  vin: string | null;
  engineNo: string | null;
  modelYear: number | null;
  colour: string | null;
  label: string | null;
  title: string;
  fleet: { id: string; name: string } | null;
  fleetUnitNo: string | null;
  lastOdometerKm: number | null;
  lastOdometerOn: string | null;
  serviceEveryKm: number | null;
  serviceEveryDays: number | null;
  lastServiceOn: string | null;
  lastServiceKm: number | null;
  nextServiceOn: string | null;
  nextServiceKm: number | null;
  remindersOn: boolean;
  note: string | null;
  status: "active" | "archived";
}

export interface VehicleHistory {
  vehicle: CustomerVehicle;
  readings: Array<{ id: string; readingKm: number; readOn: string; source: string; note: string | null }>;
  pace: number | null;
  projectedKmToday: number | null;
  lines: Array<{ kind: string; documentId: string; documentNumber: string | null; itemName: string | null; qty: string | null; amount: string | null; returnReason: string | null; odometerKm: number | null; at: string }>;
  reminders: Array<{ id: string; dueOn: string | null; dueKm: number | null; trigger: string; status: string; sentAt: string | null; skipReason: string | null }>;
  maintenance: Array<{ id: string; doneOn: string; odometerKm: number | null; cost: string | null; note: string | null }>;
  spentTotal: string;
}

export interface CoreDeposit {
  id: string;
  saleId: string;
  saleLineId: string;
  locationId: string;
  saleNumber: string;
  itemName: string;
  customer: { id: string | null; name: string | null };
  qty: string;
  unitAmount: string;
  amount: string;
  method: string;
  dueOn: string;
  status: "outstanding" | "returned" | "forfeited" | "void";
  returnedQty: string;
  refundedAmount: string;
  forfeitedAmount: string;
  heldAmount: string;
  daysLeft: number | null;
}

export interface FleetSummary {
  id: string;
  customer: { id: string; name: string };
  name: string;
  contactName: string | null;
  contactPhone: string | null;
  note: string | null;
  status: "active" | "archived";
  vehicleCount: number;
  /** BT HP2 (D-750). */
  tradeType?: string | null;
  tradeTypeLabel?: string | null;
}

export interface FleetDetail {
  /** BT HP2 (D-750): what the company's trade gives the fleet; null: no trade. */
  trade?: import("@/lib/hardware/trade-api").TillTrade | null;
  fleet: FleetSummary;
  vehicles: Array<{ id: string; title: string; registration: string | null; fleetUnitNo: string | null; lastOdometerKm: number | null; lastOdometerOn: string | null }>;
  plans: Array<{ id: string; task: string; customerVehicleId: string | null; everyKm: number | null; everyDays: number | null; note: string | null; status: "active" | "archived" }>;
  schedule: Array<{ planId: string; task: string; customerVehicleId: string; vehicle: string; everyKm: number | null; everyDays: number | null; lastDoneOn: string | null; lastDoneKm: number | null; nextDueOn: string | null; nextDueKm: number | null; state: "overdue" | "soon" | "ok" }>;
}

export interface Diagram {
  id: string;
  title: string;
  vehicleModel: { id: string; label: string } | null;
  imageUrl: string;
  note: string | null;
  status: "active" | "archived";
  hotspots: Array<{ id: string; callout: string; x: number; y: number; productId: string; productName: string; sku: string | null; price: string; available: string | null; note: string | null }>;
}

export interface ShelfLabel {
  productId: string;
  name: string;
  sku: string | null;
  barcode: string | null;
  price: string;
  bin: string | null;
  fits: string;
  /** BT HP2 (D-750). */
  condition: string | null;
  spec: string;
}

export const VEHICLE_TYPES = ["motorcycle", "scooter", "car", "suv", "microbus", "pickup", "truck", "bus", "cng", "tractor", "other"] as const;
export const VEHICLE_FUELS = ["petrol", "octane", "diesel", "cng", "lpg", "hybrid", "electric", "other"] as const;
export const RETURN_REASONS = ["wrong_fit", "defective", "not_needed", "other"] as const;
/** The ways a core deposit is taken and refunded at the counter. */
export const DEPOSIT_METHODS = ["cash", "card", "bkash", "nagad", "bank"] as const;
export type DepositMethod = (typeof DEPOSIT_METHODS)[number];

/**
 * The deposit methods the shop takes (Settings → Tenders `enabled`, as posmic's shop tenders), in DEPOSIT_METHODS' order;
 * `keep`: the way a deposit came in stays offered for its refund. Absent, or none of them on: all of them.
 */
export function depositMethodsOf(enabled: readonly string[] | undefined, keep?: string): DepositMethod[] {
  if (!enabled) return [...DEPOSIT_METHODS];
  const shown = DEPOSIT_METHODS.filter((method) => enabled.includes(method) || method === keep);
  return shown.length > 0 ? shown : [...DEPOSIT_METHODS];
}

/** Today as YYYY-MM-DD in the browser's zone (a form's default; the server checks against the shop's day). */
export function todayDay(): string {
  const now = new Date();
  return new Date(now.getTime() - now.getTimezoneOffset() * 60_000).toISOString().slice(0, 10);
}
