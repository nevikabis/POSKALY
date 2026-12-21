"use client";

import { useEffect, useState } from "react";
import { apiClient } from "@/lib/api/client";
import { apiFetch } from "@/lib/api/fetch";
import { refusalOfBody } from "@/lib/api/refusal";

/**
 * BT G Gym & Club (D-779): the gym screens' calls to `/api/gym/*`, through the app's `apiFetch` (its session, its tenant,
 * its offline handling) with a refusal thrown as Posify's `ApiClientError` (`describeApiError` reads it). Money and
 * measurements come back as decimal strings (the contracts' Money/Quantity): `num` reads them.
 */

type Query = Record<string, string | number | boolean | null | undefined>;

function queryString(query?: Query): string {
  if (!query) return "";
  const params = new URLSearchParams();
  for (const [key, value] of Object.entries(query)) if (value !== undefined && value !== null && value !== "") params.set(key, String(value));
  const text = params.toString();
  return text ? `?${text}` : "";
}

export async function gymCall<T>(method: "GET" | "POST" | "PUT", path: string, options: { query?: Query; body?: unknown } = {}): Promise<T> {
  const init: RequestInit = { method };
  if (options.body !== undefined) {
    init.headers = { "Content-Type": "application/json" };
    init.body = JSON.stringify(options.body);
  }
  const response = await apiFetch(`/api/gym${path}${queryString(options.query)}`, init);
  const json = (await response.json().catch(() => null)) as unknown;
  if (!response.ok) throw refusalOfBody(json as never, response);
  const envelope = json as { data?: unknown } | null;
  return (envelope && typeof envelope === "object" && "data" in envelope ? envelope.data : json) as T;
}

export const gymGet = <T>(path: string, query?: Query) => gymCall<T>("GET", path, { query });
export const gymPost = <T>(path: string, body: unknown = {}) => gymCall<T>("POST", path, { body });
export const gymPut = <T>(path: string, body: unknown) => gymCall<T>("PUT", path, { body });

/** A decimal string (or number) as a number; null and empty as 0. */
export const num = (value: string | number | null | undefined): number => (value === null || value === undefined || value === "" ? 0 : Number(value));
/** A form's text as a number or null (empty). */
export const numOrNull = (value: string): number | null => (value.trim() === "" || Number.isNaN(Number(value)) ? null : Number(value));
/** Today as YYYY-MM-DD in the browser's zone (a form's default; the server checks against the shop's day). */
export const todayLocal = (): string => {
  const now = new Date();
  return `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, "0")}-${String(now.getDate()).padStart(2, "0")}`;
};

export const PAY_METHODS = ["cash", "card", "bkash", "nagad", "bank"] as const;

export interface Ref {
  id: string;
  name: string;
}

/** The business's branches (the deposit's, the guest pass's and the event's). */
export function useBranches(): Ref[] {
  const [branches, setBranches] = useState<Ref[]>([]);
  useEffect(() => {
    apiClient
      .get<{ locations: Array<{ id: string; name: string }> }>("/api/locations")
      .then((answer) => setBranches((answer.locations ?? []).map((row) => ({ id: row.id, name: row.name }))))
      .catch(() => setBranches([]));
  }, []);
  return branches;
}

/**
 * Gym & Club fixes (B11): the ways a deposit is paid or given back: the shop's switched-on money tenders (bKash, Nagad, bank
 * transfer, Other…), read once per page; Cash and Card until they are read.
 */
let payWaysOnce: Promise<string[] | null> | null = null;
export function useGymPayWays(): string[] {
  const [ways, setWays] = useState<string[]>(["cash", "card"]);
  useEffect(() => {
    let live = true;
    payWaysOnce ??= gymGet<{ payWays: string[] }>("/pay-ways")
      .then((answer) => answer.payWays)
      .catch(() => {
        payWaysOnce = null;
        return null;
      });
    void payWaysOnce.then((read) => {
      if (live && read && read.length > 0) setWays(read);
    });
    return () => {
      live = false;
    };
  }, []);
  return ways;
}

// ------------------------------------------------------------------ the wire's shapes (packages/contracts/src/routes/gym.ts)

export interface Member {
  id: string;
  memberNo: string;
  customer: { id: string; name: string; phone: string | null; email: string | null };
  memberType: string;
  photoUrl: string | null;
  bloodGroup: string | null;
  occupation: string | null;
  birthDate: string | null;
  /** Gym & Club fixes (C12, C16). */
  gender: "female" | "male" | "other" | "not_said" | null;
  trainer: { id: string; name: string } | null;
  emergency: { name: string | null; phone: string | null; relation: string | null };
  nominee: { name: string | null; relation: string | null; phone: string | null };
  joinedOn: string;
  medicalNote: string | null;
  note: string | null;
  status: "active" | "suspended" | "left";
  leftOn: string | null;
  papers?: Array<{ id: string; kind: string; title: string; fileUrl: string | null; number: string | null; expiresOn: string | null; expired: boolean; status: "active" | "removed" }>;
}

export interface PlanTerms {
  planId: string;
  planName: string;
  kind: "individual" | "couple" | "family" | "corporate";
  maxMembers: number;
  lifetime: boolean;
  guestQuotaPerMonth: number;
  guestFee: string | null;
  guestProductId: string | null;
  price: string | null;
}

export interface Group {
  id: string;
  membershipId: string;
  planName: string;
  kind: string;
  payer: Ref;
  maxMembers: number;
  activeMembers: number;
  membership: { status: string; startsOn: string; endsOn: string; lifetime: boolean; saleId?: string | null };
  members: Array<{ id: string; customerId: string; customerName: string; relation: string; addedOn: string; removedOn: string | null; status: "active" | "removed" }>;
}

export interface Transfer {
  id: string;
  membershipId: string;
  planName: string;
  from: Ref;
  to: Ref;
  reason: string;
  at: string;
}

export interface Deposit {
  id: string;
  customer: Ref;
  planName: string | null;
  purpose: string;
  amount: string;
  method: string;
  refundedAmount: string;
  forfeitedAmount: string;
  heldAmount: string;
  status: "held" | "refunded" | "forfeited" | "settled";
  createdAt: string;
}

export interface PlanChangeQuote {
  membershipId: string;
  fromPlan: { id: string; name: string; price: string | null };
  toPlan: { id: string; name: string; price: string };
  direction: "upgrade" | "downgrade" | "same";
  daysLeft: number;
  daysTotal: number;
  credit: string;
  balance: string;
}

export interface PlanChange extends PlanChangeQuote {
  id: string;
  customerId: string;
  status: "credited" | "completed";
  newSaleId: string | null;
  at: string;
}

export interface Measurement {
  id: string;
  measuredOn: string;
  weightKg: string | null;
  heightCm: string | null;
  bmi: string | null;
  bmiCategory: string | null;
  bodyFatPercent: string | null;
  chestCm: string | null;
  waistCm: string | null;
  hipCm: string | null;
  armCm: string | null;
  thighCm: string | null;
  photoUrls: string[];
  note: string | null;
}

export interface Progress {
  field: string;
  first: number | null;
  latest: number | null;
  change: number | null;
  points: Array<{ day: string; value: number }>;
}

export interface WorkoutPlan {
  id: string;
  name: string;
  goal: string | null;
  trainer: Ref | null;
  startsOn: string;
  endsOn: string | null;
  status: "active" | "ended";
  exercises: Array<{ id: string; dayLabel: string; exercise: string; sets: number; reps: string; weightKg: string | null; restSeconds: number | null; note: string | null }>;
}

export interface DietPlan {
  id: string;
  name: string;
  caloriesTarget: number | null;
  proteinGrams: number | null;
  startsOn: string;
  endsOn: string | null;
  meals: Array<{ time: string | null; label: string; items: string; calories: number | null }>;
  mealCalories: number;
  status: "active" | "ended";
}

export interface GuestPass {
  id: string;
  host: Ref;
  guestName: string;
  guestPhone: string | null;
  visitOn: string;
  fee: string;
  saleId: string | null;
  status: "free" | "due" | "paid" | "cancelled";
}

export interface GymEvent {
  id: string;
  name: string;
  kind: string;
  code: string;
  startsAt: string;
  capacity: number;
  registeredCount: number;
  placesLeft: number;
  memberFee: string;
  guestFee: string | null;
  status: "open" | "closed" | "cancelled" | "done";
  registrations?: Array<{ id: string; customer: Ref | null; guestName: string | null; ticketNo: string; fee: string; paid: boolean; status: "registered" | "attended" | "no_show" | "cancelled" | "waitlisted" }>;
}

export interface Committee {
  id: string;
  name: string;
  termStartsOn: string;
  termEndsOn: string;
  status: "active" | "ended";
  members: Array<{ id: string; customerId: string; name: string; role: string; status: "active" | "removed" }>;
}

export interface Meeting {
  id: string;
  title: string;
  heldOn: string;
  agenda: string | null;
  minutes: string | null;
  status: "scheduled" | "held" | "cancelled";
  votes: Array<{ id: string; motion: string; applicationId: string | null; status: "open" | "passed" | "failed"; yes: number; no: number; abstain: number; ballots: Array<{ committeeMemberId: string; choice: string }> }>;
}

export interface Application {
  id: string;
  applicantName: string;
  phone: string | null;
  customerId: string | null;
  memberType: string;
  plan: Ref | null;
  proposedBy: Ref | null;
  secondedBy: Ref | null;
  status: "pending" | "approved" | "rejected" | "withdrawn";
  decisionNote: string | null;
  createdAt: string;
}
