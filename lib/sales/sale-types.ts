import type { TenderKind } from "@/lib/settings/sections/tenders";

/**
 * The vocabulary of a sale (PLAN §4.6, D-E12): what the Sale, SaleReturn and
 * RegisterSession documents hold, as constants the models, the services, the
 * till and the back-office screens share. Client-safe: nothing here imports a
 * model or the server.
 */

/** Where a sale was made: at a till, or typed in the back office (an invoice). */
export const SALE_CHANNELS = ["pos", "backoffice"] as const;
export type SaleChannel = (typeof SALE_CHANNELS)[number];

export const SALE_STATUSES = ["completed", "voided", "partially_returned", "returned"] as const;
export type SaleStatus = (typeof SALE_STATUSES)[number];

/** Whether the money is in: all of it, some of it, none of it. */
export const SALE_PAYMENT_STATUSES = ["paid", "partially_paid", "unpaid"] as const;
export type SalePaymentStatus = (typeof SALE_PAYMENT_STATUSES)[number];

/**
 * Why a sale carries a due. A `deposit` is paid off at the till
 * (`collectBalance`, main-app F3); `credit` is a sale on the customer's
 * account, collected by G2's customer receipt (D-E19). Null once nothing is owed.
 */
export const SALE_DUE_KINDS = ["deposit", "credit"] as const;
export type SaleDueKind = (typeof SALE_DUE_KINDS)[number];

/** When a tender was taken: with the sale, or later toward its balance. */
export const TENDER_PHASES = ["sale", "balance"] as const;
export type TenderPhase = (typeof TENDER_PHASES)[number];

/** How a till return gives the money back. `exchange` = the refund pays toward a new sale. */
export const REFUND_METHODS = ["cash", "card", "bank", "manual", "store_credit", "exchange"] as const;
export type RefundMethod = (typeof REFUND_METHODS)[number];

/** The state a returned unit came back in; only sellable units go back on the shelf. */
export const RETURN_CONDITIONS = ["sellable", "damaged"] as const;
export type ReturnCondition = (typeof RETURN_CONDITIONS)[number];

/** Why a till return was taken: the choices the dialog offers (the API takes any text up to 200 characters). */
export const RETURN_REASONS = ["changed_mind", "wrong_size", "wrong_item", "damaged", "not_as_described", "other"] as const;
export type ReturnReason = (typeof RETURN_REASONS)[number];

/**
 * Where an exchange's credit stands, for the returns list: `pending` waits for
 * a new sale and is not settled by hand, `used` has a sale ringing it up,
 * `settled` was paid out or turned into store credit (in part or whole).
 */
export const EXCHANGE_STATUSES = ["pending", "used", "settled"] as const;
export type ExchangeStatus = (typeof EXCHANGE_STATUSES)[number];

/** Q1: how exchange credit no sale spent is settled by hand: the customer's store credit, or cash out of a drawer. */
export const EXCHANGE_SETTLEMENT_KINDS = ["store_credit", "cash"] as const;
export type ExchangeSettlementKind = (typeof EXCHANGE_SETTLEMENT_KINDS)[number];

/** How a closed drawer's count came out against what it should hold: on the money, short, or over. */
export const SESSION_COUNT_RESULTS = ["balanced", "short", "over"] as const;
export type SessionCountResult = (typeof SESSION_COUNT_RESULTS)[number];

/** Notes moving in or out of an open drawer (main-app F5). */
export const CASH_EVENT_KINDS = ["in", "out", "refund", "no_sale"] as const;
export type CashEventKind = (typeof CASH_EVENT_KINDS)[number];

export const REGISTER_SESSION_STATUSES = ["open", "closed"] as const;
export type RegisterSessionStatus = (typeof REGISTER_SESSION_STATUSES)[number];

/** A client's idempotency key: what the till generates for every queued write. */
export const CLIENT_REQUEST_ID_PATTERN = /^[A-Za-z0-9_-]{8,64}$/;
/** A provisional receipt number printed offline: `<terminal>-<sequence>`. */
export const LOCAL_RECEIPT_NUMBER_PATTERN = /^[A-Za-z0-9-]{3,32}$/;

/** At most this many tenders on one sale (main-app's cap). */
export const MAX_SALE_TENDERS = 10;
/** At most this many lines on one sale. */
export const MAX_SALE_LINES = 500;

/** One tender as a till or the back office sends it. `kind` is a registry kind. */
export interface TenderInput {
  kind: TenderKind;
  /** What this tender pays of the sale. */
  amount: number;
  /** Cash only: the notes handed over, when more than `amount`. */
  tendered?: number;
  reference?: string;
  /** Kind-specific input a registered kind reads (a gift card code, points…). */
  meta?: Record<string, unknown>;
}

/**
 * One tender as the sale stores it: main-app's `POSTender` shape, with the
 * tender kind under `method` as there, so every reader of a sale's tenders —
 * the drawer's expected totals, the reports, G1's postings — reads one shape.
 */
export interface SaleTender {
  method: TenderKind;
  amount: number;
  tendered?: number;
  /** Cash only: handed back. */
  change?: number;
  reference?: string;
  kind: TenderPhase;
  collectedAt: Date | string;
  /** The operator who took it. */
  collectedBy?: string;
  /** A balance payment's idempotency key: one payment, one tender. */
  requestId?: string;
  /** The drawer this tender went into: the sale's own, or the one open when a balance was taken. */
  sessionId?: string;
  /** Kind-specific input, as sent. */
  meta?: Record<string, unknown>;
  /** What the kind's `settle` recorded (a transaction id, a hold key). */
  settlement?: Record<string, unknown>;
}

export function isRefundMethod(value: unknown): value is RefundMethod {
  return typeof value === "string" && (REFUND_METHODS as readonly string[]).includes(value);
}

export function isReturnCondition(value: unknown): value is ReturnCondition {
  return typeof value === "string" && (RETURN_CONDITIONS as readonly string[]).includes(value);
}
