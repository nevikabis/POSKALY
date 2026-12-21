import "server-only";

import { asc, eq, sql } from "drizzle-orm";
import { idOf } from "@/lib/accounting/books-db";
import { OBJECT_ID } from "@/lib/accounting/money-docs";
import { quantizeToCurrency } from "@/lib/intl/money";
import { db } from "@/lib/pg/client";
import { customerReceiptAllocations, customerReceipts } from "@/lib/pg/schema";

/**
 * The receipts that paid a sale, for its detail page. Apart from the receipt
 * service, which the sale modules import: this is what they read back.
 */
export async function receiptsForSale(saleId: string): Promise<Array<{ id: string; number: string; amount: number; status: "posted" | "reversed" }>> {
  if (!OBJECT_ID.test(saleId)) return [];
  const id = idOf(saleId);
  const rows = await db
    .select({
      id: customerReceipts._id,
      number: customerReceipts.number,
      status: customerReceipts.status,
      currency: customerReceipts.currency,
      amount: sql<number>`sum(${customerReceiptAllocations.amount})`.mapWith(Number),
    })
    .from(customerReceipts)
    .innerJoin(customerReceiptAllocations, eq(customerReceiptAllocations.receiptId, customerReceipts._id))
    .where(eq(customerReceiptAllocations.saleId, id))
    .groupBy(customerReceipts._id, customerReceipts.number, customerReceipts.status, customerReceipts.currency, customerReceipts.receivedAt)
    .orderBy(asc(customerReceipts.receivedAt));
  return rows.map((row) => ({ id: row.id, number: row.number, amount: quantizeToCurrency(row.amount, row.currency), status: row.status }));
}
