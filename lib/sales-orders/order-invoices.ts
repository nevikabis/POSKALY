import { and, eq, inArray, isNull } from "drizzle-orm";
import { ConflictError, NotFoundError, ValidationError } from "@/lib/api/errors";
import { audit } from "@/lib/audit";
import { createSale, type CreateSaleInput, type CreateSaleLineInput, type SaleActor } from "@/lib/sales/create-sale";
import { plannedChargeLinesForInvoice } from "@/lib/invoice-charges/order-invoice-charges"; // BT HF (D-761)
import { getDb } from "@/lib/pg/client";
import { deliveries, deliveryLines, salesOrderLines, salesOrders, sales } from "@/lib/pg/schema";
import { withTransaction } from "@/lib/pg/transaction";
import { assertOrderAction, invoiceGroups, roundQty } from "./order-rules";
import { lockOrder, orderFactsOf, orderLinesOf } from "./order-store";
import { assertScope, historyEvent, requireId, type SalesOrderActor, type SalesOrderLineRow } from "./order-support";

/**
 * CG3 W3-T9 (G6.2; COM-SO3 "Create invoice"): invoices of a sales order are credit sales made from its deliveries.
 *
 * - The stock already left with each delivery, so the sale is created with `stockMode: "already_moved"`: no second
 *   movement. Prices are the order's frozen prices (the quoted-conversion path of `createSale`, which does not ask the
 *   cashier for price rights again).
 * - Invoice per delivery: one sale for each delivery asked for (default: every delivery that left and has none).
 *   Invoice at the end: one sale for all of them, once the order is delivered or closed.
 * - Each sale's key is `so_<first delivery id>`, so a retry finds the sale and attaches it again, never twice.
 */

export type SalesOrderInvoiceActor = SalesOrderActor & SaleActor;

export interface InvoiceInput {
  /** Only these deliveries (per-delivery orders); default every one that left and has no invoice. */
  deliveryIds?: readonly string[];
}

/** One order line's units on an invoice, with its price scaled to those units. */
function saleLineOf(line: SalesOrderLineRow, qty: number): CreateSaleLineInput {
  const discount = line.lineDiscount as { type?: string; value?: number } | null;
  const kind: "percent" | "amount" | null = discount?.type === "percent" || discount?.type === "amount" ? discount.type : null;
  const lineDiscount =
    discount && kind && typeof discount.value === "number"
      ? { type: kind, value: kind === "amount" ? Math.round(((discount.value * qty) / line.qty) * 10_000) / 10_000 : discount.value }
      : null;
  return { productId: line.productId, variantId: line.variantId, qty, price: line.unitPrice, ...(lineDiscount ? { lineDiscount } : {}) };
}

export async function invoiceSalesOrder(orderId: string, input: InvoiceInput, actor: SalesOrderInvoiceActor): Promise<{ invoices: Array<{ saleId: string; number: string; total: number; deliveryIds: string[]; replayed: boolean }> }> {
  const id = requireId(orderId, "Sales order");
  const db = getDb();
  const [order] = await db.select().from(salesOrders).where(eq(salesOrders._id, id)).limit(1);
  if (!order) throw new NotFoundError("Sales order");
  assertScope(order.locationId, actor);
  assertOrderAction("createInvoice", await orderFactsOf(order, db));

  const candidates = await db
    .select()
    .from(deliveries)
    .where(and(eq(deliveries.orderId, id), inArray(deliveries.status, ["on_the_way", "delivered"]), isNull(deliveries.invoiceSaleId)));
  const chosen = order.invoiceMode === "per_delivery" && input.deliveryIds?.length ? candidates.filter((delivery) => input.deliveryIds!.includes(delivery._id)) : candidates;
  if (order.invoiceMode === "per_delivery" && input.deliveryIds?.length && chosen.length !== new Set(input.deliveryIds).size) {
    throw new ValidationError({ deliveryIds: ["A delivery is not on this order, has not left, or is already invoiced"] });
  }
  if (order.invoiceMode === "at_end" && order.status !== "delivered" && order.status !== "closed") {
    throw new ConflictError("This order is invoiced at the end: deliver everything or close it first");
  }
  if (chosen.length === 0) throw new ConflictError("Nothing is waiting to be invoiced");

  const lines = await orderLinesOf(id, db);
  const lineById = new Map(lines.map((line) => [line._id, line]));
  const invoices: Array<{ saleId: string; number: string; total: number; deliveryIds: string[]; replayed: boolean }> = [];

  for (const group of invoiceGroups(order.invoiceMode, chosen.map((delivery) => delivery._id))) {
    const rows = await db.select().from(deliveryLines).where(inArray(deliveryLines.deliveryId, group));
    const perLine = new Map<string, number>();
    for (const row of rows) perLine.set(row.orderLineId, roundQty((perLine.get(row.orderLineId) ?? 0) + row.qty));

    // BT HF (D-761): the order's planned charges, all on its first invoice, once (a retry sends the same lines).
    const chargeLines = await plannedChargeLinesForInvoice(id, `so_${group[0]}`, db);
    const request: CreateSaleInput = {
      channel: "backoffice",
      locationId: order.locationId,
      customerId: order.customerId,
      lines: [...[...perLine].map(([lineId, qty]) => saleLineOf(lineById.get(lineId)!, qty)), ...chargeLines],
      tenders: [],
      onCredit: true,
      salespersonId: order.accountRepId,
      note: [order.number, order.customerPo ? `PO ${order.customerPo}` : null].filter(Boolean).join(" · "),
      clientRequestId: `so_${group[0]}`,
    };
    // BT port: the order's frozen prices (and the charges') are trusted as a quotation's, by line index; the stock left with the deliveries.
    const made = await createSale(request, actor, { stockAlreadyMoved: true, trustedPrices: new Map(request.lines.map((line, index) => [index, Number(line.price ?? 0)])) });

    await withTransaction("salesOrder.invoice.attach", async (tx) => {
      const locked = await lockOrder(tx, id, actor);
      const now = new Date();
      // The deliveries' own invoice mark is the guard: a retry or a second caller that finds them marked counts nothing twice.
      const marked = await tx
        .update(deliveries)
        .set({ invoiceSaleId: made.sale._id, updatedAt: now })
        .where(and(inArray(deliveries._id, group), isNull(deliveries.invoiceSaleId)))
        .returning({ id: deliveries._id });
      if (marked.length === 0) return;
      for (const [lineId, qty] of perLine) {
        const [stored] = await tx.select({ qtyInvoiced: salesOrderLines.qtyInvoiced }).from(salesOrderLines).where(eq(salesOrderLines._id, lineId)).limit(1).for("update");
        await tx.update(salesOrderLines).set({ qtyInvoiced: roundQty((stored?.qtyInvoiced ?? 0) + qty), updatedAt: now }).where(eq(salesOrderLines._id, lineId));
      }
      if (order.customerPo) await tx.update(sales).set({ customerPo: order.customerPo } as never).where(eq(sales._id, made.sale._id));
      await tx.update(salesOrders).set({ events: [...locked.events, historyEvent("invoiced", actor, { sale: made.sale.number, deliveries: group.length })], updatedAt: now }).where(eq(salesOrders._id, id));
      await audit(actor.audit, { action: "UPDATE", resource: "salesOrder" as never, resourceId: id, resourceName: order.number, changes: { after: { saleId: made.sale._id }, summary: `Invoice ${made.sale.number} made from ${order.number}` } }, { tx });
    });
    invoices.push({ saleId: made.sale._id, number: made.sale.number, total: made.sale.total, deliveryIds: group, replayed: made.replayed });
  }
  return { invoices };
}
