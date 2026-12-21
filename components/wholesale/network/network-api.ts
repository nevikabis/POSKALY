import { apiFetch } from "@/lib/api/fetch";
import { refusalOfBody } from "@/lib/api/refusal";

/**
 * BT W1 Wholesale (D-763): the screens' calls to `/api/v1/wholesale-network/*` and `/api/v1/moq/*`
 * (packages/contracts/src/routes/wholesale-network.ts) through the app's `apiFetch`, a refusal thrown as `ApiClientError`
 * (`describeApiError` reads it). Money and quantities come back as decimal strings.
 */

type Query = Record<string, string | number | boolean | null | undefined>;

async function call<T>(method: "GET" | "POST" | "PUT" | "PATCH", url: string, options: { query?: Query; body?: unknown } = {}): Promise<T> {
  const params = new URLSearchParams();
  for (const [key, value] of Object.entries(options.query ?? {})) if (value !== undefined && value !== null && value !== "") params.set(key, String(value));
  const init: RequestInit = { method };
  if (options.body !== undefined) {
    init.headers = { "Content-Type": "application/json" };
    init.body = JSON.stringify(options.body);
  }
  const qs = params.toString();
  const response = await apiFetch(`${url}${qs ? `?${qs}` : ""}`, init);
  const json = (await response.json().catch(() => null)) as unknown;
  if (!response.ok) throw refusalOfBody(json as never, response);
  const envelope = json as { data?: unknown } | null;
  return (envelope && typeof envelope === "object" && "data" in envelope ? envelope.data : json) as T;
}

const NETWORK = "/api/v1/wholesale-network";
const MOQ = "/api/v1/moq";

export const networkGet = <T>(path: string, query?: Query) => call<T>("GET", `${NETWORK}${path}`, { query });
export const networkPost = <T>(path: string, body: unknown = {}) => call<T>("POST", `${NETWORK}${path}`, { body });
export const networkPut = <T>(path: string, body: unknown) => call<T>("PUT", `${NETWORK}${path}`, { body });
export const networkPatch = <T>(path: string, body: unknown) => call<T>("PATCH", `${NETWORK}${path}`, { body });
export const moqGet = <T>(path: string, query?: Query) => call<T>("GET", `${MOQ}${path}`, { query });
export const moqPost = <T>(path: string, body: unknown = {}) => call<T>("POST", `${MOQ}${path}`, { body });

/** A decimal string (or number) as a number for display. */
export const dec = (value: string | number | null | undefined): number => (value === null || value === undefined || value === "" ? 0 : Number(value));
export const money = (value: string | number | null | undefined) => dec(value).toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 });

/** The wholesale trade words (core's TRADE_TYPE_VOCABULARY.wholesale). */
export const WHOLESALE_TRADES = [
  { key: "distributor", label: "Distributor" },
  { key: "dealer", label: "Dealer" },
  { key: "sub_dealer", label: "Sub-dealer" },
  { key: "retailer", label: "Retailer" },
] as const;

export interface Area {
  id: string;
  territoryId: string;
  name: string;
  repId: string | null;
  repName: string | null;
  status: "active" | "closed";
  customers: number;
}

export interface Territory {
  id: string;
  name: string;
  code: string | null;
  repId: string | null;
  repName: string | null;
  status: "active" | "closed";
  areas: Area[];
}

export interface CustomerPlace {
  customerId: string;
  name: string;
  tradeType: string | null;
  tradeLabel: string | null;
  parentId: string | null;
  parentName: string | null;
  areaId: string | null;
  areaName: string | null;
  territoryId: string | null;
  territoryName: string | null;
  repId: string | null;
  repName: string | null;
  ownRepId: string | null;
  children: number;
}

export interface Pickers {
  reps: Array<{ id: string; name: string }>;
  parents: Array<{ id: string; name: string; tradeType: string }>;
}

export interface NetworkOrder {
  id: string;
  number: string;
  status: string;
  customerId: string;
  customerName: string;
  total: string;
  createdAt: string;
}

export interface OfferTerms {
  promotionId: string;
  promotionName: string;
  tradeTypes: Array<{ key: string; label: string }>;
  territories: Array<{ id: string; name: string }>;
}

export type ReportGroup = "dealer" | "distributor" | "territory" | "area" | "rep";

export interface ReportRow {
  key: string;
  label: string;
  customers: number;
  sales: number;
  total: string;
  returned: string;
  net: string;
  cost: string;
  grossProfit: string;
  margin: number | null;
  costCoverage: number | null;
}

export interface MoqRule {
  id: string;
  productId: string;
  productName: string;
  tradeType: string | null;
  tradeLabel: string | null;
  customerId: string | null;
  customerName: string | null;
  minQty: string;
  packQty: string | null;
  note: string | null;
  updatedAt: string;
}

export interface MoqFlag {
  id: string;
  saleId: string;
  saleNumber: string;
  productId: string;
  productName: string;
  customerId: string | null;
  customerName: string | null;
  qty: string;
  minQty: string;
  packQty: string | null;
  status: "open" | "cleared";
  note: string | null;
  createdAt: string;
}
