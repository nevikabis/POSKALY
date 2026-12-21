import { apiFetch } from "@/lib/api/fetch";
import { refusalOfBody } from "@/lib/api/refusal";
import type { DigitalRegion } from "@/lib/digital/region-words";

/**
 * CG3 W3-T7 (G9.1 to G9.3): the browser's calls to the digital-goods routes (packages/contracts/src/routes/digital.ts). Written
 * against the contract by hand (decimals arrive as strings) because the generated client's types exist only once `openapi:build`
 * has run with the join's barrel line. Every call answers the envelope's `data` or throws the refusal as `ApiClientError`
 * (`describeApiError`; 412 for a setup that changed since it was read, 409 with `details.digitalRefusal`).
 */

export type DeliveryKind = "code" | "file" | "provider" | "credit";
export type CodeState = "available" | "held" | "sold" | "revoked" | "void" | "defective";
export type AttemptState = "delivered" | "failed" | "retrying" | "pending" | "stopped" | "skipped";

export interface DigitalItem {
  productId: string;
  name: string;
  sku: string | null;
  price: string;
  imageUrl: string | null;
  isDigitalKind: boolean;
  delivery: DeliveryKind | null;
  ready: boolean;
  poolId: string | null;
  poolName: string | null;
  poolAvailable: number | null;
  lowAlertAt: number | null;
  printOnReceipt: boolean;
  instructions: string | null;
  file: { name: string; size: number; contentType: string | null } | null;
  linkHours: number;
  maxDownloads: number;
  provider: { url: string; undoOnRefund: boolean; hasSecret: boolean; lastTestAt: string | null; lastTestOk: boolean | null; lastTestResponse: string | null } | null;
  credit: { amount: string; unit: "minutes" | "sessions" | "birr"; expiresDays: number | null } | null;
  channels: { receipt: boolean; sms: boolean; email: boolean; portal: boolean };
  /** BT T3 (D-773): a digital goods shop's daily limit per customer and where the item works. */
  dailyLimit: number | null;
  region: DigitalRegion | null;
  regionNote: string | null;
  sent30: number;
  failed30: number;
  revoked30: number;
  version: number | null;
}

export interface CodePool {
  id: string;
  name: string;
  lowAlertAt: number;
  available: number;
  held: number;
  sold: number;
  revoked: number;
  voided: number;
  soldThirtyDays: number;
  expiringThirtyDays: number;
  lastImportAt: string | null;
  isLow: boolean;
  usedBy: Array<{ productId: string; name: string }>;
}

export interface CodeRow {
  id: string;
  mask: string;
  status: CodeState;
  expiresOn: string | null;
  saleId: string | null;
  saleNumber: string | null;
  customerId: string | null;
  customerName: string | null;
  importId: string | null;
  batchRef: string | null;
  /** BT T4 (D-762): the code's cost (business currency); null: unknown. */
  unitCost: string | null;
  defectReason: string | null;
}

export interface ImportResult {
  importId: string | null;
  added: number;
  found: number;
  duplicatesInFile: number;
  alreadyInPool: number;
  toAdd: number;
  sample: string[];
  errors: Array<{ line: number; message: string }>;
}

export interface LogRow {
  id: string;
  fulfilmentId: string;
  at: string;
  state: AttemptState;
  event: string;
  destination: string;
  response: string | null;
  durationMs: number | null;
  tries: number;
  maxTries: number;
  productName: string;
  saleId: string;
  saleNumber: string;
  customerId: string | null;
  resendable: boolean;
}

export interface LogDetail extends LogRow {
  customerName: string | null;
  request: string;
  responseBody: string;
  signatureHeader: string | null;
  nextTryAt: string | null;
  attempts: Array<{ id: string; at: string; state: string; event: string; destination: string; response: string | null }>;
}

export interface ItemBody {
  delivery: DeliveryKind;
  poolId?: string | null;
  printOnReceipt?: boolean;
  instructions?: string | null;
  linkHours?: 24 | 72 | 168 | 720;
  maxDownloads?: number;
  provider?: { url: string; undoOnRefund?: boolean } | null;
  credit?: { amount: number; unit: "minutes" | "sessions" | "birr"; expiresDays?: number | null } | null;
  channels?: Partial<DigitalItem["channels"]>;
  file?: { key: string; name: string; size: number; contentType: string | null } | null;
  /** BT T3 (D-773): sent only by a digital goods shop's screen (another type's save is refused when it sends them). */
  dailyLimit?: number | null;
  region?: DigitalRegion | null;
  regionNote?: string | null;
  version?: number | null;
}

export interface Page<T> {
  items: T[];
  nextCursor: string | null;
}

function key(): string {
  return typeof crypto !== "undefined" && "randomUUID" in crypto ? crypto.randomUUID().replace(/-/g, "") : `k${Date.now().toString(36)}${Math.random().toString(36).slice(2, 12)}`;
}

async function call<T>(method: "GET" | "POST" | "PUT", path: string, body?: unknown): Promise<T> {
  const response = await fetch(path, {
    method,
    headers: { ...(body === undefined ? {} : { "content-type": "application/json" }), ...(method === "GET" ? {} : { "idempotency-key": key() }) },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
  const payload = (await response.json().catch(() => null)) as { data?: unknown } | null;
  if (!response.ok) throw refusalOfBody(payload, response);
  return (payload && typeof payload === "object" && "data" in payload ? payload.data : payload) as T;
}

const query = (values: Record<string, string | number | boolean | undefined | null>) => {
  const search = new URLSearchParams();
  for (const [name, value] of Object.entries(values)) if (value !== undefined && value !== null && value !== "") search.set(name, String(value));
  const text = search.toString();
  return text ? `?${text}` : "";
};

export const listDigitalProducts = (filters: { search?: string; readiness?: "ready" | "not_set_up" }) => call<Page<DigitalItem> & { lowPools: number }>("GET", `/api/v1/digital/products${query({ ...filters, limit: 200 })}`);
export const getDigitalProduct = (productId: string) => call<DigitalItem>("GET", `/api/v1/digital/products/${productId}`);
export const saveDigitalProduct = (productId: string, body: ItemBody) => call<{ item: DigitalItem; secret: string | null }>("PUT", `/api/v1/digital/products/${productId}`, body);
export const rollSecret = (productId: string) => call<{ secret: string }>("POST", `/api/v1/digital/products/${productId}/roll-secret`, {});
export const testProvider = (productId: string) => call<{ ok: boolean; response: string; durationMs: number }>("POST", `/api/v1/digital/products/${productId}/test`, {});

/** The product's private file: a raw body, answered with what `saveDigitalProduct` takes as `file`. */
export async function uploadDigitalFile(productId: string, file: File): Promise<NonNullable<ItemBody["file"]>> {
  const response = await apiFetch(`/api/v1/digital/products/${productId}/file${query({ name: file.name, type: file.type || "application/octet-stream" })}`, {
    method: "PUT",
    headers: { "content-type": "application/octet-stream" },
    body: file,
  });
  const payload = (await response.json().catch(() => null)) as { data?: NonNullable<ItemBody["file"]> } | null;
  if (!response.ok || !payload?.data) throw refusalOfBody(payload, response);
  return payload.data;
}

export const listPools = () => call<{ items: CodePool[] }>("GET", "/api/v1/digital/pools");
export const getPool = (id: string) => call<CodePool>("GET", `/api/v1/digital/pools/${id}`);
export const createPool = (body: { name: string; lowAlertAt?: number }) => call<CodePool>("POST", "/api/v1/digital/pools", body);
export const updatePool = (id: string, body: { name?: string; lowAlertAt?: number }) => call<CodePool>("PUT", `/api/v1/digital/pools/${id}`, body);
export const listCodes = (id: string, filters: { status?: CodeState }) => call<Page<CodeRow> & { statusCounts: Record<string, number> }>("GET", `/api/v1/digital/pools/${id}/codes${query({ ...filters, limit: 100 })}`);
export interface PoolImport {
  id: string;
  at: string;
  fileName: string | null;
  batchRef: string | null;
  added: number;
  skipped: number;
  byName: string | null;
  supplierId: string | null;
  supplierName: string | null;
  currency: string | null;
  unitCost: string | null;
  exchangeRate: string | null;
  claimId: string | null;
}

export const listImports = (id: string) => call<{ items: PoolImport[] }>("GET", `/api/v1/digital/pools/${id}/imports`);
export const importCodes = (id: string, body: { text: string; fileName?: string | null; batchRef?: string | null; dryRun?: boolean } & BatchCostBody) => call<ImportResult>("POST", `/api/v1/digital/pools/${id}/import`, body);
export const voidCodes = (id: string, ids: string[]) => call<{ voided: number }>("POST", `/api/v1/digital/pools/${id}/void`, { ids });

export const listFulfilments = (filters: { search?: string; status?: string; range?: string; productId?: string }) =>
  call<Page<LogRow> & { counts: Record<string, number>; chart: { buckets: Array<{ label: string; ok: number; failed: number }>; delivered: number; failed: number } }>("GET", `/api/v1/digital/fulfilments${query({ ...filters, limit: 200 })}`);
export const getFulfilment = (attemptId: string) => call<LogDetail>("GET", `/api/v1/digital/fulfilments/${attemptId}`);
export const resendFulfilment = (fulfilmentId: string) => call<{ ok: true }>("POST", `/api/v1/digital/fulfilments/${fulfilmentId}/resend`, {});

export interface PublicDownload {
  /** BT T2 (D-772): `held` waits for the shop's review, `declined` was rejected in it. */
  state: "ok" | "expired" | "used_up" | "refunded" | "not_found" | "held" | "declined";
  shop: { name: string; phone: string | null; email: string | null };
  kind: DeliveryKind | null;
  product: string | null;
  saleNumber: string | null;
  boughtAt: string | null;
  file: { name: string; size: number; contentType: string | null } | null;
  downloadsLeft: number | null;
  maxDownloads: number | null;
  expiresOn: string | null;
  code: string | null;
  instructions: string | null;
  credit: { amount: string; unit: string; expiresOn: string | null } | null;
  /** BT T3 (D-773): "Works only in USA"; null: everywhere. */
  region?: string | null;
}

// ── BT T2 Digital Goods (D-772): hold for review ─────────────────────────────────────────────────────────────────

export type HoldReason = "amount" | "first_order" | "daily_limit" | "blocked";

export interface ReviewRules {
  holdOver: string | null;
  holdFirstOrder: boolean;
  updatedAt: string | null;
}

export interface HeldOrder {
  saleId: string;
  saleNumber: string;
  soldAt: string;
  saleTotal: string;
  customerId: string | null;
  customerName: string | null;
  reasons: HoldReason[];
  items: Array<{ fulfilmentId: string; productName: string; delivery: DeliveryKind; unitNo: number }>;
}

export interface DecidedOrder {
  saleId: string;
  saleNumber: string;
  decision: "approved" | "rejected";
  reviewedAt: string;
  reviewedBy: string | null;
  note: string | null;
  units: number;
}

export const getReviewRules = () => call<ReviewRules>("GET", "/api/v1/digital/review/rules");
export const saveReviewRules = (body: { holdOver: number | null; holdFirstOrder: boolean }) => call<ReviewRules>("PUT", "/api/v1/digital/review/rules", body);
export const listReviewQueue = () => call<{ held: HeldOrder[]; decided: DecidedOrder[] }>("GET", "/api/v1/digital/review");
export const approveHeldOrder = (saleId: string, note: string | null) => call<{ approved: number }>("POST", `/api/v1/digital/review/${saleId}/approve`, { note });
export const rejectHeldOrder = (saleId: string, note: string) => call<{ rejected: number }>("POST", `/api/v1/digital/review/${saleId}/reject`, { note });

// ── BT T3 Digital Goods (D-773): customers blocked from digital items ───────────────────────────────────────────

export interface CustomerBlock {
  id: string;
  customerId: string;
  customerName: string | null;
  customerPhone: string | null;
  reason: string;
  blockedAt: string;
  blockedBy: string | null;
  blockedByName: string | null;
  liftedAt: string | null;
  liftedBy: string | null;
  liftedByName: string | null;
  liftNote: string | null;
}

export const listCustomerBlocks = () => call<{ live: CustomerBlock[]; lifted: CustomerBlock[] }>("GET", "/api/v1/digital/review/blocks");
export const blockCustomer = (body: { customerId: string; reason: string }) => call<CustomerBlock>("POST", "/api/v1/digital/review/blocks", body);
export const liftCustomerBlock = (id: string, note: string | null) => call<CustomerBlock>("POST", `/api/v1/digital/review/blocks/${id}/lift`, { note });

// ── BT T4 Digital Goods (D-762): a batch's supplier and cost, and the margin ──────────────────────────────────────

export interface BatchCostBody {
  supplierId?: string | null;
  currency?: string | null;
  unitCost?: string | null;
  exchangeRate?: string | null;
}

export interface SupplierChoice {
  id: string;
  name: string;
}

export const listSupplierChoices = (search = "") => call<{ items: SupplierChoice[] }>("GET", `/api/suppliers${query({ search, page: 1, limit: 100 })}`);

export type MarginGroup = "product" | "batch" | "supplier";

export interface MarginRow {
  key: string;
  label: string;
  productId: string | null;
  importId: string | null;
  supplierId: string | null;
  units: number;
  replacements: number;
  revenue: string;
  costedRevenue: string;
  knownCost: string;
  margin: string;
  marginPercent: string | null;
  unknownCostUnits: number;
}

export interface MarginReport {
  fromDay: string;
  toDay: string;
  by: MarginGroup;
  currency: string;
  rows: MarginRow[];
  totals: MarginRow;
  truncated: boolean;
}

export const getMarginReport = (filters: { fromDay: string; toDay: string; by: MarginGroup }) => call<MarginReport>("GET", `/api/v1/digital/margin${query(filters)}`);

// ── BT T5 Digital Goods (D-762): replacement and supplier claims ─────────────────────────────────────────────────

export interface Replacement {
  id: string;
  fulfilmentId: string;
  saleId: string;
  oldCode: { id: string; mask: string };
  newCode: { id: string; mask: string };
  reason: string;
  unitCost: string | null;
  createdAt: string;
  replayed: boolean;
}

export type ClaimStatus = "open" | "partly_settled" | "settled" | "rejected";

export interface SupplierClaim {
  id: string;
  supplierId: string;
  supplierName: string | null;
  importId: string;
  batchRef: string | null;
  status: ClaimStatus;
  codesClaimed: number;
  codesRecovered: number;
  amount: string;
  recoveredAmount: string;
  outstanding: string;
  valuePerCode: string;
  currency: string;
  note: string | null;
  rejectReason: string | null;
  createdAt: string;
  closedAt: string | null;
  version: number;
  codes: Array<{ id: string; mask: string; unitCost: string | null; defectReason: string | null }>;
  recoveries: Array<{ id: string; kind: "codes" | "money"; amount: string; codes: number; importId: string | null; accountId: string | null; method: string | null; reference: string | null; note: string | null; receivedAt: string; posted: boolean }>;
}

export interface ClaimTotals {
  claims: number;
  claimed: string;
  recoveredCodes: string;
  recoveredMoney: string;
  recovered: string;
  outstanding: string;
  writtenOff: string;
}

export interface ClaimReconciliation {
  currency: string;
  totals: ClaimTotals;
  suppliers: Array<ClaimTotals & { supplierId: string; supplierName: string | null; payable: string }>;
}

/** A fresh idempotency key for one replacement, claim or recovery (a retry of the same click sends the same one). */
export const newRequestKey = (prefix: string) => `${prefix}-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;

export const replaceCode = (fulfilmentId: string, body: { reason: string; idempotencyKey: string }) => call<Replacement>("POST", `/api/v1/digital/fulfilments/${fulfilmentId}/replace`, body);
export const listReplacements = (filters: { saleId?: string; fulfilmentId?: string }) => call<{ replacements: Replacement[] }>("GET", `/api/v1/digital/replacements${query(filters)}`);
export const listClaims = (filters: { status?: ClaimStatus; supplierId?: string } = {}) => call<{ claims: SupplierClaim[] }>("GET", `/api/v1/digital/claims${query(filters)}`);
export const getClaimReconciliation = () => call<ClaimReconciliation>("GET", "/api/v1/digital/claims/reconciliation");
export const openClaim = (body: { importId: string; codeIds: string[]; amount?: string | null; note?: string | null; idempotencyKey?: string }) => call<SupplierClaim>("POST", "/api/v1/digital/claims", body);
export const recoverClaim = (
  id: string,
  body:
    | { kind: "codes"; text: string; fileName?: string | null; idempotencyKey: string }
    | { kind: "money"; amount: string; locationId: string; accountId?: string | null; method?: string | null; reference?: string | null; note?: string | null; receivedOn?: string | null; idempotencyKey: string },
) => call<SupplierClaim>("POST", `/api/v1/digital/claims/${id}/recoveries`, body);
export const rejectClaim = (id: string, reason: string) => call<SupplierClaim>("POST", `/api/v1/digital/claims/${id}/reject`, { reason });

export const listBranchChoices = async () => (await call<{ locations: Array<{ id: string; name: string }> }>("GET", "/api/locations")).locations.map((row) => ({ id: row.id, name: row.name }));
