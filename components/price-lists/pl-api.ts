import { apiFetch } from "@/lib/api/fetch";
import { refusalOfBody } from "@/lib/api/refusal";

/**
 * CG3 W3-T12: the price-list and supplier-catalogue screens' one way to the API (`/api/v1/price-lists*`,
 * `/api/v1/suppliers/:id/items*`, `/api/v1/supplier-items*`; contracts in packages/contracts/src/routes/price-lists.ts).
 * An answer is the envelope's `data`; a refusal is thrown as the app's `ApiClientError` (`describeApiError` words it).
 * Money, quantities and rates arrive as decimal strings: `num` reads one, the server does the arithmetic.
 */

export async function pl<T>(path: string, init?: { method?: "GET" | "POST" | "PUT"; body?: unknown; idempotencyKey?: string }): Promise<T> {
  const method = init?.method ?? "GET";
  const headers: Record<string, string> = {};
  if (init?.body !== undefined) headers["content-type"] = "application/json";
  if (init?.idempotencyKey) headers["idempotency-key"] = init.idempotencyKey;
  const response = await apiFetch(path, { method, headers, ...(init?.body !== undefined ? { body: JSON.stringify(init.body) } : {}) });
  const body = (await response.json().catch(() => null)) as { data?: T } | null;
  if (!response.ok) throw refusalOfBody(body, response);
  return (body as { data: T }).data;
}

export function query(params: Record<string, string | number | boolean | undefined | null>): string {
  const search = new URLSearchParams();
  for (const [key, value] of Object.entries(params)) if (value !== undefined && value !== null && value !== "") search.set(key, String(value));
  const text = search.toString();
  return text ? `?${text}` : "";
}

export const num = (value: string | number | null | undefined): number => (value === null || value === undefined || value === "" ? 0 : Number(value));

export function money(value: string | number | null | undefined, currency: string, locale?: string): string {
  try {
    return new Intl.NumberFormat(locale, { style: "currency", currency }).format(num(value));
  } catch {
    return `${currency} ${num(value).toFixed(2)}`;
  }
}

/** A currency's symbol ("Br", "$"), for the money fields' prefix. */
export function symbolOf(currency: string, locale?: string): string {
  try {
    return new Intl.NumberFormat(locale, { style: "currency", currency, currencyDisplay: "narrowSymbol" }).formatToParts(0).find((part) => part.type === "currency")?.value ?? currency;
  } catch {
    return currency;
  }
}

export function decimalsOf(currency: string): number {
  try {
    return new Intl.NumberFormat("en", { style: "currency", currency }).resolvedOptions().maximumFractionDigits ?? 2;
  } catch {
    return 2;
  }
}

export function qtyText(value: string | number | null | undefined): string {
  return new Intl.NumberFormat(undefined, { maximumFractionDigits: 6 }).format(num(value));
}

export function newRequestKey(): string {
  return `ui_${Math.random().toString(36).slice(2, 12)}${Date.now().toString(36)}`;
}

/** "1 Dec – 31 Dec 2026", from two days (either may be null). */
export function dayText(day: string | null | undefined, locale?: string, withYear = false): string {
  if (!day) return "";
  const date = new Date(`${day.slice(0, 10)}T00:00:00`);
  return Number.isNaN(date.getTime()) ? day : new Intl.DateTimeFormat(locale, { day: "numeric", month: "short", ...(withYear ? { year: "numeric" } : {}) }).format(date);
}

export function minuteText(minute: number): string {
  const hours = Math.floor(minute / 60) % 24;
  return `${String(hours).padStart(2, "0")}:${String(minute % 60).padStart(2, "0")}`;
}

export function minuteOf(text: string): number {
  const [hours = "0", minutes = "0"] = text.split(":");
  return Number(hours) * 60 + Number(minutes);
}

export interface Page<T> {
  items: T[];
  nextCursor: string | null;
}

export type PriceListKind = "retail" | "wholesale" | "member" | "branch" | "promotion" | "currency";
export type PriceListState = "active" | "scheduled" | "expired" | "off";
export type PriceListChannel = "pos" | "portal" | "b2b" | "online";
export interface PriceWindow {
  days: number[];
  from: number;
  to: number;
}

export interface PriceListRow {
  id: string;
  name: string;
  kind: PriceListKind;
  currency: string;
  status: "active" | "off";
  state: PriceListState;
  validFrom: string | null;
  validTo: string | null;
  windows: PriceWindow[];
  rulePercentOff: string | null;
  roundTo: string | null;
  products: number;
  appliesTo: { customers: number; groups: number; channels: PriceListChannel[]; branches: number };
  updatedAt: string;
}

export interface PriceListCounts {
  all: number;
  active: number;
  scheduled: number;
  expired: number;
  off: number;
}

export interface PriceListDetail {
  id: string;
  name: string;
  kind: PriceListKind;
  currency: string;
  status: "active" | "off";
  state: PriceListState;
  notes: string | null;
  validFrom: string | null;
  validTo: string | null;
  windows: PriceWindow[];
  rulePercentOff: string | null;
  roundTo: string | null;
  version: number;
  createdAt: string;
  updatedAt: string;
  assignments: {
    customers: Array<{ id: string; name: string }>;
    groups: Array<{ id: string; name: string }>;
    channels: PriceListChannel[];
    branches: Array<{ id: string; name: string }>;
  };
  productsPriced: number;
  ownPrices: number;
  customersReached: number;
  inForceNow: boolean;
}

export interface Tier {
  minQty: string;
  price: string | null;
  percentOff: string | null;
}

export interface ItemView {
  productId: string;
  productName: string;
  sku: string | null;
  variantId: string | null;
  variantName: string | null;
  basePrice: string;
  listPrice: string;
  tiers: Tier[];
}

export interface CheckAnswer {
  price: string;
  source: string;
  basePrice: string;
  currency: string;
  winner: { listId: string; name: string; level: "customer" | "group" | "channel" | "branch"; minQty: string | null; via: "item" | "rule" } | null;
  beaten: Array<{ listId: string; name: string; level: string; price: string }>;
  contract: { contractId: string; lineId: string } | null;
}

export interface SupplierItem {
  id: string;
  supplierId: string;
  productId: string;
  productName: string;
  sku: string | null;
  variantId: string | null;
  variantName: string | null;
  supplierSku: string | null;
  packQty: string;
  packLabel: string | null;
  cost: string | null;
  currency: string | null;
  breaks: Array<{ minQty: string; cost: string }>;
  minOrderQty: string | null;
  leadDays: number | null;
  effectiveLeadDays: number | null;
  leadIsDefault: boolean;
  isPreferred: boolean;
  lastBoughtAt: string | null;
  replacedPreferred?: string | null;
}

/** The refusal's own word from a 409 (`details.priceListRefusal` / `details.supplierItemRefusal`), when the server gave one. */
export function refusalKind(error: unknown): string | null {
  const details = (error as { details?: Record<string, unknown> } | null)?.details;
  const value = details?.priceListRefusal ?? details?.supplierItemRefusal;
  return typeof value === "string" ? value : null;
}
