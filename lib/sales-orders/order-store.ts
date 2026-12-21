import { assertNotCateringQuotation } from "@/lib/catering/events/event-terms"; // Catering port (posmic BT C1, D-805)
import { and, asc, eq, inArray, sql } from "drizzle-orm";
import { ConflictError, NotFoundError, ValidationError } from "@/lib/api/errors";
import { audit } from "@/lib/audit";
import { perBaseUnit } from "@/lib/till-core/pack-units"; // BT Wholesale QA (posmic D-804)
import { changedSinceReadError } from "@/lib/catalog/edit-version";
import { hasPermission } from "@/lib/access/permissions";
import { businessDay, resolveTimeZone } from "@/lib/dates/business-time";
import { isValidId } from "@/lib/ids";
import { nextDocumentNumberFor } from "@/lib/settings/document-numbers";
import { getSettingsLean } from "@/lib/settings/settings-store";
import { quoteSaleTotal, type SaleQuoteLine } from "./order-quote";
import { assertQuotationAction } from "@/lib/sales/quotations/quotation-rules";
import { getDb } from "@/lib/pg/client";
import {
  CUSTOMER_PO_MAX,
  MAX_SALES_ORDER_LINES,
  SALES_ORDER_INVOICE_MODES,
  customers,
  deliveries,
  deliveryLines,
  locations,
  productVariants,
  products,
  quotationLines,
  quotations,
  salesOrderLines,
  salesOrders,
  users as staff,
  type SalesOrderInvoiceMode,
} from "@/lib/pg/schema";
import { withTransaction, type Executor, type Tx } from "@/lib/pg/transaction";
import { assertOrderAction, overCreditBy, statusAfterDispatch, type OrderAction, type OrderFacts } from "./order-rules";
import { releaseOrderReservation, syncOrderReservation } from "./order-stock";
import { assertDocumentFloor } from "@/lib/price-policy/price-floors"; // posify-cloud (BT A shared, D-774)
import { assertDocumentMoq } from "@/lib/wholesale/moq/moq-enforce"; // posify-cloud (BT W1, D-763)

import { assertCreditHold } from "@/lib/wholesale/credit/credit-hold"; // posify-cloud (BT W2 Wholesale, D-764)
import {
  assertScope,
  cleanDay,
  cleanText,
  emitSalesOrderUpdated,
  historyEvent,
  requireId,
  type SalesOrderActor,
  type SalesOrderLineRow,
  type SalesOrderRow,
} from "./order-support";

/**
 * CG3 W3-T9 (G6.2, G6.3, G6.9; COM-SO1 to SO3): sales orders: taken at the customer's prices, held against stock,
 * delivered in parts (delivery-store.ts) and invoiced per delivery or at the end (order-invoices.ts).
 *
 * Priced the way a quotation is (`quoteSaleTotal`: price lists, contracts, tax, discounts), and the lines freeze what the
 * server worked out. Stock is never moved here: only a delivery that leaves moves it, through the single writer. A
 * draft holds nothing; a confirmed order that reserves holds what the branch can promise (order-stock.ts).
 */

export interface SalesOrderLineInput {
  productId: string;
  variantId?: string | null;
  /**
   * BT Wholesale QA (posmic D-804): ordered in this pack of the item (a carton of 24): `qty` counts packs and a typed `price` is
   * one pack's. Priced as the till prices a pack; the line is kept in the base unit (qty × factor, the price ÷ factor), so
   * deliveries, reservations, the minimum order and invoices read it as before.
   */
  packUnitId?: string | null;
  qty: number;
  /** A changed price (needs the quotation form's price-override right); null: the price lists' and shelf price. */
  price?: number | null;
  lineDiscount?: { type: "percent" | "amount"; value: number } | null;
}

export interface SalesOrderInput {
  locationId: string;
  shipFromLocationId?: string | null;
  customerId: string;
  contactId?: string | null;
  customerPo?: string | null;
  deliveryAddress?: string | null;
  promisedOn?: string | null;
  invoiceMode?: SalesOrderInvoiceMode;
  reserveStock?: boolean;
  accountRepId?: string | null;
  note?: string | null;
  internalNote?: string | null;
  lines: readonly SalesOrderLineInput[];
  requestKey?: string | null;
  /** The `version` read: a write since answers 412. */
  version?: number | null;
}

export interface QuotationOrderInput {
  shipFromLocationId?: string | null;
  customerPo?: string | null;
  deliveryAddress?: string | null;
  promisedOn?: string | null;
  invoiceMode?: SalesOrderInvoiceMode;
  reserveStock?: boolean;
  contactId?: string | null;
  requestKey?: string | null;
}

/**
 * BT Wholesale QA (posmic D-804): the lines as the order keeps them, in the base unit: a line ordered in a pack becomes packs ×
 * factor at a typed price ÷ factor, its pack dropped (the quote has priced it per pack already).
 */
function inBaseUnits(lines: readonly SaleQuoteLine[], quote: { lines: ReadonlyArray<{ qty: number; pack?: { factor: number } }> }): SaleQuoteLine[] {
  return lines.map((line, index) => {
    const pack = quote.lines[index]?.pack;
    if (!pack) return line;
    const { packUnitId: _pack, ...rest } = line;
    void _pack;
    return { ...rest, qty: quote.lines[index]!.qty, ...(line.price === undefined || line.price === null ? {} : { price: perBaseUnit(line.price, pack.factor) }) };
  });
}

function problem(field: string, message: string): never {
  throw new ValidationError({ [field]: [message] });
}

function cleanLines(lines: readonly SalesOrderLineInput[]): SaleQuoteLine[] {
  if (!Array.isArray(lines) || lines.length === 0) problem("lines", "Add at least one item");
  if (lines.length > MAX_SALES_ORDER_LINES) problem("lines", `At most ${MAX_SALES_ORDER_LINES} lines`);
  return lines.map((line, index) => {
    if (!isValidId(line.productId)) problem(`lines.${index}.productId`, "Choose a product");
    if (line.variantId && !isValidId(line.variantId)) problem(`lines.${index}.variantId`, "Choose a variant");
    if (!(Number.isFinite(line.qty) && line.qty > 0)) problem(`lines.${index}.qty`, "Order more than 0");
    return {
      productId: line.productId.toLowerCase(),
      variantId: line.variantId ? line.variantId.toLowerCase() : null,
      ...(line.packUnitId && isValidId(line.packUnitId) ? { packUnitId: line.packUnitId.toLowerCase() } : {}),
      qty: line.qty,
      ...(line.price === undefined || line.price === null ? {} : { price: line.price }),
      ...(line.lineDiscount ? { lineDiscount: line.lineDiscount } : {}),
    };
  });
}

interface CleanOrder {
  locationId: string;
  shipFromLocationId: string | null;
  customerId: string;
  contactId: string | null;
  customerPo: string | null;
  deliveryAddress: string | null;
  promisedOn: string | null;
  invoiceMode: SalesOrderInvoiceMode;
  reserveStock: boolean;
  accountRepId: string | null;
  note: string | null;
  internalNote: string | null;
  requestKey: string | null;
}

function cleanHeader(input: SalesOrderInput | (QuotationOrderInput & { locationId: string; customerId: string })): CleanOrder {
  const header = input as SalesOrderInput;
  if (!isValidId(header.locationId)) problem("locationId", "Choose a branch");
  if (!isValidId(header.customerId)) problem("customerId", "Choose a customer");
  if (header.shipFromLocationId && !isValidId(header.shipFromLocationId)) problem("shipFromLocationId", "Choose where to ship from");
  if (header.accountRepId && !isValidId(header.accountRepId)) problem("accountRepId", "Choose a rep");
  const invoiceMode = header.invoiceMode ?? "per_delivery";
  if (!(SALES_ORDER_INVOICE_MODES as readonly string[]).includes(invoiceMode)) problem("invoiceMode", "Invoice per delivery or at the end");
  const requestKey = cleanText(header.requestKey, 100);
  if (requestKey && !/^[A-Za-z0-9_-]{8,100}$/.test(requestKey)) problem("requestKey", "The request key is malformed");
  const customerPo = cleanText(header.customerPo, CUSTOMER_PO_MAX + 1);
  if (customerPo && customerPo.length > CUSTOMER_PO_MAX) problem("customerPo", `At most ${CUSTOMER_PO_MAX} characters`);
  return {
    locationId: header.locationId.toLowerCase(),
    shipFromLocationId: header.shipFromLocationId ? header.shipFromLocationId.toLowerCase() : null,
    customerId: header.customerId.toLowerCase(),
    contactId: header.contactId && isValidId(header.contactId) ? header.contactId.toLowerCase() : null,
    customerPo,
    deliveryAddress: cleanText(header.deliveryAddress, 1000),
    promisedOn: cleanDay(header.promisedOn, "promisedOn"),
    invoiceMode,
    reserveStock: header.reserveStock !== false,
    accountRepId: header.accountRepId ? header.accountRepId.toLowerCase() : null,
    note: cleanText(header.note, 2000),
    internalNote: cleanText(header.internalNote, 2000),
    requestKey,
  };
}

async function customerOf(customerId: string, executor: Pick<Executor, "select"> = getDb()) {
  const [customer] = await executor
    .select({ id: customers._id, name: customers.name, isActive: customers.isActive, creditLimit: customers.creditLimit, balanceDue: customers.balanceDue, accountRepId: customers.accountRepId })
    .from(customers)
    .where(eq(customers._id, customerId))
    .limit(1);
  if (!customer) throw new NotFoundError("Customer");
  if (customer.isActive === false) problem("customerId", "This customer is archived");
  return customer;
}

async function assertBranches(ids: readonly (string | null)[], executor: Pick<Executor, "select"> = getDb()): Promise<void> {
  const wanted = [...new Set(ids.filter((id): id is string => Boolean(id)))];
  const rows = await executor.select({ id: locations._id, isActive: locations.isActive }).from(locations).where(inArray(locations._id, wanted));
  const found = new Map(rows.map((row) => [row.id, row]));
  for (const id of wanted) {
    const row = found.get(id);
    if (!row) problem("locationId", "Unknown branch or warehouse");
    if (!row.isActive) problem("locationId", "This branch or warehouse is turned off");
  }
}

async function assertRep(repId: string | null, executor: Pick<Executor, "select"> = getDb()): Promise<void> {
  if (!repId) return;
  const [row] = await executor.select({ id: staff.id }).from(staff).where(eq(staff.id, repId)).limit(1);
  if (!row) problem("accountRepId", "Unknown staff member");
}

async function lineSnapshots(lines: readonly SaleQuoteLine[]) {
  const productIds = [...new Set(lines.map((line) => line.productId))];
  const rows = await getDb().select({ id: products._id, name: products.name, sku: products.sku }).from(products).where(inArray(products._id, productIds));
  const byId = new Map(rows.map((row) => [row.id, row]));
  if (byId.size !== productIds.length) throw new NotFoundError("Product");
  const variantIds = [...new Set(lines.map((line) => line.variantId).filter((id): id is string => Boolean(id)))];
  const variants = variantIds.length
    ? await getDb().select({ id: productVariants._id, productId: productVariants.productId, name: productVariants.name, sku: productVariants.sku }).from(productVariants).where(inArray(productVariants._id, variantIds))
    : [];
  const variantById = new Map(variants.map((variant) => [variant.id, variant]));
  return lines.map((line) => {
    const product = byId.get(line.productId)!;
    const variant = line.variantId ? variantById.get(line.variantId) : null;
    if (line.variantId && (!variant || variant.productId !== line.productId)) throw new ValidationError({ variantId: ["This variant belongs to another product"] });
    return { name: variant ? `${product.name} · ${variant.name}` : product.name, sku: variant?.sku ?? product.sku ?? null };
  });
}

/** What the order's lifecycle rules read: units delivered, ordered, uninvoiced, on ready deliveries, delivery rows. */
export async function orderFactsOf(order: Pick<SalesOrderRow, "_id" | "status">, executor: Pick<Executor, "select">): Promise<OrderFacts> {
  const [sums] = await executor
    .select({
      ordered: sql<number>`coalesce(sum(${salesOrderLines.qty}), 0)`.mapWith(Number),
      delivered: sql<number>`coalesce(sum(${salesOrderLines.qtyDelivered}), 0)`.mapWith(Number),
      invoiced: sql<number>`coalesce(sum(${salesOrderLines.qtyInvoiced}), 0)`.mapWith(Number),
    })
    .from(salesOrderLines)
    .where(eq(salesOrderLines.orderId, order._id));
  const [pend] = await executor
    .select({
      pending: sql<number>`coalesce(sum(${deliveryLines.qty}) filter (where ${deliveries.status} = 'ready'), 0)`.mapWith(Number),
      rows: sql<number>`count(distinct ${deliveries._id})`.mapWith(Number),
    })
    .from(deliveries)
    .leftJoin(deliveryLines, eq(deliveryLines.deliveryId, deliveries._id))
    .where(eq(deliveries.orderId, order._id));
  return {
    status: order.status,
    ordered: sums?.ordered ?? 0,
    delivered: sums?.delivered ?? 0,
    uninvoiced: Math.max(0, (sums?.delivered ?? 0) - (sums?.invoiced ?? 0)),
    pending: pend?.pending ?? 0,
    deliveryRows: pend?.rows ?? 0,
  };
}

async function lockOrder(tx: Tx, id: string, actor: SalesOrderActor): Promise<SalesOrderRow> {
  const [order] = await tx.select().from(salesOrders).where(eq(salesOrders._id, id)).limit(1).for("update");
  if (!order) throw new NotFoundError("Sales order");
  assertScope(order.locationId, actor);
  return order;
}

export { lockOrder };

function pinVersion(order: SalesOrderRow, expected: number | null | undefined): void {
  if (expected !== null && expected !== undefined && order.version !== expected) throw changedSinceReadError("sales order");
}

/** The order with its lines (a row each), in position order. */
export async function orderLinesOf(orderId: string, executor: Pick<Executor, "select">): Promise<SalesOrderLineRow[]> {
  return executor.select().from(salesOrderLines).where(eq(salesOrderLines.orderId, orderId)).orderBy(asc(salesOrderLines.position));
}

export async function createSalesOrder(input: SalesOrderInput, actor: SalesOrderActor): Promise<{ id: string; number: string; replayed: boolean }> {
  const header = cleanHeader(input);
  const asked = cleanLines(input.lines);
  assertScope(header.locationId, actor);
  await assertBranches([header.locationId, header.shipFromLocationId]);
  const customer = await customerOf(header.customerId);
  const repId = header.accountRepId ?? customer.accountRepId ?? null;
  await assertRep(repId);
  if (header.requestKey) {
    const [existing] = await getDb().select({ id: salesOrders._id, number: salesOrders.number, locationId: salesOrders.locationId }).from(salesOrders).where(eq(salesOrders.requestKey, header.requestKey)).limit(1);
    if (existing) {
      assertScope(existing.locationId, actor);
      return { id: existing.id, number: existing.number, replayed: true };
    }
  }

  const quote = await quoteSaleTotal({ locationId: header.locationId, customerId: header.customerId, lines: asked, permissions: actor.permissions });
  // BT Wholesale QA (posmic D-804): a line ordered in a pack is kept in the base unit from here on.
  const lines = inBaseUnits(asked, quote);
  if (quote.lines.some((line) => line.combo)) problem("lines", "A combo cannot go on a sales order: add its items");
  // posify-cloud (BT A shared, D-774): a line under its minimum price needs `pos.below_floor` (audited).
  await assertDocumentFloor({ document: "salesOrder", locationId: header.locationId, lines, quoted: quote.lines, actor, customerId: header.customerId }); // BT HP2 (D-750)
  const names = await lineSnapshots(lines);
  const settings = await getSettingsLean();

  return withTransaction("salesOrder.create", async (tx) => {
    if (header.requestKey) {
      const [again] = await tx.select({ id: salesOrders._id, number: salesOrders.number }).from(salesOrders).where(eq(salesOrders.requestKey, header.requestKey)).limit(1).for("update");
      if (again) return { id: again.id, number: again.number, replayed: true };
    }
    const number = await nextDocumentNumberFor("salesOrder", { locationId: header.locationId, settings, seedFrom: { column: salesOrders.number }, tx });
    const [order] = await tx
      .insert(salesOrders)
      .values({
        number,
        status: "draft",
        locationId: header.locationId,
        shipFromLocationId: header.shipFromLocationId,
        customerId: header.customerId,
        contactId: header.contactId,
        customerPo: header.customerPo,
        deliveryAddress: header.deliveryAddress,
        promisedOn: header.promisedOn,
        invoiceMode: header.invoiceMode,
        reserveStock: header.reserveStock,
        accountRepId: repId,
        currency: quote.currency,
        pricesIncludeTax: quote.pricesIncludeTax,
        subtotal: quote.subtotal,
        discountTotal: quote.discountTotal,
        taxTotal: quote.taxTotal,
        total: quote.total,
        taxExemption: quote.taxExemption,
        note: header.note,
        internalNote: header.internalNote,
        requestKey: header.requestKey,
        createdBy: actor.userId,
        events: [historyEvent("created", actor)],
      })
      .returning();
    await tx.insert(salesOrderLines).values(orderLineValues(order!._id, lines, quote, names));
    await audit(actor.audit, { action: "CREATE", resource: "salesOrder" as never, resourceId: order!._id, resourceName: number, changes: { after: { status: "draft", total: quote.total, customerId: header.customerId }, summary: `Sales order ${number} created` } }, { tx });
    await emitSalesOrderUpdated(tx, order!, "created");
    return { id: order!._id, number, replayed: false };
  });
}

function orderLineValues(orderId: string, lines: readonly SaleQuoteLine[], quote: Awaited<ReturnType<typeof quoteSaleTotal>>, names: ReadonlyArray<{ name: string; sku: string | null }>) {
  return lines.map((line, position) => {
    const snapshot = quote.lines[position]!;
    return {
      orderId,
      position,
      productId: line.productId,
      variantId: line.variantId ?? null,
      name: names[position]!.name,
      sku: names[position]!.sku,
      qty: line.qty,
      unitPrice: snapshot.unitPrice,
      priceSource: snapshot.priceSource,
      lineDiscount: snapshot.lineDiscount as Record<string, unknown> | null,
      taxGroup: snapshot.taxGroup,
      taxAmount: snapshot.taxAmount,
      amount: snapshot.amount,
    };
  });
}

/** Re-prices and replaces a draft's (or an untouched confirmed order's) header and lines. */
export async function updateSalesOrder(id: string, input: SalesOrderInput, actor: SalesOrderActor): Promise<{ id: string; number: string }> {
  const orderId = requireId(id, "Sales order");
  const header = cleanHeader(input);
  const asked = cleanLines(input.lines);
  assertScope(header.locationId, actor);
  await assertBranches([header.locationId, header.shipFromLocationId]);
  const customer = await customerOf(header.customerId);
  const repId = header.accountRepId ?? customer.accountRepId ?? null;
  await assertRep(repId);
  const quote = await quoteSaleTotal({ locationId: header.locationId, customerId: header.customerId, lines: asked, permissions: actor.permissions });
  // BT Wholesale QA (posmic D-804): a line ordered in a pack is kept in the base unit from here on.
  const lines = inBaseUnits(asked, quote);
  if (quote.lines.some((line) => line.combo)) problem("lines", "A combo cannot go on a sales order: add its items");
  // posify-cloud (BT A shared, D-774): a line under its minimum price needs `pos.below_floor` (audited).
  await assertDocumentFloor({ document: "salesOrder", locationId: header.locationId, lines, quoted: quote.lines, actor, customerId: header.customerId }); // BT HP2 (D-750)
  const names = await lineSnapshots(lines);

  return withTransaction("salesOrder.update", async (tx) => {
    const before = await lockOrder(tx, orderId, actor);
    pinVersion(before, input.version);
    assertOrderAction("edit", await orderFactsOf(before, tx));
    if (header.locationId !== before.locationId) problem("locationId", "An order cannot move to another branch");
    const [after] = await tx
      .update(salesOrders)
      .set({
        shipFromLocationId: header.shipFromLocationId,
        customerId: header.customerId,
        contactId: header.contactId,
        customerPo: header.customerPo,
        deliveryAddress: header.deliveryAddress,
        promisedOn: header.promisedOn,
        invoiceMode: header.invoiceMode,
        reserveStock: header.reserveStock,
        accountRepId: repId,
        currency: quote.currency,
        pricesIncludeTax: quote.pricesIncludeTax,
        subtotal: quote.subtotal,
        discountTotal: quote.discountTotal,
        taxTotal: quote.taxTotal,
        total: quote.total,
        taxExemption: quote.taxExemption,
        note: header.note,
        internalNote: header.internalNote,
        version: before.version + 1,
        events: [...before.events, historyEvent("edited", actor)],
        updatedAt: new Date(),
      })
      .where(eq(salesOrders._id, orderId))
      .returning();
    await tx.delete(salesOrderLines).where(eq(salesOrderLines.orderId, orderId));
    await tx.insert(salesOrderLines).values(orderLineValues(orderId, lines, quote, names));
    if (before.status === "confirmed") await syncOrderReservation(orderId, tx);
    await audit(actor.audit, { action: "UPDATE", resource: "salesOrder" as never, resourceId: orderId, resourceName: before.number, changes: { before: { total: before.total }, after: { total: quote.total }, summary: `Sales order ${before.number} edited` } }, { tx });
    await emitSalesOrderUpdated(tx, after!, "edited");
    return { id: orderId, number: before.number };
  });
}

/** Draft to confirmed: the credit check, then the holds. Over the limit needs `customers.manage_credit`. */
export async function confirmSalesOrder(id: string, options: { version?: number | null; creditOverride?: { reason: string } | null }, actor: SalesOrderActor): Promise<{ id: string; status: "confirmed"; held: number }> {
  const orderId = requireId(id, "Sales order");
  return withTransaction("salesOrder.confirm", async (tx) => {
    const before = await lockOrder(tx, orderId, actor);
    pinVersion(before, options.version);
    assertOrderAction("confirm", await orderFactsOf(before, tx));
    // posify-cloud (BT W1, D-763): the customer's minimum order, held when the order is confirmed (a draft may be short).
    await assertDocumentMoq({ document: "sales_order", customerId: before.customerId, lines: await orderLinesOf(orderId, tx), actor, ref: before.number, executor: tx });
    const customer = await customerOf(before.customerId, tx);
    const over = overCreditBy({ total: before.total }, { creditLimit: Number(customer.creditLimit ?? 0), due: Number(customer.balanceDue ?? 0) });
    if (over > 0 && !hasPermission(actor.permissions, "customers.manage_credit")) {
      throw new ConflictError(`Over the credit limit by ${over}`, { overBy: over });
    }
    // posify-cloud (BT W2 Wholesale, D-764): the credit hold (a portal order confirmed as the system stays a draft).
    await assertCreditHold({ customerId: before.customerId, document: "sales_order", documentRef: orderId, amount: Number(before.total), override: options.creditOverride ?? null }, actor, tx);
    const now = new Date();
    const [after] = await tx
      .update(salesOrders)
      .set({ status: "confirmed", confirmedAt: now, version: before.version + 1, events: [...before.events, historyEvent("confirmed", actor)], updatedAt: now })
      .where(eq(salesOrders._id, orderId))
      .returning();
    const { held } = await syncOrderReservation(orderId, tx);
    await audit(actor.audit, { action: "STATUS_CHANGE", resource: "salesOrder" as never, resourceId: orderId, resourceName: before.number, changes: { before: { status: "draft" }, after: { status: "confirmed" }, summary: `Sales order ${before.number} confirmed` } }, { tx });
    await emitSalesOrderUpdated(tx, after!, "confirmed");
    return { id: orderId, status: "confirmed" as const, held: [...held.values()].reduce((sum, qty) => sum + qty, 0) };
  });
}

async function finish(id: string, actor: SalesOrderActor, work: { action: OrderAction; status: "closed" | "cancelled"; event: string; summary: (number: string) => string; version?: number | null }) {
  const orderId = requireId(id, "Sales order");
  return withTransaction(`salesOrder.${work.event}`, async (tx) => {
    const before = await lockOrder(tx, orderId, actor);
    pinVersion(before, work.version);
    const facts = await orderFactsOf(before, tx);
    assertOrderAction(work.action, facts);
    if (work.status === "closed" && facts.pending > 0) throw new ConflictError("Send or cancel the deliveries that are ready first");
    const now = new Date();
    const [after] = await tx
      .update(salesOrders)
      .set({
        status: work.status,
        ...(work.status === "closed" ? { closedAt: now } : { cancelledAt: now }),
        version: before.version + 1,
        events: [...before.events, historyEvent(work.event, actor, work.status === "closed" ? { notDelivered: Math.max(0, facts.ordered - facts.delivered) } : {})],
        updatedAt: now,
      })
      .where(eq(salesOrders._id, orderId))
      .returning();
    await releaseOrderReservation(orderId, tx);
    await audit(actor.audit, { action: "STATUS_CHANGE", resource: "salesOrder" as never, resourceId: orderId, resourceName: before.number, changes: { before: { status: before.status }, after: { status: work.status }, summary: work.summary(before.number) } }, { tx });
    await emitSalesOrderUpdated(tx, after!, work.event);
    return { id: orderId, status: work.status };
  });
}

/** Close: what is not delivered will not be. Allowed once something is confirmed; the holds go. */
export function closeSalesOrder(id: string, options: { version?: number | null }, actor: SalesOrderActor) {
  return finish(id, actor, { action: "close", status: "closed", event: "closed", summary: (number) => `Sales order ${number} closed`, version: options.version });
}

/** Cancel: only an order nothing has left on. The holds go. */
export function cancelSalesOrder(id: string, options: { version?: number | null }, actor: SalesOrderActor) {
  return finish(id, actor, { action: "cancel", status: "cancelled", event: "cancelled", summary: (number) => `Sales order ${number} cancelled`, version: options.version });
}

/** Let go of the order's holds and stop holding: the units are free for others. */
export async function releaseSalesOrderReservations(id: string, actor: SalesOrderActor): Promise<{ id: string; released: number }> {
  const orderId = requireId(id, "Sales order");
  return withTransaction("salesOrder.release", async (tx) => {
    const before = await lockOrder(tx, orderId, actor);
    assertOrderAction("releaseReservations", await orderFactsOf(before, tx));
    const released = await releaseOrderReservation(orderId, tx);
    await tx.update(salesOrders).set({ reserveStock: false, version: before.version + 1, events: [...before.events, historyEvent("reservations_released", actor, { released })], updatedAt: new Date() }).where(eq(salesOrders._id, orderId));
    await audit(actor.audit, { action: "UPDATE", resource: "salesOrder" as never, resourceId: orderId, resourceName: before.number, changes: { summary: `Reservations of ${before.number} released` } }, { tx });
    return { id: orderId, released };
  });
}

/** A new draft with the same customer and items, priced as of today. */
export async function duplicateSalesOrder(id: string, actor: SalesOrderActor): Promise<{ id: string; number: string }> {
  const orderId = requireId(id, "Sales order");
  const [order] = await getDb().select().from(salesOrders).where(eq(salesOrders._id, orderId)).limit(1);
  if (!order) throw new NotFoundError("Sales order");
  assertScope(order.locationId, actor);
  const lines = await orderLinesOf(orderId, getDb());
  const made = await createSalesOrder(
    {
      locationId: order.locationId,
      shipFromLocationId: order.shipFromLocationId,
      customerId: order.customerId,
      contactId: order.contactId,
      customerPo: null,
      deliveryAddress: order.deliveryAddress,
      invoiceMode: order.invoiceMode,
      reserveStock: order.reserveStock,
      accountRepId: order.accountRepId,
      note: order.note,
      internalNote: order.internalNote,
      lines: lines.map((line) => ({ productId: line.productId, variantId: line.variantId, qty: line.qty })),
    },
    actor,
  );
  return { id: made.id, number: made.number };
}

/**
 * "Convert to sales order" on a pro forma or quotation: the order takes the quotation's frozen lines and prices as they
 * are (the quotation was the offer). The quotation keeps its status and gets a history entry; one order per quotation.
 */
export async function convertQuotationToOrder(quotationId: string, input: QuotationOrderInput, actor: SalesOrderActor): Promise<{ id: string; number: string; replayed: boolean }> {
  const id = requireId(quotationId, "Quotation");
  const [quotation] = await getDb().select().from(quotations).where(eq(quotations._id, id)).limit(1);
  if (!quotation) throw new NotFoundError("Quotation");
  assertScope(quotation.locationId, actor, "Quotation");
  await assertNotCateringQuotation(id); // Catering port (posmic BT C1, D-805): billed by the event's close (409)
  if (!quotation.customerId) problem("customerId", "Choose a customer on the quotation first: an order needs one");
  const settings = await getSettingsLean();
  const today = businessDay(new Date(), resolveTimeZone(settings.general?.timezone));
  assertQuotationAction("convert", quotation, today);
  const header = cleanHeader({ ...input, locationId: quotation.locationId, customerId: quotation.customerId });
  await assertBranches([header.locationId, header.shipFromLocationId]);
  const customer = await customerOf(quotation.customerId);
  const repId = customer.accountRepId ?? null;
  const lines = await getDb().select().from(quotationLines).where(eq(quotationLines.quotationId, id)).orderBy(asc(quotationLines.position));
  if (lines.some((line) => line.combo)) problem("lines", "A combo cannot go on a sales order: add its items");

  return withTransaction("salesOrder.fromQuotation", async (tx) => {
    const [existing] = await tx
      .select({ id: salesOrders._id, number: salesOrders.number })
      .from(salesOrders)
      .where(and(eq(salesOrders.quotationId, id), sql`${salesOrders.status} <> 'cancelled'`))
      .limit(1)
      .for("update");
    if (existing) return { id: existing.id, number: existing.number, replayed: true };
    const number = await nextDocumentNumberFor("salesOrder", { locationId: header.locationId, settings, seedFrom: { column: salesOrders.number }, tx });
    const [order] = await tx
      .insert(salesOrders)
      .values({
        number,
        status: "draft",
        locationId: header.locationId,
        shipFromLocationId: header.shipFromLocationId,
        customerId: quotation.customerId!,
        contactId: header.contactId,
        customerPo: header.customerPo ?? (quotation as { customerPo?: string | null }).customerPo ?? null,
        deliveryAddress: header.deliveryAddress ?? quotation.customerAddress ?? null,
        promisedOn: header.promisedOn,
        invoiceMode: header.invoiceMode,
        reserveStock: header.reserveStock,
        quotationId: id,
        accountRepId: repId,
        currency: quotation.currency,
        pricesIncludeTax: quotation.pricesIncludeTax,
        subtotal: quotation.subtotal,
        discountTotal: quotation.discountTotal,
        taxTotal: quotation.taxTotal,
        total: quotation.total,
        taxExemption: quotation.taxExemption,
        note: quotation.note,
        internalNote: quotation.internalNote,
        requestKey: header.requestKey,
        createdBy: actor.userId,
        events: [historyEvent("created", actor, { fromQuotation: quotation.number })],
      } as never)
      .returning();
    await tx.insert(salesOrderLines).values(
      lines.map((line) => ({
        orderId: order!._id,
        position: line.position,
        productId: line.productId,
        variantId: line.variantId,
        name: line.name,
        sku: line.sku,
        qty: line.qty,
        unitPrice: line.unitPrice,
        priceSource: line.priceSource,
        lineDiscount: line.lineDiscount as Record<string, unknown> | null,
        taxGroup: line.taxGroup as Record<string, unknown> | null,
        taxAmount: line.taxAmount,
        amount: line.amount,
      })),
    );
    await tx
      .update(quotations)
      .set({ events: [...(quotation.events as unknown as Array<Record<string, unknown>>), { type: "converted_to_order", at: new Date().toISOString(), actor: { userId: actor.userId }, orderId: order!._id }] as never, updatedAt: new Date() })
      .where(eq(quotations._id, id));
    await audit(actor.audit, { action: "CREATE", resource: "salesOrder" as never, resourceId: order!._id, resourceName: number, changes: { after: { quotationId: id }, summary: `Sales order ${number} from quotation ${quotation.number}` } }, { tx });
    await emitSalesOrderUpdated(tx, order!, "created");
    return { id: order!._id, number, replayed: false };
  });
}

/** An order whose lines have all left: the status the dispatch step writes (shared with delivery-store). */
export function statusOfLines(lines: ReadonlyArray<{ qty: number; qtyDelivered: number }>) {
  return statusAfterDispatch(lines);
}
