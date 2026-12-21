import { apiFetch } from "@/lib/api/fetch";
import { refusalOfBody } from "@/lib/api/refusal";
import type { LaundryDepartment } from "./laundry-sections";

/**
 * BT L Laundry (D-780): the laundry screens' calls to `/api/laundry/*` (and the job cards' search), through the app's
 * `apiFetch` (its session, its tenant) with a refusal thrown as Posify's `ApiClientError` (`describeApiError` reads it). A
 * write the contract makes idempotent sends an Idempotency-Key made once per attempt by the caller (`newKey`). Money and
 * quantities come back as decimal strings: `num` reads them.
 */

type Query = Record<string, string | number | boolean | null | undefined>;

function queryString(query?: Query): string {
  if (!query) return "";
  const params = new URLSearchParams();
  for (const [key, value] of Object.entries(query)) if (value !== undefined && value !== null && value !== "") params.set(key, String(value));
  const text = params.toString();
  return text ? `?${text}` : "";
}

async function call<T>(method: "GET" | "POST" | "PUT", url: string, options: { query?: Query; body?: unknown; key?: string } = {}): Promise<T> {
  const headers: Record<string, string> = {};
  if (options.body !== undefined) headers["Content-Type"] = "application/json";
  if (options.key) headers["Idempotency-Key"] = options.key;
  const response = await apiFetch(`${url}${queryString(options.query)}`, { method, headers, ...(options.body !== undefined ? { body: JSON.stringify(options.body) } : {}) });
  const json = (await response.json().catch(() => null)) as unknown;
  if (!response.ok) throw refusalOfBody(json as never, response);
  const envelope = json as { data?: unknown } | null;
  return (envelope && typeof envelope === "object" && "data" in envelope ? envelope.data : json) as T;
}

export const lGet = <T>(path: string, query?: Query) => call<T>("GET", `/api/laundry${path}`, { query });
export const lPost = <T>(path: string, body?: unknown, key?: string) => call<T>("POST", `/api/laundry${path}`, { body: body ?? {}, ...(key ? { key } : {}) });
export const lPut = <T>(path: string, body: unknown) => call<T>("PUT", `/api/laundry${path}`, { body });

/** The open job cards matching a word or a number (the garments tab's job search). */
export async function findJobs(search: string): Promise<JobHit[]> {
  const page = await call<{ items: JobHit[] }>("GET", "/api/job-cards", { query: { tab: "open", search, limit: 10 } });
  return page.items;
}

/** A fresh Idempotency-Key for one attempt of a write. */
export const newKey = (): string => (typeof crypto !== "undefined" && "randomUUID" in crypto ? crypto.randomUUID() : `${Date.now()}-${Math.random().toString(36).slice(2)}`);

/** A decimal string (or number) as a number; null stays 0. */
export const num = (value: string | number | null | undefined): number => (value === null || value === undefined || value === "" ? 0 : Number(value));

// ------------------------------------------------------------------ the wire's shapes (packages/contracts/src/routes/laundry.ts)

export interface JobHit {
  id: string;
  number: string;
  title: string;
  stage: string;
  customer: { id: string; name: string; phone: string | null };
  locationId: string;
}

export interface Mark {
  id: string;
  kind: string;
  stainType: string | null;
  place: string | null;
  note: string | null;
  photoKey: string | null;
  stage: string;
  status: "active" | "void";
  label: string;
}

export interface Garment {
  id: string;
  number: string;
  jobId: string;
  jobNumber: string;
  jobLineId: string | null;
  customerId: string;
  customerName: string;
  locationId: string;
  kind: string;
  colour: string | null;
  brand: string | null;
  fabric: string | null;
  service: string;
  stages: LaundryDepartment[];
  stageIndex: number;
  department: LaundryDepartment | null;
  status: "received" | "in_process" | "ready" | "delivered" | "lost" | "void";
  qcState: "pending" | "passed" | "failed";
  rewashCount: number;
  bleedRisk: boolean;
  note: string | null;
  deliveredAt: string | null;
  marks: Mark[];
  /** BT L2 (D-783): its weight in kg (decimal string) and its printed tag's code. */
  weightKg?: string | null;
  tagCode?: string | null;
}

export interface JobProfile {
  packageId: string | null;
  packageName: string | null;
  address: string | null;
  preferences: { starch: string | null; finish: string | null; note: string | null } | null;
  minimumOrder: string;
  minimumTopUp: string;
  deliveryCharge?: string;
}

export interface JobGarments {
  jobId: string;
  garments: Garment[];
  counts: { all: number; ready: number; delivered: number; inProcess: number; received: number; lost: number };
  profile: JobProfile | null;
  warnings: string[];
}

export interface GarmentHistory {
  garment: Garment;
  stages: Array<{ id: string; department: LaundryDepartment; pass: number; inAt: string; inBy: string | null; outAt: string | null; minutes: number | null; batchId: string | null }>;
  qc: Array<{ id: string; inspectorName: string | null; result: "pass" | "fail"; reasons: string[]; note: string | null; at: string }>;
}

export interface QueueView {
  department: LaundryDepartment;
  items: Array<{ garment: Garment; inAt: string | null; waitingMinutes: number; jobDueAt: string | null; overdue: boolean }>;
  counts: Record<string, number>;
}

export interface Route {
  id: string;
  name: string;
  stages: LaundryDepartment[];
  status: "active" | "archived";
}

export interface LaundrySettings {
  minimumOrder: string;
  minimumLabel: string;
  qcRequired: boolean;
  pickupCharge: string;
  deliveryCharge: string;
  freeDeliveryOver: string | null;
  deliveryLabel: string;
  /** BT L3 (D-787): when the door code goes to the customer; the rider cash warning. */
  codeSendAt: "booking" | "out";
  riderCashLimit: string | null;
  riderCashHours: number | null;
}

export interface LaundryPackage {
  id: string;
  name: string;
  kind: "household" | "hotel" | "corporate";
  minimumOrder: string | null;
  rates: Array<{ service: string; price: string }>;
  note: string | null;
  status: "active" | "archived";
  members: number;
}

export interface Complaint {
  id: string;
  number: string;
  garmentId: string;
  garmentNumber: string;
  garmentKind: string;
  jobId: string;
  customerName: string;
  kind: "lost" | "wrong_garment" | "damaged" | "other";
  description: string;
  declaredValue: string | null;
  status: "open" | "settled" | "rejected";
  liability: string | null;
  compensation: string;
  settlement: string | null;
  decisionNote: string | null;
  createdAt: string;
}

export interface BatchListItem {
  id: string;
  number: string;
  locationId: string;
  department: string;
  machine: string | null;
  machineId?: string | null;
  loadKg?: string | null;
  program: string | null;
  status: "open" | "running" | "done" | "failed" | "cancelled";
  garmentCount: number;
  chemicalCost: string;
  costPerGarment: string;
  costPerKg?: string | null;
  startedAt: string | null;
  createdAt: string;
}

export interface Batch extends BatchListItem {
  failReason: string | null;
  recoveryBatchId: string | null;
  recoveryOfId: string | null;
  bleedRisk: boolean;
  garments: Garment[];
  chemicals: Array<{ id: string; name: string; qty: string; unitCost: string | null; lineCost: string }>;
}

// ------------------------------------------------------------------ BT L2 (D-783)

export interface GarmentScanAnswer {
  scan: { code: string; garmentId: string; tagId: string | null; active: boolean; tagStatus: string | null };
  garment: Garment;
}

export interface TagLabelsAnswer {
  labels: Array<{ code: string; barcode: string | null; qr: string | null; title: string; subtitle: string | null; kind: "member_card" | "garment" | "room_key" | "other" }>;
  format: "barcode" | "qr" | "both";
  copies: number;
  printJobId: string | null;
}

export type MachineType = "wash" | "dry" | "dry_clean" | "press" | "iron";

export interface Machine {
  id: string;
  assetId: string;
  assetNumber: string;
  name: string;
  machineType: MachineType;
  capacityKg: string | null;
  locationId: string;
  locationName: string | null;
  note: string | null;
  status: "active" | "archived";
  available: boolean;
  downReason: string | null;
  downSince: string | null;
  ticketNumber: string | null;
  runningBatch: string | null;
}

export interface MachineTicket {
  id: string;
  number: string;
  status: "open" | "closed" | "cancelled";
  priority: string;
  title: string;
  problem: string | null;
  openedAt: string;
  closedAt: string | null;
}

export interface MachineAsset {
  id: string;
  number: string;
  name: string;
  locationId: string | null;
  locationName: string | null;
}

export interface Rider {
  id: string;
  staffId: string;
  name: string;
  locationId: string | null;
  locationName: string | null;
  phone: string | null;
  vehicle: string | null;
  status: "active" | "archived";
}

export type ErrandStatus = "requested" | "assigned" | "out" | "done" | "failed" | "cancelled";

export interface Errand {
  id: string;
  number: string;
  kind: "pickup" | "delivery";
  jobId: string;
  jobNumber: string;
  customerId: string;
  customerName: string;
  locationId: string;
  address: string;
  phone: string | null;
  windowStart: string;
  windowEnd: string;
  riderId: string | null;
  riderName: string | null;
  status: ErrandStatus;
  charge: string;
  garmentIds: string[];
  garmentNumbers: string[];
  otpSet: boolean;
  /** BT L3 (D-787). */
  codeSentVia: "whatsapp" | "sms" | null;
  codeSentAt: string | null;
  codeResent: boolean;
  cashOnDelivery: boolean;
  cashCollected: string | null;
  proof: "otp" | "signature" | null;
  receiverName: string | null;
  garmentCount: number | null;
  attempts: number;
  failReason: string | null;
  doneAt: string | null;
  note: string | null;
  late: boolean;
  history: Array<{ id: string; outcome: "done" | "failed"; reason: string | null; note: string | null; at: string }>;
}

export interface RunList {
  riderId: string;
  riderName: string;
  day: string;
  errands: Errand[];
  counts: { todo: number; done: number; failed: number };
  /** BT L3 (D-787): the order set by hand for the day; the cash the rider holds. */
  ordered: boolean;
  cash: RiderCash;
}

/** BT L3 (D-787): what a rider holds, its age and the shop's warnings. */
export interface RiderCash {
  riderId: string;
  riderName: string;
  locationId: string | null;
  held: string;
  collected: string;
  handedIn: string;
  oldestAt: string | null;
  ageHours: number;
  warnings: Array<"over_limit" | "too_old">;
}

export interface RiderCashEntry {
  id: string;
  kind: "collected" | "handed_in";
  amount: string;
  errandId: string | null;
  saleId: string | null;
  receiptId: string | null;
  registerSessionId: string | null;
  note: string | null;
  at: string;
}

export interface DrawerChoice {
  id: string;
  number: string;
  registerId: string;
  registerName: string;
  locationId: string;
  openedAt: string;
}

export interface CustomerAddress {
  id: string;
  label: string;
  address: string;
  area: string | null;
  status: "active" | "archived";
}

export interface OperationsReport {
  fromDay: string;
  toDay: string;
  locationId: string | null;
  garments: { received: number; handedOver: number; inProcessNow: number; rewashed: number; rewashRate: string };
  turnaround: Array<{ service: string; garments: number; averageHours: number | null }>;
  departments: Array<{ department: LaundryDepartment; passes: number; averageMinutes: number | null; totalMinutes: number }>;
  qc: { checks: number; failed: number; failRate: string };
  batches: { batches: number; failed: number; garments: number; kg: string; cost: string; costPerGarment: string | null; costPerKg: string | null };
  complaints: { opened: number; byKind: Record<string, number>; settled: number; compensationPaid: string; payout: string; storeCredit: string };
  deliveries: { deliveriesDone: number; pickupsDone: number; failedAttempts: number; failedByReason: Record<string, number>; charges: string };
}
