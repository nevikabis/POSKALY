import { apiFetch } from "@/lib/api/fetch";
import { refusalOfBody } from "@/lib/api/refusal";

/**
 * BT Catering C2 (D-806): the money tab's calls to `/api/v1/catering/...` (packages/contracts/src/routes/catering-money.ts),
 * through the app's `apiFetch`, a refusal thrown as Posify's `ApiClientError` (`describeApiError` reads it). Money comes back as
 * decimal strings: `num` reads them.
 */

type Query = Record<string, string | number | boolean | null | undefined>;

export async function cateringCall<T>(method: "GET" | "POST" | "PUT", path: string, options: { query?: Query; body?: unknown } = {}): Promise<T> {
  const params = new URLSearchParams();
  for (const [key, value] of Object.entries(options.query ?? {})) if (value !== undefined && value !== null && value !== "") params.set(key, String(value));
  const init: RequestInit = { method };
  if (options.body !== undefined) {
    init.headers = { "Content-Type": "application/json" };
    init.body = JSON.stringify(options.body);
  }
  const text = params.toString();
  const response = await apiFetch(`/api/catering${path}${text ? `?${text}` : ""}`, init);
  const json = (await response.json().catch(() => null)) as unknown;
  if (!response.ok) throw refusalOfBody(json as never, response);
  const envelope = json as { data?: unknown } | null;
  return (envelope && typeof envelope === "object" && "data" in envelope ? envelope.data : json) as T;
}

export const cGet = <T>(path: string, query?: Query) => cateringCall<T>("GET", path, { query });
export const cPost = <T>(path: string, body: unknown) => cateringCall<T>("POST", path, { body });
export const cPut = <T>(path: string, body: unknown) => cateringCall<T>("PUT", path, { body });

export const num = (value: string | number | null | undefined): number => (value === null || value === undefined || value === "" ? 0 : Number(value));

/** A fresh request key (a retry of the same press sends the same one). */
export function requestKey(prefix: string): string {
  const random = typeof crypto !== "undefined" && "randomUUID" in crypto ? crypto.randomUUID().replace(/-/g, "") : Math.random().toString(36).slice(2) + Date.now().toString(36);
  return `${prefix}_${random}`.slice(0, 64);
}

// Catering port: Posify's receipt methods (bKash and Nagad go as bank or other).
export const DESK_METHODS = ["cash", "card", "bank", "manual"] as const;
export type DeskMethod = (typeof DESK_METHODS)[number];
export const CHARGE_CODES = ["transport", "loading", "cutting", "other"] as const;
export type ChargeCode = (typeof CHARGE_CODES)[number];

type Money = string | number;

export interface Instalment {
  id: string;
  seq: number;
  label: string;
  dueDay: string;
  amount: Money;
  received: Money;
  left: Money;
  /** D-817: closed or cancelled once the event is. */
  status: "due" | "part_paid" | "paid" | "waived" | "closed" | "cancelled";
  overdue: boolean;
  waivedReason: string | null;
  remindedAt: string | null;
}

export interface ReceiptRow {
  id: string;
  instalmentId: string | null;
  kind: "receipt" | "link";
  status: "open" | "received" | "cancelled" | "unlinked";
  amount: Money;
  method: string | null;
  reference: string | null;
  receiptNumber: string | null;
  payUrl: string | null;
  linkStatus: string | null;
  linkExpiresAt: string | null;
  applied: Money;
  kept: Money;
  refundAmount: Money;
  refunded: Money;
  refundStatus: "pending" | "done" | "failed" | null;
  refundError: string | null;
  note: string | null;
  createdAt: string;
}

export interface EventPayments {
  eventId: string;
  number: string;
  status: string;
  currency: string;
  contractTotal: Money;
  received: Money;
  held: Money;
  left: Money;
  minAdvancePercent: number;
  minAdvance: Money;
  advanceMet: boolean;
  /** D-817: the final bill's due once the event is closed. */
  billDue?: Money | null;
  saleId: string | null;
  instalments: Instalment[];
  receipts: ReceiptRow[];
  unlinked: ReceiptRow[];
  refundsOwed: ReceiptRow[];
  can: { take: boolean; link: boolean; waive: boolean; plan: boolean; cancel: boolean; close: boolean };
}

export interface CancelPreview {
  sessionId: string | null;
  day: string;
  daysLeft: number;
  percent: number;
  base: Money;
  held: Money;
  alreadyKept: Money;
  proposal: Money;
  refund: Money;
  currency: string;
  canOverride: boolean;
}

export interface BillPreview {
  eventId: string;
  number: string;
  status: string;
  closable: boolean;
  why: string | null;
  lines: Array<{ label: string; qty: Money; price: Money; amount: Money; sessionId: string | null; charge: ChargeCode | null }>;
  subtotal: Money;
  advanceHeld: Money;
  /** D-817 (C11): the lines' VAT, its rate, and whether prices include it. */
  tax?: Money;
  taxRate?: number;
  pricesIncludeTax?: boolean;
  currency: string;
  saleId: string | null;
}

export interface CloseResult {
  saleId: string;
  saleNumber: string;
  total: Money;
  advanceApplied: Money;
  due: Money;
  replayed: boolean;
}
