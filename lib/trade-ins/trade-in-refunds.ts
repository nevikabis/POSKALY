import { eq } from "drizzle-orm";
import { saleReturns } from "@/lib/pg/schema";
import { getDb } from "@/lib/pg/client";
import type { Executor } from "@/lib/pg/transaction";
import { readSale } from "../sales/sale-record";

/** An exchange funded by a trade-in stays noncash if the replacement is returned too. */
export async function noncashTradeInTenders(
  sale: { tenders: ReadonlyArray<{ method: string; meta?: Record<string, unknown> | null }> },
  executor: Executor = getDb(),
  visited = new Set<string>(),
): Promise<Set<number>> {
  const noncash = new Set<number>();
  for (const [index, tender] of sale.tenders.entries()) {
    if (tender.method === "trade_in") {
      noncash.add(index);
      continue;
    }
    const returnId = tender.method === "manual" ? tender.meta?.exchangeReturnId : null;
    if (typeof returnId !== "string" || visited.has(returnId)) continue;
    const [previous] = await executor.select({ saleId: saleReturns.saleId }).from(saleReturns).where(eq(saleReturns._id, returnId)).limit(1);
    const original = previous ? await readSale(previous.saleId, executor) : null;
    if (original && (await noncashTradeInTenders(original, executor, new Set([...visited, returnId]))).size > 0) noncash.add(index);
  }
  return noncash;
}
