import type { useB2bText } from "../b2b-text";

/** The `sales_delivery` words of the company's order page (COM.md status map). */
export function DELIVERY_STATUS_WORDS(bt: ReturnType<typeof useB2bText>): Record<"ready" | "on_the_way" | "delivered" | "cancelled", string> {
  return {
    ready: bt("deliveryStatus.ready", "Ready"),
    on_the_way: bt("deliveryStatus.onTheWay", "On the way"),
    delivered: bt("deliveryStatus.delivered", "Delivered"),
    cancelled: bt("deliveryStatus.cancelled", "Cancelled"),
  };
}
