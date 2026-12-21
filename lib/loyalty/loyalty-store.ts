import "server-only";

import { eq } from "drizzle-orm";
import type { IdLike } from "@/lib/gift-cards/gift-card-store";
import { loyaltyTransactions } from "@/lib/pg/schema";
import type { Executor } from "@/lib/pg/transaction";

/**
 * The loyalty rows on PostgreSQL (lib/pg/schema/sales.ts
 * `loyalty_transactions`), in the shape the lean Mongo reads had: ids as
 * 24-character strings, a NULL column a field left out (so `planPoints ===
 * undefined` still tells a sale from before the earn plan).
 */

/**
 * `expire` (CRM 2 P30): a balance that ran out after months with no earn or
 * redeem; negative, never counted in the lifetime points (P9).
 */
export type LoyaltyTransactionKind = "earn" | "redeem" | "reverse" | "adjust" | "expire";

export interface LoyaltyTxRecord {
  _id: string;
  customerId: string;
  kind: LoyaltyTransactionKind;
  /** Signed, whole, never 0. */
  points: number;
  value: number;
  valuePerPoint: number;
  currency: string;
  basis?: number;
  basisLines?: Array<{ saleLineId: string; basis: number; percent?: number; points?: number }>;
  rate?: number;
  tier?: string;
  planPoints?: number;
  planNonEarning?: number;
  reverses?: "earn" | "redeem";
  saleId?: string;
  saleNumber?: string;
  returnId?: string;
  returnNumber?: string;
  locationId?: string;
  key: string;
  by?: string;
  byName?: string;
  reason?: string;
  balanceAfter?: number;
  at: Date;
  createdAt: Date;
}

export function toLoyaltyTxRecord(row: typeof loyaltyTransactions.$inferSelect): LoyaltyTxRecord {
  const out: Record<string, unknown> = {};
  for (const [field, value] of Object.entries(row)) if (value !== null) out[field] = value;
  return out as unknown as LoyaltyTxRecord;
}

export async function findLoyaltyTxByKey(key: string, executor: Executor): Promise<LoyaltyTxRecord | null> {
  const [row] = await executor.select().from(loyaltyTransactions).where(eq(loyaltyTransactions.key, key)).limit(1);
  return row ? toLoyaltyTxRecord(row) : null;
}

// ---------------------------------------------------------------------------
// What the loyalty hooks and tender read of a sale: lib/sales's record as it
// hands it over, ids read through String().
// ---------------------------------------------------------------------------

export interface LoyaltySaleRef {
  _id: IdLike;
  number: string;
  locationId: IdLike;
}

export interface LoyaltySaleLine {
  _id: IdLike;
  productId: IdLike;
  kind: string;
  qty: number;
  amount: number;
  saleDiscount?: number;
  tax?: { taxable: number } | null;
  returnedQty: number;
}

export interface LoyaltySale extends LoyaltySaleRef {
  customerId?: IdLike | null;
  currency: string;
  total: number;
  due?: number;
  returnedTotal?: number;
  soldAt?: Date | string;
  lines: LoyaltySaleLine[];
  tenders: Array<{ method: string; amount: number; kind?: string }>;
}

export interface LoyaltyReturnRef {
  _id: IdLike;
  number: string;
}
