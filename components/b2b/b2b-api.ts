import { apiFetch } from "@/lib/api/fetch";
import { refusalOfBody } from "@/lib/api/refusal";
import { formatCurrency } from "@/lib/intl/money";

/** Posmic core intl formatMoneyOf: an amount in its currency, or a plain two-place figure when there is none. */
function formatMoneyOf(amount: number, currency: string | null | undefined): string {
  const code = currency?.trim();
  if (code) return formatCurrency(amount, code);
  return new Intl.NumberFormat("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 }).format(Number.isFinite(amount) ? amount : 0);
}

/**
 * CG3 W3-T10: the B2B screens' one way to the API: the business's side (`/api/v1/b2b/*`, a member) and the company's side
 * (`/api/v1/public/b2b/*`, the business's B2B session cookie, the business by the page's handle: `apiFetch` adds
 * `X-Tenant-Handle`). Answers are the envelope's `data`; a refusal is thrown as the app's `ApiClientError`
 * (`describeApiError` words it, `refusalCode` reads its code). Money and quantities arrive as decimal strings: `num` reads one.
 */

export async function b2b<T>(path: string, init?: { method?: "GET" | "POST" | "PUT"; body?: unknown }): Promise<T> {
  const method = init?.method ?? "GET";
  const headers: Record<string, string> = {};
  if (init?.body !== undefined) headers["content-type"] = "application/json";
  const response = await apiFetch(path, { method, headers, credentials: "same-origin", ...(init?.body !== undefined ? { body: JSON.stringify(init.body) } : {}) });
  const body = (await response.json().catch(() => null)) as { data?: T } | null;
  if (!response.ok) throw refusalOfBody(body, response);
  return (body as { data: T }).data;
}

/** The company's side of the API. */
export const PUBLIC = "/api/v1/public/b2b";

export function query(params: Record<string, string | number | boolean | undefined | null>): string {
  const search = new URLSearchParams();
  for (const [key, value] of Object.entries(params)) if (value !== undefined && value !== null && value !== "") search.set(key, String(value));
  const text = search.toString();
  return text ? `?${text}` : "";
}

export const num = (value: string | number | null | undefined): number => (value === null || value === undefined || value === "" ? 0 : Number(value));

/**
 * A figure as the app writes money everywhere (`formatCurrency`: BDT "240.00৳", USD "$240.00"), in the business's currency;
 * with no currency, the figure alone, never dollars (E-C-2). The page language does not change a figure.
 */
export function money(value: string | number | null | undefined, currency: string | null | undefined): string {
  return formatMoneyOf(num(value), currency);
}

export function dayText(day: string | null | undefined, locale?: string): string {
  if (!day) return "";
  const date = new Date(day.length <= 10 ? `${day}T00:00:00` : day);
  return Number.isNaN(date.getTime()) ? day : new Intl.DateTimeFormat(locale, { day: "numeric", month: "short", year: "numeric" }).format(date);
}

export function newRequestKey(): string {
  return `ui_${Math.random().toString(36).slice(2, 12)}${Date.now().toString(36)}`;
}

/** The refusal's code (`B2B_ROLE_REFUSED`, `PORTAL_CODE_INVALID`…), when the thrown value has one. */
export function refusalCode(error: unknown): string | null {
  return error && typeof error === "object" && "code" in error && typeof (error as { code: unknown }).code === "string" ? (error as { code: string }).code : null;
}

// ── Wire types: the business's side ──────────────────────────────────────────

export type Role = "buyer" | "approver" | "viewer";
export type PortalUserStatus = "invited" | "active" | "off";

export interface CompanyProfile {
  customerId: string;
  accountType: "person" | "company";
  name: string;
  legalName: string | null;
  registrationNumber: string | null;
  tin: string | null;
  orderApprovalOver: string | null;
  deliveryAddresses: Array<{ id: string; label: string; text: string }>;
  creditLimit: string;
  balanceDue: string;
  creditAvailable: string;
  paymentTermsDays: number;
  contactCount: number;
  ordersThisYear: number;
  lastOrderAt: string | null;
}

export interface Contact {
  id: string;
  customerId: string;
  name: string;
  jobTitle: string | null;
  email: string | null;
  phone: string | null;
  isMain: boolean;
  getsInvoices: boolean;
  getsDeliveries: boolean;
  isActive: boolean;
  portalUserId: string | null;
}

export interface PortalUser {
  id: string;
  customerId: string;
  contactId: string;
  contactName: string;
  email: string | null;
  phone: string | null;
  role: Role;
  status: PortalUserStatus;
  approvalOver: string | null;
  lastSignInAt: string | null;
  invitedAt: string;
}

export interface CompanyRequest {
  id: string;
  number: string;
  kind: "order" | "quote";
  status: "awaiting_approval" | "quote_requested" | "approved" | "rejected";
  placedBy: string;
  createdAt: string;
  total: string;
  overBy: string;
  currency: string;
  lineCount: number;
  quotationId: string | null;
  quotationNumber: string | null;
  orderId: string | null;
}

export interface CompanyOrder {
  id: string;
  number: string;
  status: "draft" | "confirmed" | "partly_delivered" | "delivered" | "closed" | "cancelled";
  createdAt: string;
  customerPo: string | null;
  placedBy: string | null;
  total: string;
  currency: string;
  ordered: string;
  delivered: string;
}
