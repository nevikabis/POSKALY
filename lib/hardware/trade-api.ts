import { apiFetch } from "@/lib/api/fetch";
import { refusalOfBody } from "@/lib/api/refusal";

/**
 * BT HP2 (D-750): the screens' calls to `/api/v1/trade-terms/*` (packages/contracts/src/routes/trade-terms.ts) through the
 * app's `apiFetch`, a refusal thrown as `ApiClientError` (`describeApiError` reads it). Money comes back as decimal strings.
 */

type Query = Record<string, string | number | boolean | null | undefined>;

async function call<T>(method: "GET" | "POST" | "PUT", path: string, options: { query?: Query; body?: unknown } = {}): Promise<T> {
  const params = new URLSearchParams();
  for (const [key, value] of Object.entries(options.query ?? {})) if (value !== undefined && value !== null && value !== "") params.set(key, String(value));
  const init: RequestInit = { method };
  if (options.body !== undefined) {
    init.headers = { "Content-Type": "application/json" };
    init.body = JSON.stringify(options.body);
  }
  const qs = params.toString();
  const response = await apiFetch(`/api/v1/trade-terms${path}${qs ? `?${qs}` : ""}`, init);
  const json = (await response.json().catch(() => null)) as unknown;
  if (!response.ok) throw refusalOfBody(json as never, response);
  const envelope = json as { data?: unknown } | null;
  return (envelope && typeof envelope === "object" && "data" in envelope ? envelope.data : json) as T;
}

export const tradeGet = <T>(path: string, query?: Query) => call<T>("GET", path, { query });
export const tradePost = <T>(path: string, body: unknown = {}) => call<T>("POST", path, { body });
export const tradePut = <T>(path: string, body: unknown) => call<T>("PUT", path, { body });

export type FloorPolicy = "ask" | "allow";

export interface TillTrade {
  customerId: string;
  tradeType: string | null;
  label: string | null;
  terms: { tradeType: string; label: string; priceListId: string | null; priceListName: string | null; creditLimit: string | null; paymentTermsDays: number | null } | null;
  floorPolicy: FloorPolicy;
  credit: { limit: string; due: string; available: string; paymentTermsDays: number };
  openProjects: number | null;
}

export interface TradePolicy {
  tradeType: string;
  label: string;
  policy: FloorPolicy;
  note: string | null;
  updatedAt: string | null;
}

export interface TradeSalesRow {
  tradeType: string;
  label: string;
  customers: number;
  sales: number;
  total: string;
  returned: string;
  net: string;
  due: string;
}

/** The trade keys a policy row is offered for: hardware's and auto parts' words, then any the shop's terms name. */
export const TRADE_WORDS: ReadonlyArray<{ key: string; label: string }> = [
  { key: "contractor", label: "Contractor" },
  { key: "builder", label: "Builder" },
  { key: "engineer", label: "Engineer" },
  { key: "garage", label: "Garage" },
  { key: "fleet", label: "Fleet" },
  { key: "taxi", label: "Taxi" },
  { key: "insurance", label: "Insurance" },
];

/** A decimal string (or number) as a number. */
export const dec = (value: string | number | null | undefined): number => (value === null || value === undefined || value === "" ? 0 : Number(value));
