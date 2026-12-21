import { apiFetch } from "@/lib/api/fetch";
import { refusalOfBody } from "@/lib/api/refusal";

/**
 * BT H1 Hotel (D-781): the hotel screens' calls to `/api/v1/hotel/*`, through the app's `apiFetch` (its session, its tenant)
 * with a refusal thrown as Posify's `ApiClientError` (`describeApiError` reads it). Money comes back as decimal strings
 * (the contracts' Money): `num` reads them.
 */

type Query = Record<string, string | number | boolean | null | undefined>;

function queryString(query?: Query): string {
  if (!query) return "";
  const params = new URLSearchParams();
  for (const [key, value] of Object.entries(query)) if (value !== undefined && value !== null && value !== "") params.set(key, String(value));
  const text = params.toString();
  return text ? `?${text}` : "";
}

export async function hotelCall<T>(method: "GET" | "POST" | "PUT", path: string, options: { query?: Query; body?: unknown } = {}): Promise<T> {
  const init: RequestInit = { method };
  if (options.body !== undefined) {
    init.headers = { "Content-Type": "application/json" };
    init.body = JSON.stringify(options.body);
  }
  const response = await apiFetch(`/api/hotel${path}${queryString(options.query)}`, init);
  const json = (await response.json().catch(() => null)) as unknown;
  if (!response.ok) throw refusalOfBody(json as never, response);
  const envelope = json as { data?: unknown } | null;
  return (envelope && typeof envelope === "object" && "data" in envelope ? envelope.data : json) as T;
}

export const hGet = <T>(path: string, query?: Query) => hotelCall<T>("GET", path, { query });
export const hPost = <T>(path: string, body: unknown) => hotelCall<T>("POST", path, { body });
export const hPut = <T>(path: string, body: unknown) => hotelCall<T>("PUT", path, { body });

/** A decimal string (or number) as a number. */
export const num = (value: string | number | null | undefined): number => (value === null || value === undefined || value === "" ? 0 : Number(value));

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

export const MEAL_PLANS = ["room_only", "breakfast", "half_board", "full_board"] as const;
export const RATE_KINDS = ["standard", "corporate", "agent", "long_stay", "promo"] as const;
export const SOURCES = ["walk_in", "phone", "email", "website", "corporate", "agent", "ota", "other"] as const;
export const ID_KINDS = ["nid", "passport", "birth_certificate", "driving_licence", "other"] as const;
export const HOUSEKEEPING = ["clean", "dirty", "inspected"] as const;
export const OCCUPANCY = ["vacant", "occupied"] as const;

// ------------------------------------------------------------------ the wire's shapes (packages/contracts/src/routes/hotel.ts)

export interface HotelSettings {
  weekendNights: number[];
  checkInTime: string;
  checkOutTime: string;
  childMaxAge: number;
  holdHours: number;
  maxStayNights: number;
  earlyGraceMinutes: number;
  earlyPercent: number;
  earlyFullNightBefore: string;
  lateGraceMinutes: number;
  latePercent: number;
  lateFullNightAfter: string;
}

export interface RoomType {
  id: string;
  name: string;
  code: string | null;
  description: string | null;
  baseAdults: number;
  baseChildren: number;
  maxAdults: number;
  maxChildren: number;
  maxExtraBeds: number;
  beds: string | null;
  bedCount: number;
  amenities: string[];
  ac: boolean;
  imageUrls: string[];
  sizeSqft: number | null;
  sortOrder: number;
  status: "active" | "archived";
  inventory: Array<{ locationId: string; rooms: number; outOfOrderToday: number }>;
  roomCount: number;
}

export interface Room {
  id: string;
  locationId: string;
  locationName: string | null;
  roomType: { id: string; name: string; code: string | null };
  number: string;
  floor: string | null;
  building: string | null;
  beds: string | null;
  bedCount: number;
  amenities: string[];
  ac: boolean;
  imageUrls: string[];
  maxAdults: number;
  maxChildren: number;
  maxExtraBeds: number;
  own: { beds: string | null; bedCount: number | null; ac: boolean | null; maxAdults: number | null; maxChildren: number | null; amenities: string[]; imageUrls: string[] };
  note: string | null;
  occupancy: (typeof OCCUPANCY)[number];
  housekeeping: (typeof HOUSEKEEPING)[number];
  outOfOrder: boolean;
  outOfOrderReason: string | null;
  outOfOrderFrom: string | null;
  outOfOrderUntil: string | null;
  outOfOrderToday: boolean;
  sortOrder: number;
  status: "active" | "archived";
}

export interface RatePlan {
  id: string;
  roomType: { id: string; name: string };
  name: string;
  code: string | null;
  kind: (typeof RATE_KINDS)[number];
  mealPlan: (typeof MEAL_PLANS)[number];
  customer: { id: string; name: string } | null;
  minNights: number;
  maxNights: number | null;
  weekdayPrice: string;
  weekendPrice: string | null;
  extraAdultPrice: string;
  extraChildPrice: string;
  extraBedPrice: string;
  validFrom: string | null;
  validTo: string | null;
  isDefault: boolean;
  note: string | null;
  status: "active" | "archived";
  prices: Array<{ id: string; label: string | null; fromDate: string; toDate: string; price: string; weekendPrice: string | null }>;
}

export interface AvailabilityType {
  roomType: { id: string; name: string; code: string | null; baseAdults: number; baseChildren: number; maxAdults: number; maxChildren: number; maxExtraBeds: number; imageUrls?: string[] };
  roomCount: number;
  free: number;
  perNight: Array<{ night: string; free: number }>;
  /** B17: the type's rooms out of order on some night of the stay. Absent from an older server: none. */
  outOfOrder?: number;
  freeRooms: Array<{ id: string; number: string; floor: string | null; imageUrls?: string[] }>;
  fits: boolean;
  plans: Array<{ id: string; name: string; kind: string; mealPlan: string; isDefault: boolean; total: string; averageNightly: string }>;
}

export interface Availability {
  locationId: string;
  arrival: string;
  departure: string;
  nights: string[];
  types: AvailabilityType[];
}

export interface CalendarCell {
  night: string;
  reservationId: string;
  number: string;
  status: string;
  name: string;
  assigned: boolean;
  arrival: string;
  departure: string;
  groupName: string | null;
}

export interface RoomCalendar {
  locationId: string;
  locationName: string | null;
  fromDay: string;
  days: string[];
  rooms: Array<{ id: string; number: string; floor: string | null; building: string | null; roomType: { id: string; name: string; code: string | null }; occupancy: string; housekeeping: string; outOfOrderNights: string[]; cells: CalendarCell[] }>;
}

export interface Guest {
  id: string;
  customer: { id: string; name: string } | null;
  fullName: string;
  phone: string | null;
  email: string | null;
  gender: "male" | "female" | "other" | null;
  dateOfBirth: string | null;
  nationality: string | null;
  idKind: (typeof ID_KINDS)[number] | null;
  idNumber: string | null;
  idMasked: boolean;
  idCountry: string | null;
  idExpiry: string | null;
  photoUrl: string | null;
  idImageUrl: string | null;
  address: string | null;
  company: string | null;
  vip: boolean;
  vipNote: string | null;
  note: string | null;
  status: "active" | "archived";
}

export interface GuestDetail {
  guest: Guest;
  stays: Array<{ reservationId: string; number: string; locationId: string; arrival: string; departure: string; nights: number; status: string; role: "stayed" | "booked"; roomTotal: string }>;
  summary: { stays: number; nights: number; roomTotal: string; lastDeparture: string | null };
}

/** BT H2 (D-784): + in_house and checked_out. */
export const RESERVATION_STATUSES = ["hold", "confirmed", "cancelled", "no_show", "in_house", "checked_out"] as const;
export type ReservationStatus = (typeof RESERVATION_STATUSES)[number];

export interface ReservationSummary {
  id: string;
  number: string;
  locationId: string;
  status: ReservationStatus;
  holdUntil: string | null;
  holdExpired: boolean;
  source: string;
  sourceRef: string | null;
  agentId: string | null;
  booker: { customerId: string | null; name: string; phone: string | null; email: string | null };
  groupName: string | null;
  arrival: string;
  departure: string;
  nights: number;
  adults: number;
  children: number;
  roomCount: number;
  roomTotal: string;
  version: number;
}

export interface Reservation extends ReservationSummary {
  locationName: string | null;
  specialRequests: string | null;
  note: string | null;
  cancelReason: string | null;
  checkedInAt?: string | null;
  checkedOutAt?: string | null;
  rooms: Array<{
    id: string;
    roomType: { id: string; name: string; code: string | null };
    ratePlan: { id: string; name: string; kind: string } | null;
    mealPlan: string;
    adults: number;
    children: number;
    extraBeds: number;
    roomPinned: boolean;
    roomAssigned: boolean;
    status: "active" | "cancelled";
    lineTotal: string;
    room: { id: string; number: string } | null;
    guest: { id: string; fullName: string } | null;
    nights: Array<{ id: string; night: string; room: { id: string; number: string }; priceSource: string; rate: string; extraAdults: string; extraChildren: string; extraBeds: string; amount: string }>;
  }>;
  guests: Array<{ id: string; guestId: string; fullName: string; phone: string | null; vip: boolean; kind: "adult" | "child"; isPrimary: boolean; reservationRoomId: string | null }>;
  events: Array<{ kind: string; at: string; actorId: string | null }>;
}

// ------------------------------------------------------------------ BT H2 (D-784): the front desk, folios, deposits

export const FOLIO_KINDS = ["guest", "room", "group", "company"] as const;
export type FolioKind = (typeof FOLIO_KINDS)[number];
export const FOLIO_STATUSES = ["open", "billed", "closed"] as const;
export type FolioStatus = (typeof FOLIO_STATUSES)[number];
// HC lane B (D-811): + fnb, food and drink posted at the desk.
export const FOLIO_LINE_KINDS = ["room_night", "extra", "early_check_in", "late_check_out", "damage", "room_charge", "adjustment", "fnb"] as const;
export type FolioLineKind = (typeof FOLIO_LINE_KINDS)[number];
export type FolioEntry = "charge" | "reversal" | "transfer_out" | "transfer_in";
export const DEPOSIT_STATUSES = ["held", "applied", "refunded", "settled"] as const;
export type DepositStatus = (typeof DEPOSIT_STATUSES)[number];
export type HotelMoneyKind = "deposit_charge" | "deposit_refund" | "folio_payment" | "folio_refund" | "room_charge" | "room_charge_void" | "final_bill" | "transfer" | "ota_prepaid" | "opening_balance"; // HC lane E (D-814): + ota_prepaid, opening_balance
/** The till's tenders a deposit, a folio payment or a refund is taken by. */
export const DESK_TENDERS = ["cash", "card", "bank", "bkash", "nagad", "manual", "rocket"] as const;
export type DeskTender = (typeof DESK_TENDERS)[number];

export interface DeskRow extends ReservationSummary {
  rooms: Array<{ lineId: string; roomType: string; room: { id: string; number: string } | null; assigned: boolean; guest: string | null }>;
  ready: boolean;
  folios: { open: number; billed: number; closed: number };
}

export interface FrontDeskBoard {
  locationId: string;
  day: string;
  arrivals: DeskRow[];
  departures: DeskRow[];
  inHouse: DeskRow[];
}

export interface FolioListRow {
  id: string;
  number: string;
  kind: FolioKind;
  status: FolioStatus;
  locationId: string;
  reservationId: string | null;
  reservationNumber: string | null;
  reservationRoomId: string | null;
  payer: { customerId: string | null; name: string };
  version: number;
  createdAt: string;
  balance: string;
  charges: string;
}

export interface Deposit {
  id: string;
  reservationId: string;
  reservationNumber: string | null;
  folioId: string;
  folioNumber: string | null;
  locationId: string;
  customerId: string | null;
  amount: string;
  method: string;
  reference: string | null;
  appliedAmount: string;
  keptAmount: string;
  refundedAmount: string;
  heldAmount: string;
  status: DepositStatus;
  settledAt: string | null;
  createdAt: string;
}

export interface StayTimeQuote {
  lineId: string;
  roomNumber: string | null;
  night: string;
  nightPrice: string;
  charge: { kind: "early" | "late"; minutes: number; basis: "none" | "grace" | "percent" | "full"; percent: number; amount: string };
}

export interface Stay {
  reservation: Reservation;
  today: string;
  folios: FolioListRow[];
  deposits: Deposit[];
  depositHeld: string;
  keys: Array<{ lineId: string; roomNumber: string | null; keys: Array<{ id: string; code: string; issuedAt: string }> }>;
  early: StayTimeQuote[] | null;
  late: StayTimeQuote[] | null;
}

export interface IssuedKey {
  id: string;
  code: string;
  kind: string;
  subjectLabel: string | null;
  status: string;
  issuedAt: string;
}

export interface FolioLine {
  id: string;
  kind: FolioLineKind;
  entry: FolioEntry;
  description: string;
  night: string | null;
  quantity: string;
  unitPrice: string;
  amount: string;
  ofLineId: string | null;
  sourceSale: { id: string; number: string | null } | null;
  billedSaleId: string | null;
  reason: string | null;
  open: boolean;
  postedAt: string;
}

export interface Folio extends Omit<FolioListRow, "balance" | "charges"> {
  reservation: { id: string; number: string; status: ReservationStatus; arrival: string; departure: string; bookerName: string } | null;
  room: { id: string; number: string } | null;
  finalSale: { id: string; number: string | null; total: string } | null;
  billedAt: string | null;
  closedAt: string | null;
  note: string | null;
  lines: FolioLine[];
  totals: { billed: string; unbilled: string; charges: string; paid: string; deposits: string; balance: string; byKind: Record<string, string> };
  deposits: Array<{ id: string; amount: string; method: string; appliedAmount: string; keptAmount: string; refundedAmount: string; heldAmount: string; status: DepositStatus; createdAt: string }>;
  money: Array<{ id: string; kind: HotelMoneyKind; amount: string; method: string | null; reference: string | null; saleId: string | null; note: string | null; posted: boolean; at: string }>;
}

/** A request key for a money write (a deposit): the same key twice takes it once. */
export function requestKey(prefix: string): string {
  const random = typeof crypto !== "undefined" && "randomUUID" in crypto ? crypto.randomUUID().replace(/-/g, "") : Math.random().toString(36).slice(2);
  return `${prefix}_${random}`.slice(0, 64);
}
