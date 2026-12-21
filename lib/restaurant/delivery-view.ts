import { apiClient } from "@/lib/api/client";
import type { ContractBody, restaurantDeliveriesCreateContract, restaurantDeliveriesMoveContract } from "./contracts";
import type { DeliveryWire } from "./delivery-route";
import { TAB_REGISTER_HEADER } from "./register-header";

/**
 * rst-t4 (posmic apps/web lib/restaurant/delivery-view.ts, CG-35 D-469): what the Deliveries board, a rider's My
 * deliveries and the till's delivery form read of a delivery, and the calls they make. Client-safe and pure but for
 * `deliveryApi` (the routes under /api/restaurant/deliveries).
 */

export type Delivery = DeliveryWire & { collect?: number | null };
export type DeliveryStatus = Delivery["status"];
export type DeliveryKind = Delivery["kind"];
export type Rider = { id: string; name: string };

export const BOARD_COLUMNS = ["later", "received", "preparing", "ready", "out_for_delivery", "done"] as const;
export type BoardColumn = (typeof BOARD_COLUMNS)[number];

/** An order for later whose items have not gone to the kitchen yet. */
export function waitsForItsTime(delivery: Pick<Delivery, "fireAt" | "firedAt" | "status">): boolean {
  return delivery.fireAt !== null && delivery.firedAt === null && delivery.status === "received";
}

export function columnOf(delivery: Pick<Delivery, "fireAt" | "firedAt" | "status">): BoardColumn {
  if (waitsForItsTime(delivery)) return "later";
  if (delivery.status === "delivered" || delivery.status === "failed" || delivery.status === "cancelled") return "done";
  return delivery.status;
}

export function boardColumns(deliveries: readonly Delivery[]): Record<BoardColumn, Delivery[]> {
  const out = Object.fromEntries(BOARD_COLUMNS.map((column) => [column, [] as Delivery[]])) as Record<BoardColumn, Delivery[]>;
  for (const delivery of deliveries) out[columnOf(delivery)].push(delivery);
  out.done.sort((a, b) => closedAt(b) - closedAt(a));
  return out;
}

function closedAt(delivery: Delivery): number {
  return Date.parse(delivery.deliveredAt ?? delivery.failedAt ?? delivery.cancelledAt ?? delivery.receivedAt);
}

/** Minutes the order has been in hand (from its time to the kitchen for one for later). */
export function minutesInHand(delivery: Pick<Delivery, "receivedAt" | "scheduledFor" | "firedAt" | "fireAt" | "deliveredAt">, now: number): number | null {
  const start = delivery.scheduledFor ? (delivery.firedAt ?? delivery.fireAt) : delivery.receivedAt;
  if (!start) return null;
  const end = delivery.deliveredAt ? Date.parse(delivery.deliveredAt) : now;
  return Math.max(0, Math.floor((end - Date.parse(start)) / 60_000));
}

/** An order for a time that has passed and is still in hand. */
export function isLate(delivery: Pick<Delivery, "scheduledFor" | "status">, now: number): boolean {
  return delivery.scheduledFor !== null && Date.parse(delivery.scheduledFor) < now && ["received", "preparing", "ready", "out_for_delivery"].includes(delivery.status);
}

export type FloorStep = "fire" | "ready" | "out_for_delivery" | "delivered" | "cancelled";

/** The steps the floor offers on an order, in order. */
export function floorSteps(delivery: Pick<Delivery, "kind" | "status" | "fireAt" | "firedAt" | "tabStatus">): FloorStep[] {
  const steps: FloorStep[] = [];
  if (waitsForItsTime(delivery)) steps.push("fire");
  const { status, kind } = delivery;
  if (status === "received" || status === "preparing" || status === "failed") steps.push("ready");
  if (kind === "delivery" && (status === "preparing" || status === "ready")) steps.push("out_for_delivery");
  if (kind === "pickup" && (status === "preparing" || status === "ready" || status === "received") && delivery.tabStatus !== "open") steps.push("delivered");
  if (status === "received" || status === "preparing" || status === "ready" || status === "failed") steps.push("cancelled");
  return steps;
}

/** The steps a rider makes on their own delivery. */
export function riderSteps(delivery: Pick<Delivery, "status">): Array<"out_for_delivery" | "delivered" | "failed"> {
  if (delivery.status === "ready" || delivery.status === "preparing") return ["out_for_delivery"];
  if (delivery.status === "out_for_delivery") return ["delivered", "failed"];
  return [];
}

// ---------------------------------------------------------------------------------------------
// The till's order form

export const DELIVERY_FORM_LIMITS = { name: 80, phone: 30, address: 500, landmark: 200, note: 500, scheduleDays: 14 } as const;

export interface DeliveryDraft {
  kind: DeliveryKind;
  customerId: string | null;
  name: string;
  phone: string;
  address: string;
  landmark: string;
  note: string;
  /** The delivery's own fee, as typed; empty: none. */
  fee: string;
  when: "asap" | "later";
  /** `datetime-local` text. */
  at: string;
}

export const EMPTY_DELIVERY_DRAFT: DeliveryDraft = { kind: "delivery", customerId: null, name: "", phone: "", address: "", landmark: "", note: "", fee: "", when: "asap", at: "" };

export type DeliveryProblem = "nameRequired" | "phoneRequired" | "addressRequired" | "tooLong" | "feeInvalid" | "timeRequired" | "timePast" | "timeFar";

export function deliveryProblems(draft: DeliveryDraft, now: number): Partial<Record<keyof DeliveryDraft, DeliveryProblem>> {
  const problems: Partial<Record<keyof DeliveryDraft, DeliveryProblem>> = {};
  if (!draft.name.trim() && !draft.customerId) problems.name = "nameRequired";
  else if (draft.name.trim().length > DELIVERY_FORM_LIMITS.name) problems.name = "tooLong";
  if (draft.kind === "delivery" && !draft.phone.trim()) problems.phone = "phoneRequired";
  else if (draft.phone.trim().length > DELIVERY_FORM_LIMITS.phone) problems.phone = "tooLong";
  if (draft.kind === "delivery" && !draft.address.trim()) problems.address = "addressRequired";
  else if (draft.address.trim().length > DELIVERY_FORM_LIMITS.address) problems.address = "tooLong";
  if (draft.landmark.trim().length > DELIVERY_FORM_LIMITS.landmark) problems.landmark = "tooLong";
  if (draft.note.trim().length > DELIVERY_FORM_LIMITS.note) problems.note = "tooLong";
  if (draft.kind === "delivery" && draft.fee.trim()) {
    const fee = Number(draft.fee);
    if (!Number.isFinite(fee) || fee < 0) problems.fee = "feeInvalid";
  }
  if (draft.when === "later") {
    const at = Date.parse(draft.at);
    if (!draft.at || Number.isNaN(at)) problems.at = "timeRequired";
    else if (at < now) problems.at = "timePast";
    else if (at > now + DELIVERY_FORM_LIMITS.scheduleDays * 86_400_000) problems.at = "timeFar";
  }
  return problems;
}

type CreateBody = ContractBody<typeof restaurantDeliveriesCreateContract>;

export function deliveryBody(draft: DeliveryDraft, place: { locationId: string; registerId: string | null }, clientRequestId: string, lines: CreateBody["lines"] = []): CreateBody {
  const fee = draft.kind === "delivery" && draft.fee.trim() ? Number(draft.fee) : null;
  return {
    locationId: place.locationId,
    registerId: place.registerId,
    kind: draft.kind,
    customerId: draft.customerId,
    name: draft.name.trim() || null,
    phone: draft.phone.trim() || null,
    address: draft.kind === "delivery" ? draft.address.trim() || null : null,
    landmark: draft.kind === "delivery" ? draft.landmark.trim() || null : null,
    note: draft.note.trim() || null,
    deliveryFee: fee,
    ...(draft.when === "later" && draft.at ? { scheduledFor: new Date(draft.at).toISOString() } : {}),
    lines,
    clientRequestId,
  };
}

// ---------------------------------------------------------------------------------------------
// The hand-in

export function heldByRider(deliveries: readonly Delivery[]): Array<{ riderId: string | null; riderName: string | null; deliveries: Delivery[]; byMethod: Array<{ method: string; amount: number }> }> {
  const out = new Map<string, { riderId: string | null; riderName: string | null; deliveries: Delivery[]; byMethod: Map<string, number> }>();
  for (const delivery of deliveries) {
    const key = delivery.riderId ?? "";
    const entry = out.get(key) ?? { riderId: delivery.riderId, riderName: delivery.riderName, deliveries: [], byMethod: new Map<string, number>() };
    entry.deliveries.push(delivery);
    const method = delivery.collectedMethod ?? "cash";
    entry.byMethod.set(method, Math.round(((entry.byMethod.get(method) ?? 0) + Number(delivery.collectedAmount ?? 0)) * 10_000) / 10_000);
    out.set(key, entry);
  }
  return [...out.values()].map((entry) => ({ ...entry, byMethod: [...entry.byMethod.entries()].map(([method, amount]) => ({ method, amount })) }));
}

// ---------------------------------------------------------------------------------------------
// The calls

const BASE = "/api/restaurant/deliveries";
const tillHeaders = (registerId: string | null) => (registerId ? { [TAB_REGISTER_HEADER]: registerId } : undefined);

export type HandInResult = { id: string; ok: true; saleId: string; number: string; amount: number; method: string; replayed: boolean } | { id: string; ok: false; code: string; message: string };

export const deliveryApi = {
  board: (locationId: string) => apiClient.get<{ deliveries: Delivery[] }>(BASE, { query: { locationId } }),
  mine: () => apiClient.get<{ deliveries: Delivery[]; holding: Array<{ method: string; amount: number; count: number }> }>(`${BASE}/mine`),
  riders: (locationId: string) => apiClient.get<{ riders: Rider[] }>(`${BASE}/riders`, { query: { locationId } }),
  lastAddress: (customerId: string) => apiClient.get<{ phone: string | null; address: string | null; landmark: string | null }>(`${BASE}/customers/${customerId}`),
  create: (body: CreateBody, registerId: string | null) => apiClient.post<{ delivery: Delivery; replayed: boolean }>(BASE, body, { headers: tillHeaders(registerId) }),
  assign: (id: string, version: number, riderId: string | null) => apiClient.post<{ delivery: Delivery }>(`${BASE}/${id}/rider`, { version, riderId }),
  move: (id: string, body: ContractBody<typeof restaurantDeliveriesMoveContract>) => apiClient.post<{ delivery: Delivery }>(`${BASE}/${id}/move`, body),
  fire: (id: string, registerId: string | null) => apiClient.post<{ delivery: Delivery; tickets: number }>(`${BASE}/${id}/fire`, undefined, { headers: tillHeaders(registerId) }),
  toHandIn: (locationId: string, registerId: string | null) => apiClient.get<{ deliveries: Delivery[] }>(`${BASE}/hand-in`, { query: { locationId }, headers: tillHeaders(registerId) }),
  handIn: (body: { registerId: string; registerSessionId?: string | null; ids: string[] }) => apiClient.post<{ results: HandInResult[] }>(`${BASE}/hand-in`, body, { headers: tillHeaders(body.registerId) }),
};
