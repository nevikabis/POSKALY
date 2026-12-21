import { and, asc, eq, inArray, ne } from "drizzle-orm";
import { db } from "@/lib/pg/client";
import { deliveries, invoiceCharges, sales } from "@/lib/pg/schema";
import type { Executor } from "@/lib/pg/transaction";
import { chargeLineOf, type ChargeCode } from "./charge-rules";
import { chargeProductId } from "./charge-products";

/**
 * BT HF (D-761; 08-hardware.md "Transport, loading, cutting charges"): a sales order's planned charges go into its invoice
 * by themselves.
 *
 * - All of them on the order's first invoice: the invoice whose sale is the first of the order's to carry charges. Its
 *   lines are the order's lines plus one custom line per active planned charge (`charge: { code }`), priced, taxed and
 *   rounded by the sale writer as any custom line (the invoice's own tax rules), recorded in the charge ledger by the sale
 *   writer's hook (sale-extras.ts), so the report reads them by code.
 * - Once: an invoice of the order (its key `so_<first delivery id>`, order-invoices.ts) other than this one that already
 *   carries a charge means they were billed; this invoice adds none. A retry of the same invoice asks with the same key,
 *   so it sends the same lines and the sale writer replays the sale, never twice.
 * - After that the order takes no new planned charge (invoice-charges.ts `addPlannedCharge`): one typed then would never be billed.
 */

export interface OrderChargeLine {
  /** BT port: the charge code's system product (charge-products.ts). */
  productId: string;
  label: string;
  qty: 1;
  price: number;
  note: string | null;
  charge: { code: ChargeCode };
}

const invoiceKeyOf = (deliveryId: string) => `so_${deliveryId}`;

/** Whether an invoice of the order, other than the one `exceptKey` names, already carries a charge. */
export async function orderChargesBilled(orderId: string, exceptKey: string | null = null, executor: Executor = db): Promise<boolean> {
  const rows = await executor.select({ id: deliveries._id }).from(deliveries).where(eq(deliveries.orderId, orderId));
  const keys = rows.map((row) => invoiceKeyOf(String(row.id))).filter((key) => key !== exceptKey);
  if (keys.length === 0) return false;
  const [hit] = await executor
    .select({ id: invoiceCharges._id })
    .from(invoiceCharges)
    .innerJoin(sales, eq(sales._id, invoiceCharges.docId))
    .where(and(eq(invoiceCharges.docKind, "sale"), inArray(sales.clientRequestId, keys), ne(invoiceCharges.status, "void")))
    .limit(1);
  return Boolean(hit);
}

/** The custom lines the invoice keyed `invoiceKey` adds for the order's planned charges (none once an earlier invoice took them). */
export async function plannedChargeLinesForInvoice(orderId: string, invoiceKey: string, executor: Executor = db): Promise<OrderChargeLine[]> {
  const planned = await executor
    .select({ code: invoiceCharges.code, label: invoiceCharges.label, amount: invoiceCharges.amount, note: invoiceCharges.note })
    .from(invoiceCharges)
    .where(and(eq(invoiceCharges.docKind, "sales_order"), eq(invoiceCharges.docId, orderId), eq(invoiceCharges.status, "active")))
    .orderBy(asc(invoiceCharges.createdAt), asc(invoiceCharges._id));
  if (planned.length === 0) return [];
  if (await orderChargesBilled(orderId, invoiceKey, executor)) return [];
  const out: OrderChargeLine[] = [];
  for (const row of planned.filter((entry) => Number(entry.amount) > 0)) {
    const line = chargeLineOf({ code: row.code, amount: Number(row.amount), label: row.label });
    out.push({ productId: await chargeProductId(row.code), label: line.label, qty: 1, price: line.price, note: row.note ?? line.label, charge: { code: row.code } });
  }
  return out;
}
