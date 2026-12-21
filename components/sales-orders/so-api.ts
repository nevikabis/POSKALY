import { apiFetch } from "@/lib/api/fetch";
import { refusalOfBody } from "@/lib/api/refusal";

/**
 * CG3 W3-T9: the sales-order screens' one way to the API (`/api/v1/sales-orders*`, `/api/v1/deliveries*`,
 * `/api/v1/warehouses*`). Answers are the envelope's `data`; a refusal is thrown as the app's `ApiClientError`
 * (`describeApiError` words it). Money and quantities arrive as decimal strings: `num` reads one.
 */

export async function so<T>(path: string, init?: { method?: "GET" | "POST" | "PUT"; body?: unknown; idempotencyKey?: string }): Promise<T> {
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

export function qtyText(value: string | number | null | undefined): string {
  return new Intl.NumberFormat(undefined, { maximumFractionDigits: 6 }).format(num(value));
}

export function dayText(day: string | null | undefined, locale?: string): string {
  if (!day) return "";
  const date = new Date(`${day.slice(0, 10)}T00:00:00`);
  return Number.isNaN(date.getTime()) ? day : new Intl.DateTimeFormat(locale, { day: "numeric", month: "short" }).format(date);
}

/** A fresh request key for a create (a retry after a dropped answer finds the first). */
export function newRequestKey(): string {
  return `ui_${Math.random().toString(36).slice(2, 12)}${Date.now().toString(36)}`;
}

export interface Page<T> {
  items: T[];
  nextCursor: string | null;
}

export interface OrderRow {
  id: string;
  number: string;
  status: OrderStatusKey;
  customerId: string;
  customerName: string;
  customerPo: string | null;
  createdAt: string;
  promisedOn: string | null;
  daysLate: number;
  ordered: string;
  delivered: string;
  backordered: string;
  total: string;
  currency: string;
  locationName: string;
  accountRepName: string | null;
}

export type OrderStatusKey = "draft" | "confirmed" | "partly_delivered" | "delivered" | "closed" | "cancelled";
export type DeliveryStatusKey = "ready" | "on_the_way" | "delivered" | "cancelled";

export interface DeliveryRow {
  id: string;
  number: string;
  orderId: string;
  orderNumber: string;
  customerName: string;
  status: DeliveryStatusKey;
  method: "pickup" | "own" | "courier";
  fromLocationId: string;
  fromName: string;
  deliveryOn: string | null;
  driverName: string | null;
  units: string;
  signed: boolean;
  createdAt: string;
  invoiceSaleId: string | null;
}

export interface OrderLine {
  id: string;
  position: number;
  productId: string;
  variantId: string | null;
  name: string;
  sku: string | null;
  ordered: string;
  reserved: string;
  delivered: string;
  invoiced: string;
  backordered: string;
  unitPrice: string;
  lineTotal: string;
  lineDiscount: { type?: string; value?: number } | null;
}

export interface HistoryEntry {
  type: string;
  at: string;
  [key: string]: unknown;
}

export interface OrderDetail {
  id: string;
  number: string;
  status: OrderStatusKey;
  locationId: string;
  locationName: string;
  shipFromLocationId: string | null;
  shipFromName: string | null;
  customerId: string;
  customerName: string;
  contactId: string | null;
  customerPo: string | null;
  deliveryAddress: string | null;
  promisedOn: string | null;
  daysLate: number;
  invoiceMode: "per_delivery" | "at_end";
  reserveStock: boolean;
  quotationId: string | null;
  quotationNumber: string | null;
  accountRepId: string | null;
  accountRepName: string | null;
  currency: string;
  subtotal: string;
  discountTotal: string;
  taxTotal: string;
  total: string;
  note: string | null;
  internalNote: string | null;
  version: number;
  createdAt: string;
  lines: OrderLine[];
  figures: { ordered: string; delivered: string; invoiced: string; backordered: string; invoicedAmount: string; balanceDue: string };
  deliveries: DeliveryRow[];
  invoices: Array<{ saleId: string; number: string; soldAt: string; total: string; due: string; status: string; paymentStatus: string }>;
  history: HistoryEntry[];
  actions: string[];
  overCreditBy: string;
  waiting: { units: string; expected: { poNumber: string; expectedOn: string | null } | null } | null;
}
