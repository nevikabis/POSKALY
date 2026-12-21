import { ApiClientError } from "@/lib/api/client";
import type { NativeData } from "./native-paths";

/**
 * BT port wave 8: posmic's typed client for its native routes (openapi-fetch over the OpenAPI document), as an
 * untyped stand-in over the browser's fetch. Posify has no OpenAPI document: the screens ported from posmic call
 * the same paths (`/api/v1/restaurant/…`, served by lib/restaurant/api/router.ts) and read the same envelope.
 *
 *   const tables = await native(api.GET("/api/v1/restaurant/tables", { params: { query: { floorId } } }));
 *
 * A write gets a fresh Idempotency-Key unless the caller passes its own in `params.header`, as posmic's did.
 */

type Query = Record<string, unknown>;
interface CallOptions {
  params?: { path?: Record<string, unknown>; query?: Query; header?: Record<string, string | undefined> };
  body?: unknown;
  signal?: AbortSignal;
  headers?: Record<string, string>;
}
export interface Answer<T = any> {
  data?: T;
  error?: unknown;
  response: Response;
}

/**
 * Wave 8's and wave 3's routes are served under `/api/v1` (restaurant, recipes, products; customer contracts, digital, B2B,
 * minimum orders, requisitions, wholesale credit, network and schemes: lib/restaurant/api/router.ts); the other
 * waves' ported routes under `/api`, as Posify's own (wave 1's client dropped the `/v1`).
 *
 * 2026-12-12: wave 2's routes are served under `/api/v1` too (app/api/v1: hardware, projects, delivery vehicles, invoice
 * charges, weigh slips, overstock, maximum stock, price lists and policy, sales orders and their deliveries, auto parts);
 * the hardware screens' reads went to `/api/…` and found nothing.
 */
const V1_MOUNTS =
  /^[/]api[/]v1[/](restaurant|recipes|products|customer-contracts|customers[/][^/]+[/]contracts|digital|b2b|moq|requisitions|wholesale-credit|wholesale-network|wholesale-schemes|public[/](b2b|downloads)|hardware|projects|delivery-vehicles|invoice-charges|weigh-slips|overstock|max-stock|price-lists|price-policy|trade-terms|stock-places|deliveries|sales-orders|sales-orders-form|sales-order-backorders|auto-parts|supplier-items|suppliers[/][^/]+[/]items)([/?]|$)/;

function urlOf(path: string, options: CallOptions | undefined): string {
  const mounted = V1_MOUNTS.test(path) ? path : path.replace(/^[/]api[/]v1[/]/, "/api/");
  const filled = mounted.replace(/\{([^}]+)\}/g, (_, key: string) => encodeURIComponent(String(options?.params?.path?.[key] ?? "")));
  const search = new URLSearchParams();
  for (const [key, value] of Object.entries(options?.params?.query ?? {})) {
    if (value === undefined || value === null || value === "") continue;
    if (Array.isArray(value)) for (const item of value) search.append(key, String(item));
    else search.set(key, String(value));
  }
  const query = search.toString();
  return query ? `${filled}?${query}` : filled;
}

function freshKey(): string {
  return typeof crypto !== "undefined" && "randomUUID" in crypto ? crypto.randomUUID() : `${Date.now()}-${Math.random().toString(36).slice(2)}`;
}

async function call(method: string, path: string, options?: CallOptions): Promise<Answer> {
  const headers: Record<string, string> = { ...(options?.headers ?? {}) };
  for (const [key, value] of Object.entries(options?.params?.header ?? {})) if (value !== undefined) headers[key] = value;
  if (method !== "GET" && !Object.keys(headers).some((key) => key.toLowerCase() === "idempotency-key")) headers["Idempotency-Key"] = freshKey();
  const init: RequestInit = { method, signal: options?.signal, headers };
  if (options?.body !== undefined) {
    headers["Content-Type"] = "application/json";
    init.body = JSON.stringify(options.body);
  }
  const response = await fetch(urlOf(path, options), init);
  if (response.status === 204) return { data: {}, response };
  const json = await response.json().catch(() => null);
  if (!response.ok || json?.success === false) return { error: json ?? { message: response.statusText }, response };
  return { data: json, response };
}

/** The envelope a path answers: its contract's wire shape as `data` (lib/api/native-paths.ts). */
type Envelope<M extends string, P extends string> = { success: true; data: NativeData<M, P> };

export interface PosifyClient {
  GET<P extends string>(path: P, options?: CallOptions): Promise<Answer<Envelope<"GET", P>>>;
  POST<P extends string>(path: P, options?: CallOptions): Promise<Answer<Envelope<"POST", P>>>;
  PUT<P extends string>(path: P, options?: CallOptions): Promise<Answer<Envelope<"PUT", P>>>;
  PATCH<P extends string>(path: P, options?: CallOptions): Promise<Answer<Envelope<"PATCH", P>>>;
  DELETE<P extends string>(path: P, options?: CallOptions): Promise<Answer<Envelope<"DELETE", P>>>;
}

export const api: PosifyClient = {
  GET: (path, options) => call("GET", path, options),
  POST: (path, options) => call("POST", path, options),
  PUT: (path, options) => call("PUT", path, options),
  PATCH: (path, options) => call("PATCH", path, options),
  DELETE: (path, options) => call("DELETE", path, options),
};

/** A call's `data` (the envelope's), or the refusal as Posify's `ApiClientError`. */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
export async function native<T>(answer: Promise<Answer<T>>): Promise<T extends { data: infer D } ? D : any> {
  const { data, error, response } = await answer;
  if (data !== undefined && response.ok) {
    const envelope = data as { data?: unknown };
    return (envelope && typeof envelope === "object" && "data" in envelope ? envelope.data : data) as T extends { data: infer D } ? D : never;
  }
  const body = (error ?? {}) as { message?: string; error?: string; code?: string; errors?: Record<string, string[]>; details?: unknown };
  throw new ApiClientError(body.message || body.error || response.statusText || "Request failed", {
    status: response.status,
    code: body.code,
    errors: body.errors,
    details: body.details as never,
  });
}
