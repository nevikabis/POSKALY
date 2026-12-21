import { apiFetch } from "@/lib/api/fetch";
import { refusalOfBody } from "@/lib/api/refusal";

/**
 * BT C1 Catering (D-805): the catering screens' calls to `/api/v1/catering/*`, through the app's `apiFetch` (its session,
 * its tenant), a refusal thrown as Posify's `ApiClientError` (`describeApiError` reads it). Money comes back as decimal
 * strings (the contracts' Money): `num` reads them. C2–C4's tabs call their own routes with `cateringCall`.
 */

type Query = Record<string, string | number | boolean | null | undefined>;

function queryString(query?: Query): string {
  if (!query) return "";
  const params = new URLSearchParams();
  for (const [key, value] of Object.entries(query)) if (value !== undefined && value !== null && value !== "") params.set(key, String(value));
  const text = params.toString();
  return text ? `?${text}` : "";
}

export async function cateringCall<T>(method: "GET" | "POST" | "PUT" | "PATCH", path: string, options: { query?: Query; body?: unknown } = {}): Promise<T> {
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

export const cGet = <T>(path: string, query?: Query) => cateringCall<T>("GET", path, { query });
export const cPost = <T>(path: string, body: unknown) => cateringCall<T>("POST", path, { body });
export const cPut = <T>(path: string, body: unknown) => cateringCall<T>("PUT", path, { body });
export const cPatch = <T>(path: string, body: unknown) => cateringCall<T>("PATCH", path, { body });

/** A decimal string (or number) as a number. */
export const num = (value: string | number | null | undefined): number => (value === null || value === undefined || value === "" ? 0 : Number(value));

/** An amount as the page shows it (two places, the browser's grouping). */
/** A wall-clock time without its seconds ("19:00:00" → "19:00"; D-817). */
export const hhmm = (value: string | null | undefined): string => {
  const match = /^(\d{1,2}):(\d{2})/.exec(String(value ?? "").trim());
  return match ? `${match[1]!.padStart(2, "0")}:${match[2]}` : String(value ?? "");
};

export const money = (value: string | number | null | undefined): string => num(value).toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 });

/** Today as YYYY-MM-DD in the browser's zone (a form's default; the server checks against the shop's day). */
export function todayDay(): string {
  const now = new Date();
  return new Date(now.getTime() - now.getTimezoneOffset() * 60_000).toISOString().slice(0, 10);
}

export function addDays(day: string, days: number): string {
  const date = new Date(`${day}T00:00:00Z`);
  date.setUTCDate(date.getUTCDate() + days);
  return date.toISOString().slice(0, 10);
}

/** A request key: the same create twice makes one event. */
export function requestKey(prefix: string): string {
  const random = typeof crypto !== "undefined" && "randomUUID" in crypto ? crypto.randomUUID().replace(/-/g, "") : Math.random().toString(36).slice(2);
  return `${prefix}_${random}`.slice(0, 64);
}

export const EVENT_STATUSES = ["inquiry", "quoted", "confirmed", "in_production", "served", "closed", "cancelled"] as const;
export type EventStatus = (typeof EVENT_STATUSES)[number];
export const SESSION_STATUSES = ["planned", "served", "cancelled"] as const;
export type SessionStatus = (typeof SESSION_STATUSES)[number];
export const EVENT_TYPES = ["wedding", "holud", "reception", "akika", "birthday", "office", "religious", "other"] as const;
export type EventType = (typeof EVENT_TYPES)[number];
export const BILL_GUESTS = ["max", "guaranteed", "served"] as const;

/** The badge colour of an event's status. */
export function statusVariant(status: EventStatus | SessionStatus): "warning" | "success" | "neutral" | "danger" | "info" {
  if (status === "cancelled") return "danger";
  if (status === "confirmed" || status === "in_production") return "success";
  if (status === "served" || status === "planned") return "info";
  if (status === "quoted") return "warning";
  return "neutral";
}

// ------------------------------------------------------------------ the wire's shapes (packages/contracts/src/routes/catering.ts)

export interface CateringSettings {
  minAdvancePercent: number;
  cancelSteps: Array<{ daysBefore: number; keepPercent: number }>;
  billGuests: (typeof BILL_GUESTS)[number];
  guestLockDays: number;
  productionBufferPercent: number;
  dailyGuestCapacity: number | null;
  reminderDaysBefore: number;
}

export interface PackageItem {
  id: string;
  productId: string;
  productName: string;
  variantId: string | null;
  variantName: string | null;
  portionPerGuest: string;
  extraPrice: string;
}

export interface PackageSection {
  id: string;
  name: string;
  minChoose: number;
  maxChoose: number;
  items: PackageItem[];
}

export interface CateringPackage {
  id: string;
  name: string;
  description: string | null;
  pricePerGuest: string;
  minGuests: number;
  productId: string;
  productName: string;
  sortOrder: number;
  status: "active" | "archived";
  sections: PackageSection[];
  updatedAt: string;
}

export interface MenuLine {
  id: string;
  kind: "package" | "dish" | "extra";
  packageId: string | null;
  packageName: string | null;
  sectionId: string | null;
  sectionName: string | null;
  productId: string;
  productName: string;
  variantId: string | null;
  variantName: string | null;
  portionPerGuest: string;
  qty: string;
  unitPrice: string;
  amount: string;
  note: string | null;
  sortOrder: number;
}

export interface CateringSession {
  id: string;
  eventId: string;
  name: string;
  serveDate: string;
  serveAt: string;
  endsAt: string | null;
  venue: string | null;
  address: string | null;
  guestsExpected: number;
  guestsGuaranteed: number | null;
  guestsServed: number | null;
  guests: number;
  status: SessionStatus;
  vehicleId: string | null;
  driverStaffId: string | null;
  departAt: string | null;
  note: string | null;
  sortOrder: number;
  servedAt: string | null;
  cancelledAt: string | null;
  cancelReason: string | null;
  guestsLocked: boolean;
  menu: MenuLine[];
  total: string;
}

export interface CateringTerms {
  id: string;
  quotationId: string;
  revision: number;
  acceptedAt: string;
  lines: Array<{ productId: string; variantId: string | null; name: string; qty: string; unitPrice: string; amount: string; sessionId: string | null }>;
  terms: string | null;
  total: string;
  sessionTotals: Array<{ sessionId: string; total: string }>;
  instalments: Array<{ label: string; percent: number; due: string | null }>;
}

export interface CapacityWarning {
  day: string;
  guests: number;
  capacity: number;
}

export interface CateringEvent {
  id: string;
  number: string;
  customerId: string;
  customerName: string;
  customerPhone: string | null;
  locationId: string;
  locationName: string;
  contactName: string | null;
  contactPhone: string | null;
  eventType: EventType;
  title: string | null;
  status: EventStatus;
  quotationId: string | null;
  quotation: { id: string; number: string; status: string; revision: number; total: string; validUntil: string } | null;
  termsId: string | null;
  terms: CateringTerms | null;
  projectId: string | null;
  saleId: string | null;
  closeKey: string | null;
  contractTotal: string;
  estimateTotal: string;
  requoteDue: boolean;
  note: string | null;
  version: number;
  confirmedAt: string | null;
  confirmOverrideReason: string | null;
  cancelledAt: string | null;
  cancelReason: string | null;
  createdBy: string | null;
  createdAt: string;
  updatedAt: string;
  firstDay: string | null;
  lastDay: string | null;
  sessions: CateringSession[];
  changes: Array<{ id: string; sessionId: string | null; kind: string; detail: Record<string, unknown>; reason: string | null; actorName: string | null; createdAt: string }>;
  warnings: CapacityWarning[];
}

export interface EventSummary {
  id: string;
  number: string;
  title: string | null;
  eventType: EventType;
  status: EventStatus;
  customerId: string;
  customerName: string;
  customerPhone: string | null;
  locationId: string;
  locationName: string;
  contractTotal: string;
  firstDay: string | null;
  lastDay: string | null;
  sessions: number;
  guests: number;
  createdAt: string;
}

export interface CalendarSession {
  sessionId: string;
  eventId: string;
  number: string;
  title: string | null;
  eventType: EventType;
  eventStatus: EventStatus;
  customerName: string;
  locationId: string;
  name: string;
  serveDate: string;
  serveAt: string;
  endsAt: string | null;
  venue: string | null;
  guests: number;
  status: SessionStatus;
}

export interface CateringCalendar {
  from: string;
  to: string;
  capacity: number | null;
  days: Array<{ day: string; guests: number; sessions: number; over: boolean }>;
  sessions: CalendarSession[];
  warnings: CapacityWarning[];
}

/** What the member may do on the catering pages (the server reads their keys). */
export interface CateringCan {
  manage: boolean;
  cancel: boolean;
  confirmOverride: boolean;
  /** Posmic D-856: sends and accepts the event's quotation from the event's page (`quotations.create`, the quotation routes' key). */
  quote?: boolean;
  payments: boolean;
  close: boolean;
  production: boolean;
  logistics: boolean;
}

export const CATERING_SECTIONS = ["calendar", "events", "packages", "settings"] as const;
export type CateringSection = (typeof CATERING_SECTIONS)[number];

/** The menu entry each page is (`nav.<key>`, lib/navigation/nav.ts): the page's title says the menu's words. */
export const CATERING_NAV_KEYS: Readonly<Record<CateringSection, string>> = {
  calendar: "cateringCalendar",
  events: "cateringEvents",
  packages: "cateringPackages",
  settings: "cateringSettings",
};
