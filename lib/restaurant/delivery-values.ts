/**
 * CG-35 (D-469): delivery orders and orders taken for later, their vocabularies, limits and moves. Client-safe: the till's
 * delivery form, the Deliveries board and the rider's page read them; the database's CHECKs hold the same lists
 * (lib/pg/schema/restaurant.ts `RST_DELIVERY_*`).
 */

/** An order fulfilled off the floor: delivered to the customer, or collected by them (a pickup taken ahead). */
export const DELIVERY_KINDS = ["delivery", "pickup"] as const;
export type DeliveryKind = (typeof DELIVERY_KINDS)[number];

/**
 * Where it stands: taken (`received`, a scheduled one waits there for its time), in the kitchen (`preparing`, set when its
 * items are sent), `ready`, on its way (`out_for_delivery`, with its rider), `delivered` (a pickup: collected), `failed`
 * (with the reason; tried again it is ready once more), or `cancelled`.
 */
export const DELIVERY_STATUSES = ["received", "preparing", "ready", "out_for_delivery", "delivered", "failed", "cancelled"] as const;
export type DeliveryStatus = (typeof DELIVERY_STATUSES)[number];

/** The statuses still in hand: the board's columns and a rider's list. */
export const ACTIVE_DELIVERY_STATUSES = ["received", "preparing", "ready", "out_for_delivery"] as const satisfies readonly DeliveryStatus[];

/** The moves a person makes (`preparing` is the send's, never a person's). */
export const DELIVERY_MOVES: Readonly<Record<DeliveryKind, Readonly<Record<DeliveryStatus, readonly DeliveryStatus[]>>>> = {
  delivery: {
    received: ["ready", "out_for_delivery", "cancelled"],
    preparing: ["ready", "out_for_delivery", "cancelled"],
    ready: ["out_for_delivery", "cancelled"],
    out_for_delivery: ["delivered", "failed"],
    failed: ["ready", "cancelled"],
    delivered: [],
    cancelled: [],
  },
  pickup: {
    received: ["ready", "delivered", "cancelled"],
    preparing: ["ready", "delivered", "cancelled"],
    ready: ["delivered", "cancelled"],
    out_for_delivery: [],
    failed: [],
    delivered: [],
    cancelled: [],
  },
};

export const DELIVERY_LIMITS = {
  name: 80,
  phone: 30,
  address: 500,
  landmark: 200,
  note: 500,
  reason: 300,
  /** How far ahead an order may be taken for. */
  scheduleDays: 14,
  /** A branch's lead time: minutes before the time an order for later goes to the kitchen. */
  prepMinutes: { min: 0, max: 240, fallback: 20 },
} as const;

export function isDeliveryKind(value: unknown): value is DeliveryKind {
  return typeof value === "string" && (DELIVERY_KINDS as readonly string[]).includes(value);
}

export function isDeliveryStatus(value: unknown): value is DeliveryStatus {
  return typeof value === "string" && (DELIVERY_STATUSES as readonly string[]).includes(value);
}

export function mayMoveDelivery(kind: DeliveryKind, from: DeliveryStatus, to: DeliveryStatus): boolean {
  return DELIVERY_MOVES[kind][from].includes(to);
}

/** Still in hand (not delivered, failed or cancelled). */
export function isActiveDelivery(status: DeliveryStatus): boolean {
  return (ACTIVE_DELIVERY_STATUSES as readonly string[]).includes(status);
}

/** An order for later whose items have not gone to the kitchen yet (they wait, held, for `fireAt`). */
export function waitsForItsTime(order: { fireAt: Date | string | null; firedAt: Date | string | null; status: DeliveryStatus }): boolean {
  return order.fireAt !== null && order.firedAt === null && order.status === "received";
}

/** When an order for later goes to the kitchen: its time less the branch's lead time. */
export function fireTimeOf(scheduledFor: Date, prepMinutes: number): Date {
  return new Date(scheduledFor.getTime() - Math.max(0, prepMinutes) * 60_000);
}
