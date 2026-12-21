import { refusalOfBody } from "@/lib/api/refusal";

/**
 * CG3 W3-T2: the browser's calls to the installment routes (`installments.*`, packages/contracts/src/routes/installments.ts).
 * Written against the contract by hand (money arrives as decimal strings; the generated client's types exist only once
 * `openapi:build` has run). Every call answers the envelope's `data` or throws the refusal as `ApiClientError`
 * (`describeApiError` words it); a write carries an Idempotency-Key. A figure on screen is never added up here: the
 * previews (`plansPreview`, `allocate`, `payoffQuote`, `reschedulePreview`) bring every computed amount.
 */

export type Frequency = "daily" | "weekly" | "monthly";
export type ContractStatusKey = "awaiting_deposit" | "current" | "late" | "defaulted" | "paid" | "written_off" | "cancelled";
export type ApplicationStatusKey = "draft" | "submitted" | "approved" | "declined" | "withdrawn";
export type LineStateKey = "upcoming" | "due" | "part_paid" | "paid" | "late" | "waived" | "written_off" | "superseded";
export type MoneyMethod = "cash" | "card" | "bank" | "bkash" | "nagad" | "manual" | "paymate";

export interface DocumentSlot { tag: string; label: string; required: boolean }
export interface Plan {
  id: string; name: string; description: string | null; minTotal: string | null; maxTotal: string | null; productScope: "all" | "categories"; categoryIds: string[];
  downPercent: string; downMinimum: string; paymentCount: number; frequency: Frequency; graceDays: number; lastPayment: "same" | "balloon"; balloonPercent: string | null;
  rounding: "whole" | "minor"; feeKind: "none" | "fixed" | "percent"; feeAmount: string | null; feePercent: string | null; feeWhen: "with_down" | "spread";
  lateFeeAmount: string; lateFeeCap: string | null; refundUnearnedFee: boolean; securityDeposit: string; checkCreditLimit: boolean; maxOpenContracts: number | null; maxDaysLate: number | null;
  documents: DocumentSlot[]; guarantor: "not_asked" | "optional" | "required"; autoApprove: boolean; autoApproveUnder: string | null; release: "on_deposit" | "on_payoff";
  status: "active" | "archived"; version: number; contracts: number; openContracts: number;
}
export type PlanBody = Partial<Omit<Plan, "id" | "status" | "contracts" | "openContracts" | "version">> & { name: string; paymentCount: number; frequency: Frequency; version?: number | null };

export interface PlannedLine { number: number; dueOn: string; principal: string; fee: string; lateFee: string }
export interface SchedulePlan { goodsTotal: string; downPayment: string; financed: string; feeTotal: string; feeWithDown: string; lines: PlannedLine[]; totalToPay: string; firstPayment: string; lastPayment: string }
export interface PlanPreview { planId: string | null; name: string; fit: { fits: boolean; reason: string | null; values: Record<string, number>; minimumDown: string }; downPayment: string; schedule: SchedulePlan | null }
export interface PlansPreviewAnswer { currency: string; previews: PlanPreview[] }

export interface Licence { outcome: "not_regulated" | "licensed" | "needs_licence"; on: boolean; country: string | null; licence: { number: string; issuer: string | null; status: string; expiresOn: string | null; revokedAt: string | null } | null; notice: "none" | "no_licence" | "expiring" | "lapsed"; daysLeft: number | null }
export interface InstallmentSettings {
  remindBefore: boolean; remindOnDay: boolean; remindLate3: boolean; remindLate7: boolean; channels: Array<"sms" | "email" | "push">; defaultAfterDays: number; lateFeeHour: number;
  signOnReschedule: boolean; contractTerms: string | null; tillPlanId: string | null; offerAtTill: boolean; contractPrefix: string; applicationPrefix: string; version: number;
}
export interface SettingsAnswer { settings: InstallmentSettings; licence: Licence }

export interface GoodsLine { productId: string; variantId: string | null; name: string; qty: number; unitPrice: string; lineDiscount: { type: "percent" | "amount"; value: number } | null; lineTotal: string; serial: string | null }
export interface Check { key: "credit_limit" | "open_contracts" | "late_history" | "details"; passed: boolean; values: Record<string, unknown> }
export interface Guarantor { fullName: string; phone: string | null; relation: "family" | "employer" | "friend" | "other"; idNumber: string | null; address: string | null; idFileId: string | null; signatureFileId: string | null }
export interface DocumentRow { id: string; slot: string; label: string; fileId: string; addedAt: string }
export interface HistoryRow { id: string; kind: string; at: string; amount?: string | null; note: string | null; data: Record<string, unknown>; byName: string | null; lineId?: string | null }

export interface Application {
  id: string; number: string; status: ApplicationStatusKey; step: number;
  customer: { id: string; name: string; phone: string | null; since: string; creditLimit: string; owedOnAccount: string } | null;
  locationId: string | null; locationName: string | null; plan: Plan | null; goods: GoodsLine[]; goodsTotal: string; downPayment: string; financed: string; firstDueOn: string | null;
  idNumber: string | null; address: string | null; checks: Check[]; checksPassed: boolean; checkedAt: string | null; schedule: SchedulePlan | null; documents: DocumentRow[];
  documentSlots: Array<DocumentSlot & { given: boolean }>; guarantor: Guarantor | null; signatureFileId: string | null; signedOnPaper: boolean; signedAt: string | null;
  submittedAt: string | null; submittedBy: string | null; decidedAt: string | null; decidedBy: string | null; decisionReason: string | null; declineReasons: string[]; autoApproved: boolean;
  contractId: string | null; note: string | null; createdBy: string | null; history: HistoryRow[]; version: number; createdAt: string; updatedAt: string; currency: string;
}
export interface ApplicationRow {
  id: string; number: string; status: ApplicationStatusKey; step: number; createdAt: string; customerId: string | null; customerName: string | null; customerPhone: string | null;
  goodsLabel: string | null; goodsCount: number; goodsTotal: string; plan: { name: string; count: number; frequency: Frequency } | null; checksPassed: boolean; flagged: number;
  madeBy: string | null; contractId: string | null; contractNumber: string | null;
}
export interface ApplicationBody {
  customerId?: string | null; locationId?: string | null; planId?: string | null; lines?: Array<{ productId: string; variantId?: string | null; qty: number; serial?: string | null }>;
  downPayment?: string | null; firstDueOn?: string | null; idNumber?: string | null; address?: string | null; step?: number; signatureFileId?: string | null; signedOnPaper?: boolean; note?: string | null;
  guarantor?: { fullName: string; phone?: string | null; relation?: Guarantor["relation"]; idNumber?: string | null; address?: string | null; idFileId?: string | null; signatureFileId?: string | null } | null; version?: number | null;
}

export interface ContractRow {
  id: string; number: string; status: ContractStatusKey; customerId: string; customerName: string; customerPhone: string | null; goodsLabel: string; goodsCount: number; planId: string;
  planLabel: { count: number; frequency: string; name: string }; locationId: string; locationName: string; goodsTotal: string; balance: string; nextDueOn: string | null; nextDueAmount: string;
  daysLate: number; paidCount: number; paymentCount: number; lateAmount: string; createdAt: string;
}
export interface ScheduleLineRow {
  id: string; number: number; scheduleVersion: number; dueOn: string; principal: string; fee: string; lateFee: string; amount: string; paid: string; waived: string; balance: string;
  state: LineStateKey; daysLate: number; paidAt: string | null; superseded: boolean; next: boolean;
}
export interface Allocation { lineId: string; number: number; lateFee: string; fee: string; principal: string; closes: boolean }
export interface PaymentRow {
  id: string; number: string; kind: "payment" | "down_payment" | "payoff" | "recovery" | "deposit" | "deposit_refund"; amount: string; method: string; reference: string | null; paidOn: string; paidAt: string;
  channel: "backoffice" | "till" | "portal" | "android" | "link"; allocation: Allocation[]; lateFeePart: string; feePart: string; principalPart: string; byName: string | null; saleId: string | null;
  /** P3A (D-669): reversed (kept, marked); `reversible`: it can be reversed now (the server's rule). */
  reversed: boolean; reversedAt: string | null; reversedByName: string | null; reversalReason: string | null; reversible: boolean;
}
export interface Contract {
  contract: {
    id: string; number: string; status: ContractStatusKey; channel: "backoffice" | "till"; customer: { id: string; name: string; phone: string | null; email: string | null; since: string } | null;
    locationId: string; locationName: string; planId: string; planName: string; applicationId: string | null; saleId: string | null; goods: GoodsLine[]; goodsTotal: string; downPayment: string;
    financed: string; feeTotal: string; securityDeposit: string; depositHeld: string; terms: Record<string, unknown>; firstDueOn: string; balance: string; paidTotal: string; lateAmount: string;
    daysLate: number; nextDueOn: string | null; nextDueAmount: string; paidCount: number; paymentCount: number; lateCount: number; goodsReleased: boolean; goodsReleasedAt: string | null;
    signatureFileId: string | null; signedOnPaper: boolean; approvedBy: string | null; approvedAt: string | null; activatedAt: string | null; paidAt: string | null; defaultedAt: string | null;
    writtenOffAt: string | null; cancelledAt: string | null; closeReason: string | null; version: number; createdAt: string;
  };
  lines: ScheduleLineRow[]; payments: PaymentRow[]; documents: DocumentRow[]; guarantor: Guarantor | null; history: HistoryRow[];
  planned: Array<{ kind: "reminder" | "payment"; on: string; number: number; amount: string }>;
  can: { collect: boolean; reschedule: boolean; writeOff: boolean; cancel: boolean; addDocument: boolean; reversePayment: boolean }; currency: string;
}
export interface PaymentResult { paymentId: string; number: string; amount: string; replayed: boolean; status: ContractStatusKey; balance: string; paidOff: boolean; allocation: Allocation[] }
export interface AllocateAnswer { allocation: Allocation[]; lateFee: string; fee: string; principal: string; balance: string; over: boolean; choices: { nextDue: string; allLate: string; payoff: string } }
export interface PayoffQuote { unpaid: string; lateFees: string; unearnedFee: string; total: string; rebates: Array<{ lineId: string; amount: string }>; currency: string }
export interface RescheduleBody {
  mode: "same" | "refinance"; paymentCount?: number; frequency?: Frequency; firstDueOn: string; planId?: string | null; waiveLateFees?: boolean; reason?: string; signatureFileId?: string | null; signedOnPaper?: boolean;
}
export interface ReschedulePreview {
  plan: { unpaidPrincipal: string; unpaidFee: string; lateFees: string; waived: string; refinanceFee: string; lines: PlannedLine[]; supersedes: string[]; newBalance: string };
  was: { count: number; amount: string; frequency: string }; now: { count: number; amount: string; frequency: string }; currency: string;
}
export interface CollectionItem {
  id: string; number: string; status: ContractStatusKey; lane: "due_this_week" | "late_1_7" | "late_8_30" | "late_31_90" | "defaulted"; customerId: string; customerName: string; customerPhone: string | null;
  daysLate: number; lateAmount: string; balance: string; nextDueOn: string | null; paidCount: number; paymentCount: number; lastContact: { outcome: string; at: string } | null;
  promise: { on: string; amount: string | null } | null; noAnswers: number;
}
export interface CollectionsAnswer { items: CollectionItem[]; lanes: Record<string, { count: number; lateTotal: string }>; currency: string }
export interface Page<T> { items: T[]; nextCursor: string | null; counts: Record<string, number> }

export interface PortalRow { id: string; number: string; status: ContractStatusKey; goodsName: string; productId: string | null; balance: string; nextDueOn: string | null; nextAmount: string; daysLate: number }
export type PortalList = { valid: false } | { valid: true; currency: string; open: PortalRow[]; closed: PortalRow[] };
export type PortalContract = { valid: false } | {
  valid: true; currency: string;
  contract: { id: string; number: string; status: ContractStatusKey; goodsName: string; since: string; balance: string; paidCount: number; paymentCount: number; next: { dueOn: string; amount: string } | null; payNow: string; lines: ScheduleLineRow[] };
  lastPayment: { id: string; state: "waiting" | "confirming" | "done" | "failed" } | null;
};
export type PortalPay = { valid: false } | { valid: true; payUrl: string; requestId: string; amount: string; currency: string; expiresAt: string };

export function newKey(): string {
  return typeof crypto !== "undefined" && "randomUUID" in crypto ? crypto.randomUUID().replace(/-/g, "") : `k${Date.now().toString(36)}${Math.random().toString(36).slice(2, 12)}`;
}
export const q = (params: Record<string, string | number | boolean | undefined | null>): string => {
  const search = new URLSearchParams();
  for (const [key, value] of Object.entries(params)) if (value !== undefined && value !== null && value !== "" && value !== false) search.set(key, String(value));
  const text = search.toString();
  return text ? `?${text}` : "";
};

async function call<T>(method: "GET" | "POST" | "PUT" | "PATCH", path: string, body?: unknown, idempotencyKey?: string): Promise<T> {
  const response = await fetch(path, {
    method,
    headers: { ...(body === undefined ? {} : { "content-type": "application/json" }), ...(method === "GET" ? {} : { "idempotency-key": idempotencyKey ?? newKey() }) },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
  const payload = (await response.json().catch(() => null)) as { data?: unknown } | null;
  if (!response.ok) throw refusalOfBody(payload, response);
  return (payload && typeof payload === "object" && "data" in payload ? payload.data : payload) as T;
}

const B = "/api/v1/installments";
// Plans and settings
export const listPlans = (params: { status?: "active" | "archived" | "all"; search?: string } = {}) => call<{ items: Plan[]; nextCursor: string | null }>("GET", `${B}/plans${q({ ...params, limit: 100 })}`);
export const getPlan = (id: string) => call<Plan>("GET", `${B}/plans/${id}`);
export const planRules = () => call<{ country: string | null; prohibited: string[]; maxFeePercent: string | null }>("GET", `${B}/plans/rules`);
export const plansPreview = (body: { goodsTotal: string; downPayment?: string | null; firstDueOn?: string | null; categoryIds?: Array<string | null>; channel?: "backoffice" | "till"; planIds?: string[]; draft?: Omit<PlanBody, "version"> | null }) => call<PlansPreviewAnswer>("POST", `${B}/plans/preview`, body);
export const createPlan = (body: PlanBody) => call<Plan>("POST", `${B}/plans`, body);
export const updatePlan = (id: string, body: PlanBody) => call<Plan>("PUT", `${B}/plans/${id}`, body);
export const setPlanStatus = (id: string, status: "active" | "archived") => call<Plan>("POST", `${B}/plans/${id}/status`, { status });
export const duplicatePlan = (id: string) => call<Plan>("POST", `${B}/plans/${id}/duplicate`, {});
export const getSettings = () => call<SettingsAnswer>("GET", `${B}/settings`);
export const saveSettings = (body: Partial<InstallmentSettings>) => call<SettingsAnswer>("PUT", `${B}/settings`, body);
export const getBadges = () => call<{ applicationsWaiting: number; lateContracts: number }>("GET", `${B}/badges`);
// Applications
export const listApplications = (params: { tab?: string; search?: string; cursor?: string | null }) => call<Page<ApplicationRow>>("GET", `${B}/applications${q({ ...params, limit: 25 })}`);
export const getApplication = (id: string) => call<Application>("GET", `${B}/applications/${id}`);
export const createApplication = (body: ApplicationBody) => call<Application>("POST", `${B}/applications`, body);
export const updateApplication = (id: string, body: ApplicationBody) => call<Application>("PATCH", `${B}/applications/${id}`, body);
export const checkApplication = (id: string) => call<Application>("POST", `${B}/applications/${id}/check`, {});
export const addApplicationDocument = (id: string, body: { slot: string; label: string; fileId: string }) => call<Application>("POST", `${B}/applications/${id}/documents`, body);
export const removeApplicationDocument = (id: string, documentId: string) => call<Application>("POST", `${B}/applications/${id}/documents/${documentId}/remove`, {});
export const submitApplication = (id: string, body: { approveNow?: boolean; version?: number | null }) => call<Application>("POST", `${B}/applications/${id}/submit`, body);
export const approveApplication = (id: string, body: { reason?: string | null; version?: number | null }) => call<Application>("POST", `${B}/applications/${id}/approve`, body);
export const declineApplication = (id: string, body: { reasons: Array<"credit_limit" | "missing_documents" | "late_history" | "other">; note?: string | null; sendSms?: boolean }) => call<Application>("POST", `${B}/applications/${id}/decline`, body);
export const withdrawApplication = (id: string, reason?: string | null) => call<Application>("POST", `${B}/applications/${id}/withdraw`, { reason: reason ?? null });
export const sendBackApplication = (id: string, note: string) => call<Application>("POST", `${B}/applications/${id}/send-back`, { note });
// Contracts
export const listContracts = (params: { tab?: string; search?: string; planId?: string; locationId?: string; dueFrom?: string; dueTo?: string; cursor?: string | null }) => call<Page<ContractRow>>("GET", `${B}/contracts${q({ ...params, limit: 25 })}`);
export const getContract = (id: string) => call<Contract>("GET", `${B}/contracts/${id}`);
export const allocatePayment = (id: string, amount: string) => call<AllocateAnswer>("POST", `${B}/contracts/${id}/payments/allocate`, { amount });
export const recordPayment = (id: string, body: { amount: string; method: MoneyMethod; accountId?: string | null; reference?: string | null; paidOn?: string | null; idempotencyKey: string }) => call<PaymentResult>("POST", `${B}/contracts/${id}/payments`, body, body.idempotencyKey);
export const recordDownPayment = (id: string, body: { amount: string; method: MoneyMethod; accountId?: string | null; reference?: string | null; paidOn?: string | null; idempotencyKey: string }) => call<PaymentResult & { saleId: string; saleNumber: string }>("POST", `${B}/contracts/${id}/down-payment`, body, body.idempotencyKey);
export const payoffQuote = (id: string) => call<PayoffQuote>("GET", `${B}/contracts/${id}/payoff`);
export const recordPayoff = (id: string, body: { amount: string; method: MoneyMethod; accountId?: string | null; reference?: string | null; paidOn?: string | null; idempotencyKey: string }) => call<PaymentResult>("POST", `${B}/contracts/${id}/payoff`, body, body.idempotencyKey);
export const reschedulePreview = (id: string, body: RescheduleBody) => call<ReschedulePreview>("POST", `${B}/contracts/${id}/reschedule/preview`, body);
export const rescheduleCommit = (id: string, body: RescheduleBody & { reason: string }) => call<Contract>("POST", `${B}/contracts/${id}/reschedule`, body);
export const waiveLateFee = (id: string, lineId: string, reason?: string | null) => call<Contract>("POST", `${B}/contracts/${id}/lines/${lineId}/waive`, { reason: reason ?? null });
export const writeOffContract = (id: string, reason: string) => call<Contract>("POST", `${B}/contracts/${id}/write-off`, { reason });
export const reversePayment = (id: string, paymentId: string, reason: string) => call<Contract>("POST", `${B}/contracts/${id}/payments/${paymentId}/reverse`, { reason });
export const cancelContract = (id: string, reason: string) => call<Contract>("POST", `${B}/contracts/${id}/cancel`, { reason });
export const addContractDocument = (id: string, body: { slot: string; label: string; fileId: string }) => call<Contract>("POST", `${B}/contracts/${id}/documents`, body);
export const logCall = (id: string, body: { outcome: "reached" | "no_answer" | "wrong_number" | "promised" | "refused"; note?: string | null; promisedOn?: string | null; promisedAmount?: string | null }) => call<{ ok: true }>("POST", `${B}/contracts/${id}/calls`, body);
export const addNote = (id: string, note: string) => call<{ ok: true }>("POST", `${B}/contracts/${id}/notes`, { note });
export const getCollections = (params: { search?: string; planId?: string; hasPromise?: boolean }) => call<CollectionsAnswer>("GET", `${B}/collections${q({ search: params.search, planId: params.planId, hasPromise: params.hasPromise ? "true" : undefined })}`);
// Portal (the signed-in customer's own; the business by the page's handle, added by the fetch layer)
export const portalList = (token = "session") => call<PortalList>("GET", `/api/v1/public/customers/${token}/installments`);
export const portalGet = (id: string, token = "session") => call<PortalContract>("GET", `/api/v1/public/customers/${token}/installments/${id}`);
export const portalPay = (id: string, amount: string | null, token = "session") => call<PortalPay>("POST", `/api/v1/public/customers/${token}/installments/${id}/pay`, { amount });
