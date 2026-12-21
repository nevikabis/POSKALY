import { refusalOfBody } from "@/lib/api/refusal";
import type { JobQuoteStateKey, JobStageKey, JobVisitStateKey } from "./states";

/**
 * CG3 W3-T5: the browser's calls to the job card routes (`jobCards.*`, packages/contracts/src/routes/jobs.ts). Written against
 * the contract by hand (money and quantities arrive as decimal strings) because the generated client's types exist only once
 * `openapi:build` has run. Every call answers the envelope's `data` or throws the refusal as `ApiClientError`
 * (`describeApiError`); writes carry a fresh Idempotency-Key.
 */

export type Priority = "normal" | "high" | "urgent";
export type SlaChip = { kind: "none" | "left" | "warning" | "breached"; hours?: number };

export interface JobListItem {
  id: string;
  number: string;
  title: string;
  stage: JobStageKey;
  priority: Priority;
  customer: { id: string; name: string; phone: string | null };
  technician: { id: string; name: string } | null;
  dueAt: string | null;
  sla: SlaChip;
  overdue: boolean;
  quoteTotal: string;
  paid: string;
  balance: string;
  isField: boolean;
  partsReady: number;
  partsTotal: number;
  outcome: "repaired" | "not_repaired" | null;
  quoteStatus: JobQuoteStateKey | null;
  locationId: string;
  updatedAt: string;
}

export interface JobLine {
  id: string;
  kind: "part" | "labour";
  productId: string | null;
  variantId: string | null;
  label: string;
  qty: string;
  unitPrice: string;
  total: string;
  afterApproval: boolean;
  stock: "reserved" | "short" | "none";
  short: string;
}

export interface JobTimer {
  id: string;
  staffId: string;
  staffName: string;
  startedAt: string;
  endedAt: string | null;
  minutes: number | null;
  note: string | null;
  billed: boolean;
}

export interface JobAttachment {
  id: string;
  visitId: string | null;
  tag: "before" | "fault" | "after" | "proof";
  kind: "image" | "file";
  storageKey: string;
  name: string;
  size: number;
  contentType: string | null;
  addedAt: string;
}

export interface JobVisit {
  id: string;
  startsAt: string;
  endsAt: string;
  technician: { id: string; name: string } | null;
  address: string | null;
  note: string | null;
  status: JobVisitStateKey;
  checkedInAt: string | null;
  checkedOutAt: string | null;
  hasSignature: boolean;
  notifiedAt: string | null;
}

export interface JobQuote {
  id: string;
  version: number;
  status: JobQuoteStateKey;
  token: string;
  lines: Array<{ kind: "part" | "labour"; label: string; qty: string; unitPrice: string; total: string }>;
  total: string;
  validUntil: string | null;
  depositRequired: string;
  note: string | null;
  sentVia: string[];
  sentAt: string | null;
  viewedAt: string | null;
  answeredAt: string | null;
  answeredVia: string | null;
  declineReason: string | null;
  answerNote: string | null;
  signerName: string | null;
  hasSignature: boolean;
}

export interface JobCard extends JobListItem {
  item: { name: string | null; serial: string | null; accessories: string[]; condition: string | null; productId: string | null; originSaleId: string | null };
  complaint: string | null;
  fault: string | null;
  diagnosis: string | null;
  notes: string | null;
  address: string | null;
  warrantyClaimId: string | null;
  warrantyCovered?: boolean;
  handoverTenders?: Array<"cash" | "card" | "bkash" | "nagad">;
  lines: JobLine[];
  totals: { parts: string; labour: string; total: string };
  deposit: { amount: string; receiptId: string | null };
  approvedTotal: string | null;
  needsRevisedQuote: boolean;
  timers: JobTimer[];
  runningTimer: JobTimer | null;
  minutesLogged: number;
  visits: JobVisit[];
  attachments: JobAttachment[];
  quotes: JobQuote[];
  history: Array<{ id: string; kind: string; stage: JobStageKey | null; text: string; actorName: string | null; channel: string | null; at: string }>;
  trackToken: string | null;
  takenInAt: string;
  takenInBy: { id: string; name: string };
  handedOverAt: string | null;
  handoverSale: { id: string; number: string; total: string; due: string } | null;
  cancelReason: string | null;
  cancelledAt: string | null;
  version: number;
}

export interface JobCounts {
  all: number;
  open: number;
  overdue: number;
  ready: number;
  field: number;
  closed: number;
}

export interface JobSettings {
  normalHours: number;
  highHours: number;
  urgentHours: number;
  quoteValidDays: number;
  checkFee: string;
  onlineApproval: boolean;
  askSignature: boolean;
  defaultWarrantyDays: number;
  terms: string | null;
  printQr: boolean;
}

export interface SoldItem {
  saleId: string;
  saleNumber: string;
  saleLineId: string;
  soldAt: string;
  customer: { id: string | null; name: string | null };
  productId: string;
  variantId: string | null;
  name: string;
  serial: string | null;
  warrantyUntil: string | null;
  inWarranty: boolean;
  daysLeft: number | null;
  openClaim: { id: string; number: string } | null;
}

export interface JobsReport {
  closed: number;
  onTime: number;
  onTimePercent: number | null;
  breached: number;
  averageTurnaroundDays: number | null;
  serviceLevelDays: number;
  weeks: Array<{ weekStart: string; closed: number; averageDays: number }>;
  technicians: Array<{ technicianId: string | null; name: string; jobs: number; onTimePercent: number | null; averageTurnaroundDays: number | null; hoursLogged: number; labour: string; parts: string; commission: string | null }>;
}

function key(): string {
  return typeof crypto !== "undefined" && "randomUUID" in crypto ? crypto.randomUUID().replace(/-/g, "") : `k${Date.now().toString(36)}${Math.random().toString(36).slice(2, 12)}`;
}

async function call<T>(method: "GET" | "POST" | "PUT" | "PATCH" | "DELETE", path: string, body?: unknown, idempotencyKey?: string): Promise<T> {
  const response = await fetch(path, {
    method,
    headers: { ...(body === undefined ? {} : { "content-type": "application/json" }), ...(method === "GET" ? {} : { "idempotency-key": idempotencyKey ?? key() }) },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
  const payload = (await response.json().catch(() => null)) as { data?: unknown } | null;
  if (!response.ok) throw refusalOfBody(payload, response);
  return (payload && typeof payload === "object" && "data" in payload ? payload.data : payload) as T;
}

const base = "/api/v1/job-cards";
const q = (params: Record<string, string | number | undefined | null>) => {
  const search = new URLSearchParams();
  for (const [name, value] of Object.entries(params)) if (value !== undefined && value !== null && value !== "") search.set(name, String(value));
  const text = search.toString();
  return text ? `?${text}` : "";
};
const job = async (promise: Promise<{ job: JobCard }>) => (await promise).job;

export interface ListQuery {
  tab: "open" | "ready" | "field" | "closed";
  search?: string;
  technicianId?: string;
  priority?: Priority | "";
  due?: "overdue" | "today" | "week" | "";
  locationId?: string;
  mine?: boolean;
  cursor?: string;
  limit?: number;
}

export const listJobs = (query: ListQuery) =>
  call<{ items: JobListItem[]; nextCursor: string | null; total: number; counts: JobCounts }>("GET", `${base}${q({ ...query, mine: query.mine ? "1" : undefined, limit: query.limit ?? 100 })}`);
export const getJob = (id: string) => job(call("GET", `${base}/${id}`));
export interface CreateJobBody {
  locationId: string;
  customerId: string;
  itemName?: string | null;
  sold?: { saleId: string; saleLineId: string; productId: string; variantId?: string | null; serial?: string | null } | null;
  serial?: string | null;
  accessories?: string[];
  condition?: string | null;
  complaint: string;
  priority?: Priority;
  dueAt?: string | null;
  technicianId?: string | null;
  isField?: boolean;
  address?: string | null;
  notes?: string | null;
  openWarrantyClaim?: boolean;
}
export const createJob = (body: CreateJobBody, requestKey: string) => job(call("POST", base, body, requestKey));
export const editJob = (id: string, body: Record<string, unknown>) => job(call("PATCH", `${base}/${id}`, body));
export const assignJob = (id: string, technicianId: string | null) => job(call("POST", `${base}/${id}/assign`, { technicianId }));
export const moveJob = (id: string, body: { to: JobStageKey; skipQuote?: boolean; tellCustomer?: boolean }) => job(call("POST", `${base}/${id}/move`, body));
export const cancelJob = (id: string, reason: string) => job(call("POST", `${base}/${id}/cancel`, { reason }));
export const takeDeposit = (id: string, body: { amount: number; method: string; reference?: string }, requestKey: string) => job(call("POST", `${base}/${id}/deposit`, body, requestKey));
export const addLine = (id: string, body: { kind: "part" | "labour"; productId?: string | null; variantId?: string | null; label?: string | null; qty: number; unitPrice?: number | null }) => job(call("POST", `${base}/${id}/lines`, body));
export const updateLine = (id: string, lineId: string, body: { qty?: number; unitPrice?: number; label?: string }) => job(call("PATCH", `${base}/${id}/lines/${lineId}`, body));
export const removeLine = (id: string, lineId: string) => job(call("DELETE", `${base}/${id}/lines/${lineId}`));
export const startTimer = (id: string, note?: string) => job(call("POST", `${base}/${id}/timers`, { note: note ?? null }));
export const stopTimer = (id: string, timerId: string) => job(call("POST", `${base}/${id}/timers/${timerId}/stop`, {}));
export const billTime = (id: string, rate: number, label?: string) => job(call("POST", `${base}/${id}/timers/bill`, { rate, label: label ?? null }));
export const addAttachment = (id: string, body: { tag: JobAttachment["tag"]; storageKey: string; name: string; size: number; contentType?: string | null; visitId?: string | null }) => job(call("POST", `${base}/${id}/attachments`, body));
export const planVisit = (id: string, body: { startsAt: string; endsAt: string; technicianId?: string | null; address?: string | null; note?: string | null; tellCustomer?: boolean }) => call<{ job: JobCard; clash: boolean }>("POST", `${base}/${id}/visits`, body);
export const technicianBusy = (technicianId: string, from: string, to: string) => call<{ items: Array<{ startsAt: string; endsAt: string; jobId: string }> }>("GET", `${base}/technician-busy${q({ technicianId, from, to })}`);
export const cancelVisit = (id: string, visitId: string) => job(call("POST", `${base}/${id}/visits/${visitId}/cancel`, {}));
export const sendQuote = (id: string, body: { validUntil?: string | null; depositRequired?: number | null; note?: string | null; channels?: Array<"sms" | "email" | "whatsapp"> }) => call<{ job: JobCard; quoteId: string; token: string; link: string; delivered: string[] }>("POST", `${base}/${id}/quote`, body);
export const answerQuote = (id: string, body: { answer: "approved" | "declined"; via: "in_person" | "phone"; signaturePng?: string | null; signerName?: string | null; note?: string | null; reason?: "too_expensive" | "will_not_repair" | "other" | null; chargeCheckFee?: boolean }) => job(call("POST", `${base}/${id}/quote/answer`, body));
export const handOver = (id: string, body: { coveredByWarranty?: boolean; payment?: { kind: "cash" | "card" | "bkash" | "nagad"; amount: number; reference?: string }; warrantyDays?: number | null; signaturePng?: string | null; signerName?: string | null; note?: string | null }, requestKey: string) =>
  call<{ job: JobCard; sale: { id: string; number: string; total: string; due: string } | null; collected: boolean; replayed: boolean }>("POST", `${base}/${id}/handover`, body, requestKey);
export const settleJob = (id: string) => job(call("POST", `${base}/${id}/settle`, {}));
export const lookupItem = (query: string) => call<{ items: SoldItem[] }>("GET", `${base}/lookup-item${q({ q: query })}`);
export const getSettings = () => call<JobSettings>("GET", `${base}/settings`);
export const saveSettings = (body: Partial<Omit<JobSettings, "checkFee">> & { checkFee?: number }) => call<JobSettings>("PUT", `${base}/settings`, body);
export const getReport = (query: { from: string; to: string; locationId?: string; technicianId?: string; priority?: Priority | "" }) => call<JobsReport>("GET", `${base}/report${q(query)}`);
