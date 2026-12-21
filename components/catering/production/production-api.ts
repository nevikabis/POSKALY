import { apiFetch } from "@/lib/api/fetch";
import { refusalOfBody } from "@/lib/api/refusal";

/**
 * BT Catering C3 (D-807): the production screens' calls to `/api/v1/catering/production/*` (packages/contracts/src/routes/
 * catering-production.ts), through the app's `apiFetch` (its session, its tenant), a refusal thrown as Posify's
 * `ApiClientError` (`describeApiError` reads it). A write the contract makes idempotent (make a run, issue it, raise the
 * requisition) sends an Idempotency-Key made once per attempt by the caller (`newKey`). Quantities, costs and money come
 * back as decimal strings: `num` reads them.
 */

type Query = Record<string, string | number | boolean | null | undefined>;

function queryString(query?: Query): string {
  if (!query) return "";
  const params = new URLSearchParams();
  for (const [key, value] of Object.entries(query)) if (value !== undefined && value !== null && value !== "") params.set(key, String(value));
  const text = params.toString();
  return text ? `?${text}` : "";
}

async function call<T>(method: "GET" | "POST" | "PUT", path: string, options: { query?: Query; body?: unknown; key?: string } = {}): Promise<T> {
  const headers: Record<string, string> = {};
  const init: RequestInit = { method };
  if (options.body !== undefined) {
    headers["Content-Type"] = "application/json";
    init.body = JSON.stringify(options.body);
  }
  if (options.key) headers["Idempotency-Key"] = options.key;
  init.headers = headers;
  const response = await apiFetch(`/api/catering/production${path}${queryString(options.query)}`, init);
  const json = (await response.json().catch(() => null)) as unknown;
  if (!response.ok) throw refusalOfBody(json as never, response);
  const envelope = json as { data?: unknown } | null;
  return (envelope && typeof envelope === "object" && "data" in envelope ? envelope.data : json) as T;
}

export const pGet = <T>(path: string, query?: Query) => call<T>("GET", path, { query });
export const pPost = <T>(path: string, body: unknown, key?: string) => call<T>("POST", path, { body, key });
export const pPut = <T>(path: string, body: unknown) => call<T>("PUT", path, { body });

/** A fresh Idempotency-Key for one attempt of a write. */
export const newKey = (): string => (typeof crypto !== "undefined" && "randomUUID" in crypto ? crypto.randomUUID() : `${Date.now()}-${Math.random().toString(36).slice(2)}`);

/** A decimal string (or number) as a number. */
export const num = (value: string | number | null | undefined): number => (value === null || value === undefined || value === "" ? 0 : Number(value));

/** A quantity for reading: at most three decimals, no trailing zeros. */
export const qty = (value: string | number | null | undefined): string => String(Math.round(num(value) * 1000) / 1000);

/** Today as YYYY-MM-DD in the browser's zone (the day picker's default; the server reads the shop's day). */
export function todayDay(): string {
  const now = new Date();
  return new Date(now.getTime() - now.getTimezoneOffset() * 60_000).toISOString().slice(0, 10);
}

// ------------------------------------------------------------------ the wire's shapes

export type RunStatus = "planned" | "issued" | "closed" | "void";

export interface ProductionStatus {
  available: boolean;
  reason: string | null;
  requisitions: boolean;
  canPlan: boolean;
}

export interface ScaledIngredient {
  productId: string;
  variantId: string | null;
  qty: string;
  name: string;
  unitSymbol: string;
}

export interface Forecast extends ScaledIngredient {
  need: string;
  toIssue: string;
  onHand: string;
  plannedForOthers: string;
  shortage: string;
}

export interface PlannedDish {
  menuLineId: string;
  productId: string;
  variantId: string | null;
  name: string;
  categoryId: string | null;
  categoryName: string | null;
  portions: string;
  hasRecipe: boolean;
  ingredients: ScaledIngredient[];
}

export interface SessionPlan {
  sessionId: string;
  sessionName: string;
  eventId: string;
  eventNumber: string;
  eventStatus: string;
  locationId: string;
  serveDate: string;
  serveAt: string | null;
  sessionStatus: string;
  guests: number;
  bufferPercent: string;
  dishes: PlannedDish[];
  ingredients: ScaledIngredient[];
  run: { id: string; status: RunStatus } | null;
  issued: boolean;
  problems: string[];
}

export interface PrepGroup {
  key: string;
  name: string;
  by: "station" | "category";
  dishes: Array<{
    productId: string;
    variantId: string | null;
    name: string;
    portions: string;
    sessions: Array<{ sessionId: string; label: string; portions: string }>;
    ingredients: ScaledIngredient[];
    hasRecipe: boolean;
  }>;
}

export interface DayPlan {
  day: string;
  location: { id: string; name: string };
  bufferPercent: string;
  sessions: SessionPlan[];
  prepSheet: { by: "station" | "category"; groups: PrepGroup[] };
  ingredients: Forecast[];
  shortages: Forecast[];
  problems: string[];
  can: { plan: boolean };
}

export interface EventProduction {
  eventId: string;
  locationId: string;
  bufferPercent: string;
  sessions: Array<SessionPlan & { forecast: Forecast[]; shortages: Forecast[] }>;
  /** The whole event's ingredients, every session summed (D-817). */
  forecast: Forecast[];
  shortages: Forecast[];
  can: { plan: boolean };
}

export interface RunLine {
  id: string;
  productId: string;
  variantId: string | null;
  name: string;
  unitSymbol: string;
  plannedQty: string;
  issuedQty: string;
  returnedQty: string;
  usedQty: string;
  unitCost: string | null;
}

export interface ProductionRun {
  id: string;
  eventId: string;
  eventNumber: string;
  sessionId: string;
  sessionName: string;
  serveDate: string;
  location: { id: string; name: string };
  status: RunStatus;
  guests: number;
  bufferPercent: string;
  issuedCost: string;
  returnedCost: string;
  netCost: string;
  issueAdjustmentId: string | null;
  returnAdjustmentId: string | null;
  note: string | null;
  issuedAt: string | null;
  closedAt: string | null;
  voidedAt: string | null;
  voidReason: string | null;
  lines: RunLine[];
  can: { change: boolean; issue: boolean; close: boolean; void: boolean };
  createdAt: string;
}

export const ingredientKey = (entry: { productId: string; variantId: string | null }) => `${entry.productId}|${entry.variantId ?? ""}`;
