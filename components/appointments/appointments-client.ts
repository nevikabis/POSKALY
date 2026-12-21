import { refusalOfBody } from "@/lib/port-shims/refusal";

/**
 * CG3 W3-T4 (SV1 to SV13): the browser's calls to the appointments routes
 * (packages/contracts/src/routes/appointments.ts, `APPOINTMENTS_CONTRACTS`). Written against the contract by hand (money is a
 * decimal string) because the generated client's types exist only once `openapi:build` has run with the join's barrel line.
 * Staff calls use the session; public calls name the business with `X-Tenant-Handle`. A refusal throws `ApiClientError`
 * (`describeApiError`); a 409 carries the reason in words.
 */

export type AppointmentStatus = "requested" | "confirmed" | "checked_in" | "in_progress" | "completed" | "no_show" | "cancelled";
export type DepositStatus = "due" | "paid" | "kept" | "refunded";
export type Source = "staff" | "booking_page" | "portal";
export type TimeOfDay = "any" | "morning" | "afternoon" | "evening";

export interface AppointmentItem {
  id: string;
  productId: string;
  name: string;
  employeeId: string | null;
  employeeName: string | null;
  resourceId: string | null;
  resourceName: string | null;
  levelId: string | null;
  startsAt: string;
  endsAt: string;
  durationMinutes: number;
  price: string;
  holdingId: string | null;
  /** BT T2 Clinic (D-755): how a doctor's consultation was priced at booking; null for any other line. */
  visitKind?: VisitKind | null;
  followUpOf?: string | null;
}

/** BT T2 Clinic (D-755): a consultation's kind of visit. */
export type VisitKind = "new" | "follow_up" | "report";

/** BT T2 Clinic (D-755): the doctor's serial a check-in issued. */
export interface AppointmentSerial {
  ticketId: string;
  label: string;
  serviceId: string;
  serviceName: string;
  status: string;
  nowServing: string | null;
  ahead: number;
}

export interface Appointment {
  id: string;
  number: string;
  locationId: string;
  customerId: string;
  customerName: string;
  customerPhone: string | null;
  customerEmail: string | null;
  status: AppointmentStatus;
  source: Source;
  startsAt: string;
  endsAt: string;
  total: string;
  note: string | null;
  staffNote: string | null;
  /** Clinic port fixes: one appointment's read only (`GET /api/appointments/:id`): the person may change it. */
  mayAct?: boolean;
  recurrenceId: string | null;
  recurrenceIndex: number | null;
  deposit: { status: DepositStatus; amount: string; requestId: string | null; receiptId: string | null; settledAt: string | null } | null;
  holdExpiresAt: string | null;
  cancelledByCustomer: boolean;
  cancelReason: string | null;
  policyOutcome: "free" | "late" | "no_show" | null;
  feeAmount: string | null;
  feeKept: string | null;
  /** P3B (D-670): what the fee asked beyond the deposit kept, put on the customer's account as a credit sale. */
  feeCharge: { saleId: string; number: string; amount: string; due: string; voided: boolean } | null;
  saleId: string | null;
  items: AppointmentItem[];
  /** BT T2 Clinic (D-755): null when no serial was issued. */
  serial?: AppointmentSerial | null;
  version: number;
}

export interface Slot {
  startsAt: string;
  endsAt: string;
  employeeId: string;
  employeeIds: string[];
  resourceIds: string[];
  durationMinutes: number;
  price: string | null;
  timeOfDay: "morning" | "afternoon" | "evening";
}
export interface SlotDays {
  zone: string;
  /** `offDuty` (staff only) names the people asked for who have no shift that day. */
  days: Array<{ day: string; slots: Slot[]; offDuty?: string[] }>;
}

export interface ChangeRequest {
  id: string;
  appointmentId: string;
  appointmentNumber: string;
  customerName: string;
  currentStartsAt: string;
  requestedStartsAt: string;
  requestedEmployeeName: string | null;
  employeeNames: string[];
  note: string | null;
  status: "open" | "accepted" | "declined" | "expired";
  expiresAt: string;
  createdAt: string;
}

export interface WaitlistEntry {
  id: string;
  customerName: string;
  productId: string;
  productName: string;
  employeeName: string | null;
  weekdays: number[];
  timeOfDay: TimeOfDay;
  status: "waiting" | "offered" | "booked" | "expired";
  offeredStartsAt: string | null;
  offeredUntil: string | null;
  createdAt: string;
}

export interface ServiceBooking {
  productId: string;
  productName: string;
  price: string;
  isBookable: boolean;
  durationMinutes: number;
  bufferBeforeMinutes: number;
  bufferAfterMinutes: number;
  capacity: number;
  colour: string | null;
  skillsNeeded: string[];
  levelPricing: boolean;
  levelPrices: Array<{ levelId: string; price: string; durationMinutes: number | null }>;
  bookableOnline: boolean;
  deposit: { kind: "none" | "fixed" | "percent"; value: string | null };
  resources: Array<{ resourceId: string | null; resourceType: string | null; quantity: number }>;
}

export interface Resource {
  id: string;
  name: string;
  resourceType: string;
  locationId: string;
  capacity: number;
  colour: string | null;
  isBookable: boolean;
  blocks: Array<{ id: string; from: string; to: string; reason: string; repeat: "none" | "weekly" }>;
  serviceIds: string[];
  futureUses?: number;
}

export interface StaffSetup {
  employeeId: string;
  name: string;
  role: string | null;
  locationIds: string[];
  isBookable: boolean;
  bookableOnline: boolean;
  levelId: string | null;
  levelName: string | null;
  serviceIds: string[];
  skills: string[];
}

export interface PublicAppointment {
  number: string;
  status: AppointmentStatus;
  startsAt: string;
  endsAt: string;
  zone: string;
  branch: { name: string; address: string | null; phone: string | null };
  items: Array<{ name: string; employeeName: string | null; startsAt: string; endsAt: string; price: string }>;
  total: string;
  deposit: { status: DepositStatus; amount: string; payUrl: string | null } | null;
  holdExpiresAt: string | null;
  phoneMasked: string;
  policy: string;
  cancelOutcome: string | null;
  canCancel: boolean;
  canRequestChange: boolean;
  openRequest: { requestedStartsAt: string; expiresAt: string } | null;
  cancelledAt: string | null;
  cancelReason: string | null;
}

export interface PublicPageView {
  branch: { id: string; name: string; address: string | null; phone: string | null };
  zone: string;
  page: { enabled: boolean; intro: string; showPrices: boolean; chooseStaff: boolean; showStaffPhotos: boolean; email: "required" | "optional" | "hidden"; note: "optional" | "hidden"; who: "anyone" | "signed_in" };
  policy: string;
  services: Array<{ id: string; name: string; durationMinutes: number; price: string | null; depositAmount: string | null }>;
  minNoticeHours: number;
  maxAheadDays: number;
  waitlistEnabled: boolean;
}

export interface PortalRow {
  token: string;
  number: string;
  status: AppointmentStatus;
  startsAt: string;
  endsAt: string;
  zone: string;
  serviceNames: string[];
  employeeNames: string[];
  total: string;
  depositStatus: DepositStatus | null;
  firstProductId: string | null;
  firstEmployeeId: string | null;
  locationId: string;
}

export interface Page<T> {
  items: T[];
  nextCursor?: string | null;
  total?: number;
}

export function newKey(): string {
  return typeof crypto !== "undefined" && "randomUUID" in crypto ? crypto.randomUUID().replace(/-/g, "") : `k${Date.now().toString(36)}${Math.random().toString(36).slice(2, 12)}`;
}

async function send<T>(method: string, path: string, body?: unknown, headers: Record<string, string> = {}): Promise<T> {
  const response = await fetch(path, {
    method,
    headers: { ...(body === undefined ? {} : { "content-type": "application/json" }), ...(method === "GET" ? {} : { "idempotency-key": newKey() }), ...headers },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
  const payload = (await response.json().catch(() => null)) as { data?: unknown } | null;
  if (!response.ok) throw refusalOfBody(payload, response);
  return (payload && typeof payload === "object" && "data" in payload ? payload.data : payload) as T;
}

export const query = (values: Record<string, string | number | boolean | undefined | null>) => {
  const search = new URLSearchParams();
  for (const [name, value] of Object.entries(values)) if (value !== undefined && value !== null && value !== "") search.set(name, String(value));
  const text = search.toString();
  return text ? `?${text}` : "";
};

const A = "/api/appointments";

// ── Staff ─────────────────────────────────────────────────────────────────────────────────────
export const listAppointments = (q: Record<string, string | number | undefined>) => send<Page<Appointment> & { total: number }>("GET", `${A}${query({ limit: 100, ...q })}`);
export const getCalendar = (q: { locationId: string; from: string; to: string; employeeId?: string }) => send<{ appointments: Appointment[]; count: number; expected: string }>("GET", `${A}/calendar${query(q)}`);
export const getSlots = (q: { locationId: string; productId: string; fromDay: string; toDay: string; employeeId?: string; resourceId?: string; exceptAppointmentId?: string; items?: string }) => send<SlotDays>("GET", `${A}/slots${query(q)}`);
/** The `items` of a slots query: every service in order, `productId[:employeeId]`; none for a single service. */
export const slotItems = (items: ReadonlyArray<{ productId: string; employeeId?: string | null }>): string | undefined =>
  items.length > 1 ? items.map((item) => (item.employeeId ? `${item.productId}:${item.employeeId}` : item.productId)).join(",") : undefined;
export const getAppointment = (id: string) => send<Appointment>("GET", `${A}/${id}`);
export interface CreateBody {
  locationId: string;
  customerId?: string | null;
  newCustomer?: { name: string; phone?: string | null; email?: string | null } | null;
  items: Array<{ productId: string; employeeId?: string | null; resourceId?: string | null; visitKind?: "report" | null }>;
  startsAt: string;
  note?: string | null;
  repeat?: { frequency: "weekly" | "biweekly" | "monthly"; count?: number | null; until?: string | null; bookRest?: boolean } | null;
  sendDepositLink?: boolean;
  depositAmount?: number | null;
  idempotencyKey: string;
}
export const createAppointment = (body: CreateBody) =>
  send<{ appointments: Appointment[]; skipped: Array<{ startsAt: string; reason: string }>; depositLink: { payUrl: string | null; amount: string } | null; depositError: string | null }>("POST", A, body);
export const saveNotes = (id: string, body: { note?: string | null; staffNote?: string | null }) => send<Appointment>("PATCH", `${A}/${id}/notes`, body);
export const rescheduleAppointment = (id: string, body: { startsAt: string; employeeId?: string | null; scope?: "this" | "following"; notify?: boolean; expectedVersion?: number | null }) => send<{ appointments: Appointment[] }>("POST", `${A}/${id}/reschedule`, body);
export const stepAppointment = (id: string, step: "confirm" | "check-in" | "start" | "no-show") => send<Appointment>("POST", `${A}/${id}/${step}`, {});
export interface CompleteCart {
  appointmentId: string;
  number: string;
  customerId: string;
  locationId: string;
  lines: Array<{ appointmentItemId: string; productId: string; name: string; qty: 1; unitPrice: string; employeeId: string | null; holdingId: string | null }>;
  deposit: { amount: string; receiptId: string } | null;
}
export const completeAppointment = (id: string, mode: "till" | "draft" | "none" = "till") => send<{ appointment: Appointment; draftId: string | null; cart: CompleteCart | null }>("POST", `${A}/${id}/complete`, { mode });
export const cancelPreview = (id: string, byShop: boolean) => send<{ outcome: "free" | "late" | "no_show"; keep: string; refund: string; fee: string; deposit: string; charge: string }>("GET", `${A}/${id}/cancel-preview${query({ byShop: byShop ? "true" : "false" })}`);
export const cancelAppointment = (id: string, body: { reason?: string | null; byShop?: boolean; tellCustomer?: boolean; scope?: "this" | "following" }) => send<{ appointments: Appointment[] }>("POST", `${A}/${id}/cancel`, body);
export const makeDepositLink = (id: string) => send<{ payUrl: string | null; amount: string }>("POST", `${A}/${id}/deposit-link`, {});

export const listRequests = (status: string = "open") => send<{ items: ChangeRequest[] }>("GET", `${A}/requests${query({ status })}`);
export const acceptRequest = (id: string) => send<ChangeRequest>("POST", `${A}/requests/${id}/accept`, {});
export const declineRequest = (id: string, message: string) => send<ChangeRequest>("POST", `${A}/requests/${id}/decline`, { message });
export const listWaitlist = (status: string = "open") => send<{ items: WaitlistEntry[] }>("GET", `${A}/waitlist${query({ status })}`);
export const addWaitlist = (body: Record<string, unknown>) => send<WaitlistEntry>("POST", `${A}/waitlist`, body);
export const offerWaitlist = (id: string, body: { startsAt: string; employeeId?: string | null }) => send<WaitlistEntry>("POST", `${A}/waitlist/${id}/offer`, body);
export const removeWaitlist = (id: string) => send<{ removed: true }>("POST", `${A}/waitlist/${id}/remove`, {});

export const getServiceBooking = (productId: string) => send<ServiceBooking>("GET", `${A}/services/${productId}`);
export const saveServiceBooking = (productId: string, body: Omit<ServiceBooking, "productId" | "productName" | "price" | "levelPrices" | "deposit"> & { levelPrices: Array<{ levelId: string; price: number; durationMinutes: number | null }>; deposit: { kind: "none" | "fixed" | "percent"; value: number | null } }) => send<ServiceBooking>("PUT", `${A}/services/${productId}`, body);
export const listSkills = () => send<{ items: string[] }>("GET", `${A}/skills`);
export const listResources = (q: { locationId?: string } = {}) => send<{ items: Resource[] }>("GET", `${A}/resources${query(q)}`);
export const createResource = (body: Record<string, unknown>) => send<Resource>("POST", `${A}/resources`, body);
export const updateResource = (id: string, body: Record<string, unknown>) => send<Resource>("PATCH", `${A}/resources/${id}`, body);
export const blockResource = (id: string, body: { from: string; to: string; reason: string; repeat: "none" | "weekly" }) => send<Resource>("POST", `${A}/resources/${id}/blocks`, body);
export const unblockResource = (id: string, blockId: string) => send<Resource>("DELETE", `${A}/resources/${id}/blocks/${blockId}`);
export const listStaff = (q: { locationId?: string } = {}) => send<{ items: StaffSetup[] }>("GET", `${A}/staff${query(q)}`);
export const saveStaff = (employeeId: string, body: Record<string, unknown>) => send<StaffSetup>("PUT", `${A}/staff/${employeeId}`, body);
export const saveStaffMatrix = (changes: Array<Record<string, unknown>>) => send<{ items: StaffSetup[] }>("PUT", `${A}/staff`, { changes });
export const getReport = <T>(name: "utilisation" | "no-shows" | "people" | "lead-time", q: Record<string, string | undefined>) => send<T>("GET", `${A}/reports/${name}${query(q)}`);

// ── Settings document (the `appointments` section) ───────────────────────────────────────────────────
export async function readAppointmentSettings(): Promise<{ data: Record<string, unknown>; version: string | null }> {
  const document = await send<Record<string, unknown> & { _meta?: { sectionVersions?: Record<string, string> } }>("GET", "/api/settings");
  return { data: (document.appointments as Record<string, unknown> | undefined) ?? {}, version: document._meta?.sectionVersions?.appointments ?? null };
}
export const writeAppointmentSettings = (data: unknown, version: string | null) => send<unknown>("PUT", "/api/settings", { section: "appointments", data, ...(version ? { expectedVersions: { appointments: version } } : {}) });

// ── BT T2 (D-753): the type's starter services ──────────────────────────────────────────────────────────
export interface StarterService {
  key: string;
  name: string;
  category: string;
  durationMinutes: number;
  /** The business's service of that name: added already. */
  productId: string | null;
}
export interface StarterServicesAdded {
  added: Array<{ key: string; productId: string; name: string }>;
  skipped: Array<{ key: string; productId: string; name: string }>;
}
export const listStarterServices = async () => (await send<{ items: StarterService[] }>("GET", `${A}/starter-services`)).items;
export const addStarterServices = (picks: Array<{ key: string; price: string; durationMinutes?: number }>) => send<StarterServicesAdded>("POST", `${A}/starter-services`, { picks });

// ── BT T2 Clinic (D-755): doctors' profiles and consultation fees ─────────────────────────────────────
export interface ChamberSitting {
  locationId: string;
  /** 0 Sunday … 6 Saturday. */
  weekday: number;
  from: string;
  to: string;
}
export interface DoctorFees {
  newFee: string | null;
  followUpFee: string | null;
  followUpDays: number | null;
  reportFee: string | null;
  reportDays: number | null;
}
export interface DoctorProfile {
  employeeId: string;
  employeeName: string;
  displayName: string;
  specialty: string | null;
  degrees: string | null;
  registrationNo: string | null;
  chambers: ChamberSitting[];
  consultationProductId: string | null;
  consultationName: string | null;
  fees: DoctorFees;
  ownSerial: boolean;
  serials: Array<{ locationId: string; serviceId: string; letter: string }>;
  /** BT T3 (D-756): the doctor's share, percent (decimal strings; null: none). Absent on an older server. */
  consultationSharePct?: string | null;
  labSharePct?: string | null;
  isActive: boolean;
}
export interface DoctorProfileBody {
  displayName: string | null;
  specialty: string | null;
  degrees: string | null;
  registrationNo: string | null;
  chambers: ChamberSitting[];
  consultationProductId: string | null;
  newFee: string | null;
  followUpFee: string | null;
  followUpDays: number | null;
  reportFee: string | null;
  reportDays: number | null;
  ownSerial: boolean;
  consultationSharePct?: string | null;
  labSharePct?: string | null;
  isActive: boolean;
}
export interface ConsultationQuote {
  kind: VisitKind;
  fee: string;
  followUpOf: string | null;
  daysSince: number | null;
  employeeId: string;
  productId: string;
}
export const listDoctorProfiles = async () => (await readDoctorProfiles()).items;
/** CLN-A (D-941): the profiles and whether Settings → Appointments has doctors' profiles on. */
export const readDoctorProfiles = () => send<{ items: DoctorProfile[]; enabled: boolean }>("GET", `${A}/doctors`);
export const saveDoctorProfile = (employeeId: string, body: DoctorProfileBody) => send<DoctorProfile>("PUT", `${A}/doctors/${employeeId}`, body);
export const quoteConsultation = async (q: { locationId: string; customerId: string; employeeId: string; productId: string; startsAt: string; visitKind?: "report" }) =>
  (await send<{ quote: ConsultationQuote | null }>("GET", `${A}/consultation-fee${query(q)}`)).quote;

// ── Lookups the screens share ─────────────────────────────────────────────────────────────────────────
export const listBranches = async () => (await send<{ locations: Array<{ id: string; name: string }> }>("GET", "/api/locations")).locations.map((row) => ({ id: row.id, name: row.name }));
export const listServiceProducts = async (search = "") =>
  (await send<{ items: Array<{ _id: string; name: string; price?: number | string }> }>("GET", `/api/products${query({ limit: 100, kind: "service", status: "active", search: search || undefined })}`)).items.map((row) => ({ id: row._id, name: row.name, price: String(row.price ?? "0") }));
export const searchCustomers = async (term: string) =>
  (await send<{ items: Array<{ _id?: string; id?: string; name: string; phone?: string | null }> }>("GET", `/api/customers${query({ limit: 8, search: term })}`)).items.map((row) => ({ id: String(row._id ?? row.id), name: row.name, phone: row.phone ?? null }));
export const customerPackages = (customerId: string, productId: string) =>
  send<{ holdings: Array<{ id: string; planName: string; left: number; endsOn: string | null; coversItem: boolean }> }>("GET", `/api/customers/${customerId}/memberships${query({ productId })}`);

// ── Public ──────────────────────────────────────────────────────────────────────────────────────
const P = "/api/public/appointments";
const h = (handle: string) => ({ "x-tenant-handle": handle });
export const publicBranches = (handle: string) => send<{ items: Array<{ id: string; name: string; address: string | null; phone: string | null }> }>("GET", `${P}/branches`, undefined, h(handle));
export const publicPage = (handle: string, locationId: string) => send<PublicPageView>("GET", `${P}/page${query({ locationId })}`, undefined, h(handle));
export const publicPeople = (handle: string, locationId: string, productId: string) => send<{ items: Array<{ employeeId: string; name: string }> }>("GET", `${P}/people${query({ locationId, productId })}`, undefined, h(handle));
export const publicSlots = (handle: string, q: { locationId: string; productId: string; fromDay: string; toDay: string; employeeId?: string }) => send<SlotDays>("GET", `${P}/slots${query(q)}`, undefined, h(handle));
export interface PublicBookBody {
  locationId: string;
  items: Array<{ productId: string; employeeId?: string | null }>;
  startsAt: string;
  name: string;
  phone: string;
  email?: string | null;
  note?: string | null;
  offerToken?: string | null;
  agreedToPolicy?: boolean;
  idempotencyKey: string;
}
export const publicBook = (handle: string, body: PublicBookBody) => send<{ token: string; manageUrl: string; appointment: PublicAppointment; payUrl: string | null; depositError: string | null }>("POST", `${P}/book`, body, h(handle));
export const publicOffer = (handle: string, token: string) => send<{ locationId: string; productId: string; employeeId: string | null; startsAt: string; until: string; customerName: string }>("GET", `${P}/offers/${token}`, undefined, h(handle));
export const publicWaitlistJoin = (handle: string, body: Record<string, unknown>) => send<{ id: string }>("POST", `${P}/waitlist`, body, h(handle));
export const publicManage = (handle: string, token: string) => send<PublicAppointment>("GET", `${P}/manage/${token}`, undefined, h(handle));
export const publicCancel = (handle: string, token: string) => send<PublicAppointment>("POST", `${P}/manage/${token}/cancel`, {}, h(handle));
export const publicRequestChange = (handle: string, token: string, body: { startsAt: string; employeeId?: string | null; note?: string | null }) => send<PublicAppointment>("POST", `${P}/manage/${token}/request-change`, body, h(handle));
export const publicPortal = (handle: string, token = "session") => send<{ valid: false } | { valid: true; upcoming: PortalRow[]; past: PortalRow[] }>("GET", `/api/public/customers/${token}/appointments`, undefined, h(handle));
