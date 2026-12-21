import "server-only";

import { nextSequence } from "@/lib/pg/counters";
import type { Tx } from "@/lib/pg/transaction";

export const KIOSK_TICKET_BLOCK_SIZE = 999;

/** A, B, … Z, AA …; the first 999 tickets of each branch business day are A-001 to A-999. */
export function kioskTicketSeries(sequence: number): string {
  let value = Math.max(1, Math.trunc(sequence));
  value = Math.floor((value - 1) / KIOSK_TICKET_BLOCK_SIZE) + 1;
  let letters = "";
  while (value > 0) {
    value -= 1;
    letters = String.fromCharCode(65 + (value % 26)) + letters;
    value = Math.floor(value / 26);
  }
  return letters;
}

export function formatKioskTicket(sequence: number): string {
  const normalized = Math.max(1, Math.trunc(sequence));
  const withinSeries = ((normalized - 1) % KIOSK_TICKET_BLOCK_SIZE) + 1;
  return `${kioskTicketSeries(normalized)}-${String(withinSeries).padStart(3, "0")}`;
}

export function kioskTicketCounterKey(locationId: string, businessDate: string): string {
  return `kiosk-ticket:${locationId}:${businessDate}`;
}

/**
 * An atomic counter per branch and saved business date. Passing the order
 * transaction keeps a failed order from consuming a customer ticket.
 */
export async function nextKioskTicket(input: {
  locationId: string;
  businessDate: string;
  tx?: Tx | null;
}): Promise<string> {
  const sequence = await nextSequence(kioskTicketCounterKey(input.locationId, input.businessDate), { tx: input.tx });
  return formatKioskTicket(sequence);
}
