import "server-only";

import type { KitchenTicketView } from "./kitchen";
import type { DeliveryView } from "./deliveries";

/**
 * rst-t4 (posmic restaurant-delivery routes.ts): a delivery on the wire: dates as ISO strings, amounts as numbers.
 */
const iso = (value: Date | null): string | null => (value ? value.toISOString() : null);

export function deliveryWire(delivery: DeliveryView) {
  return {
    ...delivery,
    scheduledFor: iso(delivery.scheduledFor),
    fireAt: iso(delivery.fireAt),
    firedAt: iso(delivery.firedAt),
    assignedAt: iso(delivery.assignedAt),
    receivedAt: delivery.receivedAt.toISOString(),
    readyAt: iso(delivery.readyAt),
    outAt: iso(delivery.outAt),
    deliveredAt: iso(delivery.deliveredAt),
    failedAt: iso(delivery.failedAt),
    cancelledAt: iso(delivery.cancelledAt),
    handedInAt: iso(delivery.handedInAt),
  };
}

export type DeliveryWire = ReturnType<typeof deliveryWire>;

export function ticketCount(tickets: readonly KitchenTicketView[]): number {
  return tickets.length;
}
