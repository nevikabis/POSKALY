import "server-only";

import { and, eq, sql } from "drizzle-orm";
import { ConflictError } from "@/lib/api/errors";
import { customerReceiptAllocations, customerReceipts, customerWriteOffLines, customerWriteOffs } from "@/lib/pg/schema";
import { receiptsForSale } from "@/lib/receivables/sale-receipts";
import { registerSaleDetailExtra } from "@/lib/sales/sale-detail-extras";
import { registerSaleHooks } from "@/lib/sales/sale-hooks";

/**
 * Customer receipts on the sale's lifecycle (T1's lib/sales/sale-hooks.ts).
 *
 * A void strikes a sale out as if it never happened and takes only its
 * remaining due off the customer's account: money a receipt already paid
 * toward it would be left with nowhere to go (the receivable below zero, the
 * customer's cache at zero). So a sale with a receipt on it is not voided:
 * reverse the receipt first, or take the goods back as a return (which
 * refunds what was paid). Checked inside the void's transaction: a receipt
 * paying the same sale at the same moment writes the same sale row, so the
 * two conflict, one is run again after the other committed, and it sees it
 * (a receipt never pays a voided sale: T1's `applyDuePayment` refuses one).
 */
registerSaleHooks({
  name: "customer-receipts",
  onVoid: {
    async inTransaction({ sale, tx }) {
      const [receipt] = await tx
        .select({ number: customerReceipts.number })
        .from(customerReceipts)
        .where(
          and(
            eq(customerReceipts.status, "posted"),
            sql`exists (select 1 from ${customerReceiptAllocations} where ${customerReceiptAllocations.receiptId} = ${customerReceipts._id} and ${customerReceiptAllocations.saleId} = ${sale._id})`,
          ),
        )
        .limit(1);
      if (receipt) {
        throw new ConflictError(`${sale.number} was paid by receipt ${receipt.number}: reverse that receipt first, or take the goods back as a return`);
      }
      // Money review gap 1: what was written off its due sits in the books against its receivable, as a receipt does.
      const [writtenOff] = await tx
        .select({ id: customerWriteOffs._id })
        .from(customerWriteOffs)
        .innerJoin(customerWriteOffLines, eq(customerWriteOffLines.writeOffId, customerWriteOffs._id))
        .where(and(eq(customerWriteOffLines.saleId, sale._id), eq(customerWriteOffs.status, "posted")))
        .limit(1);
      if (writtenOff) {
        throw new ConflictError(`Part of what ${sale.number} owed was written off: undo that write-off first, or take the goods back as a return`);
      }
    },
  },
});

/** The receipts that paid a sale (and any reversed since), for its detail page (`extras.receipts`). */
registerSaleDetailExtra("receipts", async (sale) => {
  if (!sale.customerId) return null;
  const receipts = await receiptsForSale(String(sale._id));
  return receipts.length > 0 ? receipts : null;
});
