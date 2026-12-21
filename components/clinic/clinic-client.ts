import { refusalOfBody } from "@/lib/port-shims/refusal";

/**
 * BT T3 Clinic (D-756): the browser's calls to the clinic routes (packages/contracts/src/routes/clinic.ts, `CLINIC_CONTRACTS`).
 * Money and rates are decimal strings, instants ISO. A refusal throws (`describeApiError`); a 409 carries the reason in words.
 */

export type VisitStatus = "open" | "signed" | "void";
export type LabItemStatus = "ordered" | "collected" | "resulted" | "released" | "cancelled";

export interface PrescriptionLine {
  medicine: string;
  productId: string | null;
  dose: string | null;
  frequency: string | null;
  durationDays: number | null;
  instructions: string | null;
}

export interface Vitals {
  bpSystolic: number | null;
  bpDiastolic: number | null;
  pulse: number | null;
  temperatureC: number | null;
  weightKg: number | null;
}

export interface Visit {
  id: string;
  customerId: string;
  customerName: string;
  appointmentId: string | null;
  appointmentNumber: string | null;
  locationId: string;
  doctorEmployeeId: string | null;
  doctorName: string | null;
  status: VisitStatus;
  visitAt: string;
  complaint: string | null;
  vitals: Vitals & { by: string | null; at: string | null };
  diagnosis: string | null;
  note: string | null;
  plan: string | null;
  followUpOn: string | null;
  referral: string | null;
  prescription: PrescriptionLine[];
  noteBy: string | null;
  noteAt: string | null;
  signedBy: string | null;
  signedAt: string | null;
  voidedAt: string | null;
  voidReason: string | null;
  version: number;
}

export interface Revision {
  revision: number;
  kind: "vitals" | "note" | "sign" | "amend" | "void";
  actorName: string;
  reason: string | null;
  at: string;
  changes: Array<{ field: string; before: unknown; after: unknown }>;
}

export interface LabItem {
  id: string;
  productId: string;
  name: string;
  price: string;
  status: LabItemStatus;
  billed: boolean;
  saleId: string | null;
  collectedAt: string | null;
  resultText: string | null;
  resultFileId: string | null;
  resultedAt: string | null;
  resultedBy: string | null;
  releasedAt: string | null;
  notifiedAt: string | null;
  /** CLN-B (D-942): a return took the charge back; the lab neither results nor releases it. */
  refunded?: boolean;
  refundedAt?: string | null;
}

export interface LabOrder {
  id: string;
  customerId: string;
  customerName: string;
  locationId: string;
  encounterId: string | null;
  orderedByEmployeeId: string | null;
  orderedByName: string | null;
  status: "open" | "completed" | "cancelled";
  note: string | null;
  createdAt: string;
  tests: LabItem[];
  unbilled: string;
}

export interface LabCartAnswer {
  labOrderId: string;
  /** CLN-B (D-942): every order the cart's tests come from. */
  labOrderIds?: string[];
  customerId: string;
  locationId: string;
  lines: Array<{ labOrderId?: string; labOrderItemId: string; productId: string; name: string; qty: 1; unitPrice: string }>;
}

/** CLN-B (D-942): a release, and whether the patient was really texted. */
export type LabRelease = LabOrder & { texted?: boolean; textNote?: "sent" | "queued" | "sms_off" | "no_phone" | "failed" | "none" };

/** CLN-B (D-942): a service "Order tests" offers; those under a lab category first. */
export interface LabTestChoice {
  id: string;
  name: string;
  price: string;
  lab: boolean;
}

export type TimelineEntry =
  | { kind: "visit"; at: string; visit: Visit; revisions: number; lastChangedAt: string | null }
  | { kind: "lab"; at: string; order: LabOrder }
  | { kind: "appointment"; at: string; appointment: { id: string; number: string; status: string; services: string[]; locationId: string } }
  | { kind: "bill"; at: string; bill: { saleId: string; number: string; total: string; status: string; locationId: string } };

/** CLN-C (D-943): what everyone who works with a patient sees first (GET /api/v1/clinic/patients/:id/card). */
export interface PatientCard {
  id: string;
  name: string;
  phone: string | null;
  /** `YYYY-MM-DD`, or `YYYY` when only the age was told. */
  dateOfBirth: string | null;
  sex: "female" | "male" | "other" | null;
  bloodGroup: string | null;
  allergies: string | null;
  conditions: string | null;
  emergencyName: string | null;
  emergencyPhone: string | null;
}

/** CLN-C (D-943): what the printed prescription needs beside the visit (GET /api/v1/clinic/visits/:id/prescription-sheet). */
export interface PrescriptionSheet {
  branch: { name: string; address: string | null; phone: string | null };
  doctor: { name: string; specialty: string | null; degrees: string | null; registrationNo: string | null } | null;
  patient: PatientCard;
  tests: string[];
}

export interface Settlement {
  id: string;
  employeeId: string;
  doctorName: string;
  month: string;
  consultationBilled: string;
  labBilled: string;
  refunds: string;
  share: string;
  retained: string;
  status: "closed" | "paid" | "void";
  closedAt: string;
  paidAt: string | null;
  paidReference: string | null;
}

export interface DoctorStatement {
  employeeId: string;
  doctorName: string;
  month: string;
  consultationRate: string;
  labRate: string;
  consultationBilled: string;
  labBilled: string;
  refunds: string;
  share: string;
  retained: string;
  lines: Array<{ kind: "consultation" | "lab"; saleId: string; saleNumber: string; saleLineId: string; name: string; billed: string; refunded: string; share: string; soldAt: string | null }>;
  settlement: Settlement | null;
}

function newKey(): string {
  return typeof crypto !== "undefined" && "randomUUID" in crypto ? crypto.randomUUID().replace(/-/g, "") : `k${Date.now().toString(36)}${Math.random().toString(36).slice(2, 12)}`;
}

async function send<T>(method: string, path: string, body?: unknown): Promise<T> {
  const response = await fetch(path, {
    method,
    headers: { ...(body === undefined ? {} : { "content-type": "application/json" }), ...(method === "GET" ? {} : { "idempotency-key": newKey() }) },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
  const payload = (await response.json().catch(() => null)) as { data?: unknown } | null;
  if (!response.ok) throw refusalOfBody(payload, response);
  return (payload && typeof payload === "object" && "data" in payload ? payload.data : payload) as T;
}

const query = (values: Record<string, string | undefined | null>) => {
  const search = new URLSearchParams();
  for (const [name, value] of Object.entries(values)) if (value) search.set(name, value);
  const text = search.toString();
  return text ? `?${text}` : "";
};

const C = "/api/clinic";

// ── Visits ──
export const openVisitForAppointment = (appointmentId: string) => send<Visit>("POST", `${C}/visits`, { appointmentId });
export const openWalkInVisit = (body: { customerId: string; locationId: string; doctorEmployeeId?: string | null }) => send<Visit>("POST", `${C}/visits`, body);
export const listOpenVisits = async (q: { locationId?: string; doctorEmployeeId?: string } = {}) => (await send<{ items: Visit[] }>("GET", `${C}/visits${query(q)}`)).items;
export const getVisit = (id: string) => send<Visit>("GET", `${C}/visits/${id}`);
export const visitOfAppointment = async (appointmentId: string) => (await send<{ visit: Visit | null }>("GET", `${C}/appointments/${appointmentId}/visit`)).visit;
export type VitalsBody = Partial<Vitals> & { complaint?: string | null };
export type NoteBody = { diagnosis?: string | null; note?: string | null; plan?: string | null; followUpOn?: string | null; referral?: string | null; prescription?: PrescriptionLine[] };
export const saveVitals = (id: string, version: number, body: VitalsBody) => send<Visit>("PUT", `${C}/visits/${id}/vitals`, { ...body, version });
export const saveNote = (id: string, version: number, body: NoteBody) => send<Visit>("PUT", `${C}/visits/${id}/note`, { ...body, version });
export const signVisit = (id: string, version: number) => send<Visit>("POST", `${C}/visits/${id}/sign`, { version });
export const amendVisit = (id: string, version: number, body: { reason: string; vitals?: VitalsBody; note?: NoteBody }) => send<Visit>("POST", `${C}/visits/${id}/amend`, { ...body, version });
export const voidVisit = (id: string, version: number, reason: string) => send<Visit>("POST", `${C}/visits/${id}/void`, { version, reason });
export const visitHistory = async (id: string) => (await send<{ items: Revision[] }>("GET", `${C}/visits/${id}/revisions`)).items;
export const patientCardOf = (customerId: string) => send<PatientCard>("GET", `${C}/patients/${customerId}/card`);
export const prescriptionSheet = (visitId: string) => send<PrescriptionSheet>("GET", `${C}/visits/${visitId}/prescription-sheet`);
export const patientTimeline = (customerId: string) => send<{ patient: { id: string; name: string; phone: string | null }; entries: TimelineEntry[] }>("GET", `${C}/patients/${customerId}/timeline`);

// ── Lab ──
export const listLabOrders = async (q: { state?: "open" | "unbilled" | "all"; customerId?: string; encounterId?: string; locationId?: string }) => (await send<{ items: LabOrder[] }>("GET", `${C}/lab-orders${query(q)}`)).items;
export const createLabOrder = (body: { encounterId?: string | null; customerId?: string | null; locationId?: string | null; orderedByEmployeeId?: string | null; tests: string[]; note?: string | null }) => send<LabOrder>("POST", `${C}/lab-orders`, body);
export const labCart = (orderId: string) => send<LabCartAnswer>("GET", `${C}/lab-orders/${orderId}/cart`);
export const labCartOfPatient = (q: { customerId: string; locationId?: string; encounterId?: string }) => send<LabCartAnswer>("GET", `${C}/lab-cart${query(q)}`);
export const labTestChoices = async () => (await send<{ items: LabTestChoice[] }>("GET", `${C}/lab-tests`)).items;
export const releaseLab = (orderId: string, itemIds?: string[]) => send<LabRelease>("POST", `${C}/lab-orders/${orderId}/release`, itemIds ? { itemIds } : {});
export const collectLabItem = (itemId: string) => send<LabOrder>("POST", `${C}/lab-items/${itemId}/collect`, {});
export const resultLabItem = (itemId: string, body: { resultText?: string | null; resultFileId?: string | null }) => send<LabOrder>("PUT", `${C}/lab-items/${itemId}/result`, body);
export const cancelLabItem = (itemId: string) => send<LabOrder>("POST", `${C}/lab-items/${itemId}/cancel`, {});
export const labReport = (itemId: string) => send<{ url: string; expiresAt: string | null }>("GET", `${C}/lab-items/${itemId}/report`);

// ── Doctors' settlement ──
export const monthStatements = async (month: string) => (await send<{ items: DoctorStatement[] }>("GET", `${C}/settlements${query({ month })}`)).items;
export const doctorStatement = (employeeId: string, month: string) => send<DoctorStatement>("GET", `${C}/settlements/doctors/${employeeId}${query({ month })}`);
export const closeMonth = (employeeId: string, month: string) => send<Settlement>("POST", `${C}/settlements/doctors/${employeeId}/close`, { month });
export const paySettlement = (id: string, reference: string | null) => send<Settlement>("POST", `${C}/settlements/${id}/pay`, { reference });
export const voidSettlement = (id: string) => send<Settlement>("POST", `${C}/settlements/${id}/void`, {});

/** The fields two-number vitals are typed in, as the server checks them. Pure. */
export function vitalsBodyOf(form: { complaint: string; bpSystolic: string; bpDiastolic: string; pulse: string; temperatureC: string; weightKg: string }): { body: VitalsBody } | { field: string } {
  const whole = (value: string, min: number, max: number) => (value.trim() === "" ? null : /^\d+$/.test(value.trim()) && Number(value) >= min && Number(value) <= max ? Number(value) : Number.NaN);
  const decimal = (value: string, min: number, max: number) => (value.trim() === "" ? null : /^\d+(\.\d+)?$/.test(value.trim()) && Number(value) >= min && Number(value) <= max ? Number(value) : Number.NaN);
  const body: VitalsBody = {
    complaint: form.complaint.trim() || null,
    bpSystolic: whole(form.bpSystolic, 30, 300),
    bpDiastolic: whole(form.bpDiastolic, 10, 200),
    pulse: whole(form.pulse, 10, 300),
    temperatureC: decimal(form.temperatureC, 25, 45),
    weightKg: decimal(form.weightKg, 0.2, 500),
  };
  for (const field of ["bpSystolic", "bpDiastolic", "pulse", "temperatureC", "weightKg"] as const) if (Number.isNaN(body[field])) return { field };
  if ((body.bpSystolic === null) !== (body.bpDiastolic === null)) return { field: "bpDiastolic" };
  if (typeof body.bpSystolic === "number" && typeof body.bpDiastolic === "number" && body.bpDiastolic >= body.bpSystolic) return { field: "bpDiastolic" };
  return { body };
}
