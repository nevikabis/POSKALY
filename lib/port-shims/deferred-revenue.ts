import type { Tx } from "@/lib/pg/transaction";

/**
 * BT port wave 6: posmic's deferred revenue (`packages/core/src/accounting/deferred-revenue.ts`) for memberships and
 * packages. Posify has no deferred revenue: a membership or package sale books its revenue at the sale, as any other
 * line. So no usage schedule opens and there is nothing to recognise later. The date helpers memberships use are the
 * real ones (`lib/accounting/deferred-revenue-schedule.ts`).
 */

export interface UsageScheduleInput {
  saleId: string;
  saleLineId: string;
  saleNumber: string;
  productId: string;
  productName: string;
  customerId: string | null;
  locationId: string;
  qty: number;
  amount: number;
  soldAt: Date;
  saleDay?: string;
  [key: string]: unknown;
}

/** No schedule: the sale already booked the revenue. */
export async function openUsageSchedule(_tx: Tx, _input: UsageScheduleInput): Promise<string | null> {
  return null;
}

/** Nothing deferred, so nothing to post. */
export async function postUsageRecognition(_options: { redemptionIds?: readonly string[]; limit?: number } = {}): Promise<{ posted: number; failed: number }> {
  return { posted: 0, failed: 0 };
}

/** Nothing deferred, so no remainder. */
export async function recogniseUsageRemainder(_packageId: string, _options: { now?: Date } = {}): Promise<number> {
  return 0;
}
