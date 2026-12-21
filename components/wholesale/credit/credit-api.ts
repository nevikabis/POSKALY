import { useTranslations } from "next-intl";
import { useFallbackTranslator } from "@/hooks/use-fallback-translator";
import { apiFetch } from "@/lib/api/fetch";
import { refusalOfBody } from "@/lib/api/refusal";

/**
 * BT W2 Wholesale (D-764): the screens' calls to `/api/v1/wholesale-credit/*` (packages/contracts/src/routes/
 * wholesale-credit.ts) through the app's `apiFetch`, a refusal thrown as `ApiClientError` (`describeApiError` reads it).
 * Money comes back as decimal strings.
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
  const response = await apiFetch(`/api/v1/wholesale-credit${path}${qs ? `?${qs}` : ""}`, init);
  const json = (await response.json().catch(() => null)) as unknown;
  if (!response.ok) throw refusalOfBody(json as never, response);
  const envelope = json as { data?: unknown } | null;
  return (envelope && typeof envelope === "object" && "data" in envelope ? envelope.data : json) as T;
}

export const creditGet = <T>(path: string, query?: Query) => call<T>("GET", path, { query });
export const creditPost = <T>(path: string, body: unknown = {}) => call<T>("POST", path, { body });
export const creditPut = <T>(path: string, body: unknown) => call<T>("PUT", path, { body });

export function useCreditT() {
  return useFallbackTranslator(useTranslations());
}

export const dec = (value: string | number | null | undefined) => Number(value ?? 0) || 0;
export const money = (value: string | number) => dec(value).toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 });

export type HoldKind = "overdue" | "blacklist";

export interface CreditPolicy {
  creditHold: boolean;
  creditHoldDays: number;
  creditNotes: boolean;
}

export interface TillCredit {
  customerId: string;
  held: boolean;
  kind: HoldKind | null;
  daysOverdue: number;
  oldestDueDay: string | null;
  holdDays: number;
  message: string | null;
  cashOnly: boolean;
}

export interface CreditBlock {
  id: string;
  customerId: string;
  customerName: string;
  status: "active" | "lifted";
  reason: string;
  blockedAt: string;
  liftedAt: string | null;
  liftReason: string | null;
}

export interface CreditOverride {
  id: string;
  customerId: string;
  holdKind: HoldKind;
  document: "sale" | "sales_order" | "b2b_order";
  documentRef: string | null;
  daysOverdue: number | null;
  amount: string;
  reason: string;
  overriddenAt: string;
}

export const NOTE_REASONS = ["wrong_price", "short_supply", "allowance", "price_difference", "damaged", "other"] as const;
export type NoteReason = (typeof NOTE_REASONS)[number];

export interface WholesaleNote {
  id: string;
  number: string;
  party: "customer" | "supplier";
  kind: "credit" | "debit";
  partyId: string;
  partyName: string;
  invoiceId: string;
  invoiceNumber: string;
  reason: NoteReason;
  note: string | null;
  amount: string;
  currency: string;
  day: string;
  issuedAt: string;
  status: "issued" | "void";
  voidedAt: string | null;
  voidReason: string | null;
}
