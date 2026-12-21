import { and, desc, eq, isNotNull } from "drizzle-orm";
import { getDb } from "@/lib/pg/client";
import { installmentContracts, installmentPayments, sales } from "@/lib/pg/schema";
import { withTransaction } from "@/lib/pg/transaction";
import { holdContractGoods } from "./contract-store";
import { lockContract } from "./installment-support";

/**
 * BT E (D-775): the contract's one down payment, answered as a replay. A down payment sent again under another request
 * key (a double tap, a retry after a timeout) used to reach the plain `Error` after the sale's own replay — the HTTP 500
 * of `POST /installments/contracts/:id/down-payment`. Now the second request answers the first one's payment and sale.
 */
export interface DownPaymentReplay {
  paymentId: string;
  number: string;
  amount: number;
  replayed: true;
  status: (typeof installmentContracts.$inferSelect)["status"];
  balance: number;
  paidOff: boolean;
  allocation: (typeof installmentPayments.$inferSelect)["allocation"];
  saleId: string;
  saleNumber: string;
}

export async function downPaymentReplay(contractId: string): Promise<DownPaymentReplay | null> {
  const db = getDb();
  const [row] = await db
    .select()
    .from(installmentPayments)
    .where(and(eq(installmentPayments.contractId, contractId), eq(installmentPayments.kind, "down_payment"), isNotNull(installmentPayments.saleId)))
    .orderBy(desc(installmentPayments._id))
    .limit(1);
  if (!row || !row.saleId) return null;
  const [[contract], [sale]] = await Promise.all([
    db.select().from(installmentContracts).where(eq(installmentContracts._id, contractId)).limit(1),
    db.select({ number: sales.number }).from(sales).where(eq(sales._id, row.saleId)).limit(1),
  ]);
  // A voided sale cancels its contract: its old down payment is no answer for a new one.
  if (!contract || contract.status === "cancelled") return null;
  return {
    paymentId: row._id,
    number: row.number,
    amount: row.amount,
    replayed: true,
    status: contract.status,
    balance: contract.balance,
    paidOff: contract.status === "paid",
    allocation: row.allocation,
    saleId: row.saleId,
    saleNumber: sale?.number ?? "",
  };
}

/** The sale was refused: hold the goods again, but only while the contract still waits for its deposit (a racing request may have activated it). */
export async function reholdIfStillWaiting(contractId: string): Promise<void> {
  await withTransaction("installments.contract.rehold", async (tx) => {
    const locked = await lockContract(tx, contractId);
    if (locked.status !== "awaiting_deposit") return;
    await holdContractGoods(tx, locked);
  });
}
