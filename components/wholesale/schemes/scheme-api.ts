import { apiFetch } from "@/lib/api/fetch";
import { refusalOfBody } from "@/lib/api/refusal";

/**
 * BT W3 Wholesale (D-765): the screens' calls to `/api/v1/wholesale-schemes/*` and `/api/v1/requisitions/*`
 * (packages/contracts/src/routes/wholesale-schemes.ts, requisitions.ts) through the app's `apiFetch`, a refusal thrown as
 * `ApiClientError` (`describeApiError` reads it). Money, quantities and rates come back as decimal strings.
 */

type Query = Record<string, string | number | boolean | null | undefined>;

async function call<T>(method: "GET" | "POST", path: string, options: { query?: Query; body?: unknown } = {}): Promise<T> {
  const params = new URLSearchParams();
  for (const [key, value] of Object.entries(options.query ?? {})) if (value !== undefined && value !== null && value !== "") params.set(key, String(value));
  const init: RequestInit = { method };
  if (options.body !== undefined) {
    init.headers = { "Content-Type": "application/json" };
    init.body = JSON.stringify(options.body);
  }
  const qs = params.toString();
  const response = await apiFetch(`/api/v1${path}${qs ? `?${qs}` : ""}`, init);
  const json = (await response.json().catch(() => null)) as unknown;
  if (!response.ok) throw refusalOfBody(json as never, response);
  const envelope = json as { data?: unknown } | null;
  return (envelope && typeof envelope === "object" && "data" in envelope ? envelope.data : json) as T;
}

export const wsGet = <T>(path: string, query?: Query) => call<T>("GET", path, { query });
export const wsPost = <T>(path: string, body: unknown = {}) => call<T>("POST", path, { body });

/** A decimal string (or a number) as a number; 0 for nothing. */
export const dec = (value: string | number | null | undefined) => (value === null || value === undefined || value === "" ? 0 : Number(value));
export const money = (value: string | number | null | undefined) => dec(value).toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 });
export const qty = (value: string | number | null | undefined) => dec(value).toLocaleString(undefined, { maximumFractionDigits: 3 });
export const newKey = () => `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 10)}`;

export interface Scheme {
  id: string;
  name: string;
  supplier: { id: string; name: string };
  kind: "free_goods" | "rate";
  buyQty: string | null;
  getQty: string | null;
  ratePercent: string | null;
  supplierSharePercent: string;
  shopSharePercent: string;
  startsOn: string;
  endsOn: string;
  status: "active" | "ended" | "cancelled";
  products: Array<{ id: string; name: string }>;
  note: string | null;
}

export interface ClaimHeader {
  id: string;
  number: string;
  supplier: { id: string; name: string };
  fromDay: string;
  toDay: string;
  amount: string;
  recoveredAmount: string;
  outstanding: string;
  status: "open" | "partly_settled" | "settled" | "cancelled";
}

export interface Claim extends ClaimHeader {
  entries: Array<{ id: string; schemeName: string; kind: "accrual" | "reversal"; saleNumber: string; day: string; freeQty: string; amount: string }>;
  settlements: Array<{ id: string; kind: "money" | "goods"; amount: string; at: string; qty: string | null; reference: string | null; by: string | null }>;
}

export interface ReportRow {
  schemeId: string;
  schemeName: string;
  supplierName: string;
  status: string;
  freeQty: string;
  givenValue: string;
  accrued: string;
  claimed: string;
  recovered: string;
  outstanding: string;
  unclaimed: string;
}

export interface Requisition {
  id: string;
  number: string;
  location: { id: string; name: string };
  status: "pending" | "approved" | "rejected" | "partly_ordered" | "ordered" | "cancelled";
  neededBy: string | null;
  reason: string | null;
  requestedBy: { id: string; name: string | null };
  decidedBy: { id: string; name: string | null } | null;
  lines: Array<{ id: string; productId: string; variantId: string | null; name: string; qty: string; orderedQty: string; remainingQty: string; note: string | null }>;
  orders: Array<{ purchaseOrderId: string; number: string; status: string; lines: Array<{ requisitionLineId: string; purchaseOrderLineId: string; qty: string }> }>;
  can: { approve: boolean; order: boolean; cancel: boolean };
}

export interface RequisitionRow {
  id: string;
  number: string;
  location: { id: string; name: string };
  status: Requisition["status"];
  neededBy: string | null;
  requestedBy: { id: string; name: string | null };
  lines: number;
  remainingQty: string;
  remainingLines: number;
}
