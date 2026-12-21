import "server-only";

import { and, eq, inArray } from "drizzle-orm";
import { expiryAfterDays, resolveTimeZone } from "@/lib/dates/business-time";
import { storeCreditExpiryDaysOf } from "@/lib/settings/sections/tenders";
import { getSettingsLean } from "@/lib/settings/settings-store";
import type { InTx } from "@/lib/parties/party-store";
import { getDb } from "@/lib/pg/client";
import { storeCreditTransactions } from "@/lib/pg/schema";
import type { Executor } from "@/lib/pg/transaction";
import { refundToStoreCredit } from "@/lib/store-credit/refund-to-credit";
import type { StoreCreditActor, StoreCreditRow } from "@/lib/store-credit/store-credit";

/**
 * Store credit at the till (L1, PLAN §4.3-ক): main-app F4's tender logic,
 * re-homed on the Customer's lots (M3's lib/store-credit/store-credit.ts).
 *
 * - The `store_credit` tender (lib/store-credit/tender.ts) holds the credit
 *   and settles the hold inside the sale's transaction.
 * - A till return refunded to store credit gets the business's default
 *   expiry (Settings → Payments, `tenders.storeCreditExpiryDays`, read by
 *   `storeCreditExpiryDaysOf`; owner 2026-10-11, moved from Loyalty by G16):
 *   `issueStoreCreditForReturn`, which T1's `returnSale` calls.
 */

/** What these read of the settings, by shape (lib/settings/settings-store.ts). */
export interface StoreCreditSettingsSource {
  tenders?: unknown;
  loyalty?: unknown;
  general?: { timezone?: string | null } | null;
}

/** A record's id: a string, or a value that writes one with `toHexString()`. */
type IdLike = string | { toHexString(): string };

/** The store credit expiry in force, in days (0 = never). */
export async function readStoreCreditExpiryDays(settings?: StoreCreditSettingsSource): Promise<number> {
  return storeCreditExpiryDaysOf(settings ?? (await getSettingsLean()));
}

/**
 * When credit given on a return now lapses, or null for never: the end of the
 * Nth business calendar day after today, in the business's time zone (G16).
 * "30 days" given at 21:00 is good through the 30th day, not until 21:00 on
 * it, and the same at every till whatever the server's zone.
 */
export async function storeCreditExpiryForReturn(now = new Date(), settings?: StoreCreditSettingsSource): Promise<Date | null> {
  const data = settings ?? (await getSettingsLean());
  const days = storeCreditExpiryDaysOf(data);
  return days > 0 ? expiryAfterDays(now, days, resolveTimeZone(data.general?.timezone)) : null;
}

/** The refund-to-store-credit of a till return, with the default expiry. Idempotent on the key. */
export async function issueStoreCreditForReturn(
  params: {
    customerId: IdLike;
    amount: number;
    saleId: IdLike;
    returnId: IdLike;
    locationId?: IdLike | null;
    reason: string;
    actor?: StoreCreditActor | null;
    idempotencyKey: string;
    currency: string;
    now?: Date;
  } & InTx,
): Promise<StoreCreditRow> {
  const expiresAt = await storeCreditExpiryForReturn(params.now ?? new Date());
  // accounting: store_credit_issue (M3's marker in issueStoreCredit: Dr sales_returns side / Cr store_credit_payable)
  // G1: the return's journal carries it (refund to store credit): posts nothing by itself.
  return refundToStoreCredit({
    customerId: params.customerId,
    amount: params.amount,
    saleId: params.saleId,
    returnId: params.returnId,
    locationId: params.locationId ?? null,
    expiresAt,
    reason: params.reason,
    actor: params.actor,
    idempotencyKey: params.idempotencyKey,
    currency: params.currency,
    tx: params.tx,
  });
}

/**
 * When the credit a voided sale spent should lapse once given back: the
 * latest expiry of the lots it was taken from while that is still ahead,
 * else the return default — credit that never expired comes back that way.
 *
 * `tx` reads inside the caller's transaction.
 */
export async function restoredCreditExpiry(holdKey: string, tx?: Executor | null, now = new Date()): Promise<Date | null> {
  const executor = tx ?? getDb();
  const [spend] = await executor
    .select({ lots: storeCreditTransactions.lots })
    .from(storeCreditTransactions)
    .where(and(eq(storeCreditTransactions.idempotencyKey, holdKey), eq(storeCreditTransactions.type, "redeem")))
    .limit(1);
  const lotIds = (spend?.lots ?? []).map((lot) => lot.lotId);
  if (lotIds.length === 0) return null;
  const lots = await executor
    .select({ expiresAt: storeCreditTransactions.expiresAt })
    .from(storeCreditTransactions)
    .where(inArray(storeCreditTransactions._id, lotIds));
  if (lots.some((lot) => !lot.expiresAt)) return null;
  const latest = Math.max(...lots.map((lot) => new Date(lot.expiresAt!).getTime()));
  return latest > now.getTime() ? new Date(latest) : storeCreditExpiryForReturn(now);
}
