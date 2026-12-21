import type { useB2bText } from "../b2b-text";
import type { OrderRowWire } from "./b2b-wire";

/** The `sales_order` status words of the company's pages (COM.md status map). */
export function orderWords(bt: ReturnType<typeof useB2bText>): Record<OrderRowWire["status"], string> {
  return {
    draft: bt("orderStatus.draft", "Draft"),
    confirmed: bt("orderStatus.confirmed", "Confirmed"),
    partly_delivered: bt("orderStatus.partlyDelivered", "Partly delivered"),
    delivered: bt("orderStatus.delivered", "Delivered"),
    closed: bt("orderStatus.closed", "Closed"),
    cancelled: bt("orderStatus.cancelled", "Cancelled"),
  };
}
