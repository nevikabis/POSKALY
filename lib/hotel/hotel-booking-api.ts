import type { Guest, GuestDetail, Reservation } from "./hotel-api";

/**
 * HC lane C (D-812): the wire's shapes of packages/contracts/src/routes/hotel-booking.ts (called through hotel-api.ts's
 * `hGet`/`hPost`/`hPut`, under `/api/v1/hotel`), and the small pure helpers the booking screens share.
 */

export interface BookingGuestHit {
  guest: Guest;
  stays: number;
  nights: number;
  lastDeparture: string | null;
}

export interface BookingCustomerHit {
  id: string;
  name: string;
  phone: string | null;
  email: string | null;
}

export interface BookingPeople {
  guests: BookingGuestHit[];
  customers: BookingCustomerHit[];
}

export interface StayPolicy {
  freeCancelHours: number;
  cancelFeePercent: number;
  cancelFeeNights: number;
  noShowFeePercent: number;
  noShowFeeNights: number;
  checkInTime: string;
}

export interface BookingSlipData {
  shop: { name: string; phone: string | null; address: string | null };
  reservation: Reservation;
  agentName: string | null;
  advance: string;
  policy: StayPolicy;
  printedAt: string;
}

export type RefundStatus = "none" | "pending" | "failed" | "done" | "by_hand";
export type DueStatus = "none" | "pending" | "review" | "billed" | "paid" | "waived";

export interface StaySettlement {
  id: string;
  reservationId: string;
  reservationNumber: string;
  bookerName: string;
  locationId: string;
  kind: "cancel" | "no_show";
  folioId: string | null;
  fee: string;
  advance: string;
  feeFromAdvance: string;
  refundAmount: string;
  dueAmount: string;
  payer: { customerId: string; name: string } | null;
  refundStatus: RefundStatus;
  refundError: string | null;
  refundMethod: string | null;
  refundReference: string | null;
  dueStatus: DueStatus;
  dueError: string | null;
  dueSaleNumber: string | null;
  dueNote: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface DuplicateGroup {
  key: string;
  idKind: string;
  guests: Array<Guest & { stays: number; createdAt: string }>;
}

export type { GuestDetail };

/** The other guest a 409 names when a document is registered already (HC-07): the form offers to open them. */
export function existingGuestOf(error: unknown): { id: string; name: string } | null {
  const details = (error as { details?: unknown } | null)?.details as { existingGuestId?: unknown; existingGuestName?: unknown } | undefined;
  return details && typeof details.existingGuestId === "string" ? { id: details.existingGuestId, name: String(details.existingGuestName ?? "") } : null;
}

/** The sources a booking comes through an agent, a company or an OTA by (the agent picker shows for them). */
export const AGENT_SOURCES = ["agent", "ota", "corporate"] as const;
export const takesAgent = (source: string) => (AGENT_SOURCES as readonly string[]).includes(source);

/** HC lane C (D-812, L-01): a money field as typed: a plain amount of 0 or more, or a problem (a minus sign is refused, not dropped). */
export function moneyTyped(value: string): { ok: true; amount: number | null } | { ok: false; problem: "negative" | "notNumber" } {
  const text = value.trim();
  if (!text) return { ok: true, amount: null };
  if (text.startsWith("-")) return { ok: false, problem: "negative" };
  if (!/^\d+(\.\d{1,4})?$/.test(text)) return { ok: false, problem: "notNumber" };
  return { ok: true, amount: Number(text) };
}

/**
 * HC lane C (D-812, L-02): a validation message in plain words: the schema's "Too small: expected number to be >0" and its
 * kin become "Must be more than 0" and the like; other messages stay.
 */
export function plainProblem(message: string): string {
  const small = /^Too small: expected (?:number|integer) to be (>=|>)\s*(-?[\d.]+)/i.exec(message);
  if (small) return small[1] === ">" ? `Must be more than ${small[2]}` : `Must be ${small[2]} or more`;
  const big = /^Too big: expected (?:number|integer) to be (<=|<)\s*(-?[\d.]+)/i.exec(message);
  if (big) return big[1] === "<" ? `Must be less than ${big[2]}` : `Must be ${big[2]} or less`;
  if (/^Invalid input: expected number/i.test(message)) return "Write a number";
  return message;
}

/** The field problems a refusal carries (`ApiClientError.errors`, by field), in plain words. */
export function fieldProblemsOf(error: unknown): Record<string, string> {
  const source = ((error as { errors?: unknown } | null)?.errors ?? {}) as Record<string, unknown>;
  const out: Record<string, string> = {};
  for (const [field, value] of Object.entries(source)) {
    const first = Array.isArray(value) ? value[0] : value;
    if (typeof first === "string") out[field] = plainProblem(first);
  }
  return out;
}
