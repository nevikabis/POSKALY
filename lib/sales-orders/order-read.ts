import { and, asc, desc, eq, ilike, inArray, or, sql, type SQL } from "drizzle-orm";
import { NotFoundError } from "@/lib/api/errors";
import { likeContains } from "@/lib/api/validate";
import { businessDay, resolveTimeZone } from "@/lib/dates/business-time";
import { getSettingsLean } from "@/lib/settings/settings-store";
import { getDb } from "@/lib/pg/client";
import {
  customers,
  deliveries,
  deliveryLines,
  locations,
  products,
  purchaseOrderLines,
  purchaseOrders,
  quotations,
  sales,
  salesOrderLines,
  salesOrders,
  users as staff,
  stockLevels,
  type DeliveryMethod,
  type SalesDeliveryStatus,
  type SalesOrderEventJson,
  type SalesOrderInvoiceMode,
  type SalesOrderStatus,
} from "@/lib/pg/schema";
import { allocateHold, backorderedOf, daysLate, deliveryActions, leftToDeliver, orderActions, overCreditBy, roundQty } from "./order-rules";
import { heldByOrder, itemKey, untrackedProducts } from "./order-stock";
import { assertScope, branchNames, requireId, scopeFilterIds, type SalesOrderActor } from "./order-support";
import { orderFactsOf, orderLinesOf } from "./order-store";

/**
 * CG3 W3-T9 (COM-SO1, SO3, SO5, SO7): what the order screens read. Nothing here writes. Money and quantities leave as
 * numbers (the API turns them into decimal strings).
 */

type Scope = Pick<SalesOrderActor, "locationIds">;

export type OrdersFilter = "to_deliver" | "all" | SalesOrderStatus;

export interface OrderListQuery {
  status?: OrdersFilter;
  customerId?: string;
  locationId?: string;
  repId?: string;
  search?: string;
  promisedBefore?: string;
  page?: number;
  limit?: number;
}

export interface OrderListRow {
  id: string;
  number: string;
  status: SalesOrderStatus;
  customerId: string;
  customerName: string;
  customerPo: string | null;
  createdAt: string;
  promisedOn: string | null;
  daysLate: number;
  ordered: number;
  delivered: number;
  backordered: number;
  total: number;
  currency: string;
  locationName: string;
  accountRepName: string | null;
}

const toDeliver: SalesOrderStatus[] = ["confirmed", "partly_delivered"];

function orderWhere(query: OrderListQuery, scope: Scope): SQL | undefined {
  const ids = scopeFilterIds(scope);
  const status = query.status ?? "to_deliver";
  const clauses = [
    ids === null ? undefined : ids.length ? inArray(salesOrders.locationId, [...ids]) : sql`false`,
    status === "all" ? undefined : status === "to_deliver" ? inArray(salesOrders.status, toDeliver) : eq(salesOrders.status, status),
    query.customerId ? eq(salesOrders.customerId, query.customerId) : undefined,
    query.locationId ? eq(salesOrders.locationId, query.locationId) : undefined,
    query.repId ? eq(salesOrders.accountRepId, query.repId) : undefined,
    query.promisedBefore ? sql`${salesOrders.promisedOn} <= ${query.promisedBefore}` : undefined,
    query.search?.trim()
      ? or(ilike(salesOrders.number, likeContains(query.search.trim())), ilike(salesOrders.customerPo, likeContains(query.search.trim())), ilike(customers.name, likeContains(query.search.trim())))
      : undefined,
  ].filter((clause): clause is SQL => Boolean(clause));
  return clauses.length ? and(...clauses) : undefined;
}

export async function listSalesOrders(query: OrderListQuery, scope: Scope): Promise<{ items: OrderListRow[]; total: number; counts: { orders: number; deliveries: number; backorders: number } }> {
  const db = getDb();
  const limit = Math.min(200, Math.max(1, query.limit ?? 50));
  const page = Math.max(1, query.page ?? 1);
  const where = orderWhere(query, scope);
  const [{ total } = { total: 0 }] = await db
    .select({ total: sql<number>`count(*)`.mapWith(Number) })
    .from(salesOrders)
    .innerJoin(customers, eq(customers._id, salesOrders.customerId))
    .where(where);
  const rows = await db
    .select({ order: salesOrders, customerName: customers.name, locationName: locations.name, repName: staff.name })
    .from(salesOrders)
    .innerJoin(customers, eq(customers._id, salesOrders.customerId))
    .innerJoin(locations, eq(locations._id, salesOrders.locationId))
    .leftJoin(staff, eq(staff.id, salesOrders.accountRepId))
    .where(where)
    .orderBy(desc(salesOrders.createdAt), desc(salesOrders._id))
    .limit(limit)
    .offset((page - 1) * limit);

  const ids = rows.map((row) => row.order._id);
  const lines = ids.length ? await db.select().from(salesOrderLines).where(inArray(salesOrderLines.orderId, ids)) : [];
  const waiting = await waitingOf(rows.map((row) => row.order), lines);
  const settings = await getSettingsLean();
  const today = businessDay(new Date(), resolveTimeZone(settings.general?.timezone));
  const items = rows.map(({ order, customerName, locationName, repName }): OrderListRow => {
    const mine = lines.filter((line) => line.orderId === order._id);
    return {
      id: order._id,
      number: order.number,
      status: order.status,
      customerId: order.customerId,
      customerName,
      customerPo: order.customerPo,
      createdAt: order.createdAt.toISOString(),
      promisedOn: order.promisedOn,
      daysLate: daysLate(order.promisedOn, today, order.status),
      ordered: roundQty(mine.reduce((sum, line) => sum + line.qty, 0)),
      delivered: roundQty(mine.reduce((sum, line) => sum + line.qtyDelivered, 0)),
      backordered: waiting.byOrder.get(order._id) ?? 0,
      total: order.total,
      currency: order.currency,
      locationName,
      accountRepName: repName ?? null,
    };
  });

  const ids2 = scopeFilterIds(scope);
  const scoped = ids2 === null ? undefined : ids2.length ? inArray(salesOrders.locationId, [...ids2]) : sql`false`;
  const [open] = await db.select({ n: sql<number>`count(*)`.mapWith(Number) }).from(salesOrders).where(and(scoped, inArray(salesOrders.status, toDeliver)));
  const [onTheRoad] = await db
    .select({ n: sql<number>`count(*)`.mapWith(Number) })
    .from(deliveries)
    .innerJoin(salesOrders, eq(salesOrders._id, deliveries.orderId))
    .where(and(scoped, inArray(deliveries.status, ["ready", "on_the_way"])));
  const backorders = await listBackorders({}, scope);
  return { items, total, counts: { orders: open?.n ?? 0, deliveries: onTheRoad?.n ?? 0, backorders: backorders.groups.length } };
}

interface WaitingLine {
  orderId: string;
  orderLineId: string;
  productId: string;
  variantId: string | null;
  stockAt: string;
  waiting: number;
}

/**
 * Back-ordered units of open orders' lines: what is left to deliver and not held. An order that reserves is judged by
 * its live holds (shared by its lines of one item in position order); one that does not, by what the branch has free,
 * handed out oldest promise first. Items that hold no stock are never waiting.
 */
async function waitingOf(
  orders: ReadonlyArray<typeof salesOrders.$inferSelect>,
  lines: ReadonlyArray<typeof salesOrderLines.$inferSelect>,
): Promise<{ lines: WaitingLine[]; byOrder: Map<string, number> }> {
  const open = orders.filter((order) => order.status === "confirmed" || order.status === "partly_delivered");
  const out: WaitingLine[] = [];
  const byOrder = new Map<string, number>();
  if (open.length === 0) return { lines: out, byOrder };
  const db = getDb();
  const untracked = await untrackedProducts(lines.map((line) => line.productId), db);
  const held = await heldByOrder(open.filter((order) => order.reserveStock).map((order) => order._id), db);
  const stockAtOf = (order: (typeof open)[number]) => order.shipFromLocationId ?? order.locationId;

  // The pool a non-reserving order draws on: free units per item and branch.
  const freeNeeded = open.filter((order) => !order.reserveStock);
  const pool = new Map<string, number>();
  if (freeNeeded.length > 0) {
    const wantedProducts = [...new Set(lines.filter((line) => freeNeeded.some((order) => order._id === line.orderId)).map((line) => line.productId))];
    const wantedAt = [...new Set(freeNeeded.map(stockAtOf))];
    const levels = wantedProducts.length
      ? await db.select({ productId: stockLevels.productId, variantId: stockLevels.variantId, locationId: stockLevels.locationId, onHand: stockLevels.onHand, reserved: stockLevels.reserved }).from(stockLevels).where(and(inArray(stockLevels.productId, wantedProducts), inArray(stockLevels.locationId, wantedAt)))
      : [];
    for (const level of levels) pool.set(`${itemKey(level)}|${level.locationId}`, Math.max(0, roundQty(level.onHand - level.reserved)));
  }

  const ordered = [...open].sort((a, b) => (a.promisedOn ?? "9999") < (b.promisedOn ?? "9999") ? -1 : (a.promisedOn ?? "9999") > (b.promisedOn ?? "9999") ? 1 : a._id < b._id ? -1 : 1);
  for (const order of ordered) {
    const mine = lines.filter((line) => line.orderId === order._id).sort((a, b) => a.position - b.position);
    const entries = mine.map((line) => ({ line, key: itemKey(line), left: leftToDeliver(line) }));
    let heldPerLine: number[];
    if (order.reserveStock) {
      heldPerLine = allocateHold(entries.map(({ key, left }) => ({ key, left })), held.get(order._id) ?? new Map());
    } else {
      heldPerLine = entries.map(({ key, left }) => {
        const poolKey = `${key}|${stockAtOf(order)}`;
        const free = pool.get(poolKey) ?? 0;
        const take = Math.min(left, free);
        pool.set(poolKey, roundQty(free - take));
        return take;
      });
    }
    entries.forEach(({ line, left }, index) => {
      if (untracked.has(line.productId) || left <= 0) return;
      const waiting = backorderedOf(left, heldPerLine[index] ?? 0);
      if (waiting <= 0) return;
      out.push({ orderId: order._id, orderLineId: line._id, productId: line.productId, variantId: line.variantId, stockAt: stockAtOf(order), waiting });
      byOrder.set(order._id, roundQty((byOrder.get(order._id) ?? 0) + waiting));
    });
  }
  return { lines: out, byOrder };
}

export interface SalesOrderLineView {
  id: string;
  position: number;
  productId: string;
  variantId: string | null;
  name: string;
  sku: string | null;
  ordered: number;
  reserved: number;
  delivered: number;
  invoiced: number;
  backordered: number;
  unitPrice: number;
  lineTotal: number;
  lineDiscount: Record<string, unknown> | null;
}

export interface SalesOrderView {
  id: string;
  number: string;
  status: SalesOrderStatus;
  locationId: string;
  locationName: string;
  shipFromLocationId: string | null;
  shipFromName: string | null;
  customerId: string;
  customerName: string;
  contactId: string | null;
  customerPo: string | null;
  deliveryAddress: string | null;
  promisedOn: string | null;
  daysLate: number;
  invoiceMode: SalesOrderInvoiceMode;
  reserveStock: boolean;
  quotationId: string | null;
  quotationNumber: string | null;
  accountRepId: string | null;
  accountRepName: string | null;
  currency: string;
  pricesIncludeTax: boolean;
  subtotal: number;
  discountTotal: number;
  taxTotal: number;
  total: number;
  note: string | null;
  internalNote: string | null;
  version: number;
  createdAt: string;
  updatedAt: string;
  lines: SalesOrderLineView[];
  figures: { ordered: number; delivered: number; invoiced: number; backordered: number; invoicedAmount: number; balanceDue: number };
  deliveries: DeliverySummary[];
  invoices: Array<{ saleId: string; number: string; soldAt: string; total: number; due: number; status: string; paymentStatus: string }>;
  history: SalesOrderEventJson[];
  actions: string[];
  overCreditBy: number;
  waiting: { units: number; expected: { poNumber: string; expectedOn: string | null } | null } | null;
}

export interface DeliverySummary {
  id: string;
  number: string;
  orderId: string;
  orderNumber: string;
  customerName: string;
  status: SalesDeliveryStatus;
  method: DeliveryMethod;
  fromLocationId: string;
  fromName: string;
  deliveryOn: string | null;
  driverName: string | null;
  units: number;
  signed: boolean;
  createdAt: string;
  invoiceSaleId: string | null;
}

async function deliverySummaries(where: SQL | undefined, extra: { limit?: number; offset?: number } = {}): Promise<DeliverySummary[]> {
  const db = getDb();
  const rows = await db
    .select({ delivery: deliveries, orderNumber: salesOrders.number, customerName: customers.name, fromName: locations.name, driverName: staff.name })
    .from(deliveries)
    .innerJoin(salesOrders, eq(salesOrders._id, deliveries.orderId))
    .innerJoin(customers, eq(customers._id, salesOrders.customerId))
    .innerJoin(locations, eq(locations._id, deliveries.fromLocationId))
    .leftJoin(staff, eq(staff.id, deliveries.driverId))
    .where(where)
    .orderBy(desc(deliveries.createdAt), desc(deliveries._id))
    .limit(extra.limit ?? 200)
    .offset(extra.offset ?? 0);
  const ids = rows.map((row) => row.delivery._id);
  const units = ids.length ? await db.select({ deliveryId: deliveryLines.deliveryId, qty: sql<number>`sum(${deliveryLines.qty})`.mapWith(Number) }).from(deliveryLines).where(inArray(deliveryLines.deliveryId, ids)).groupBy(deliveryLines.deliveryId) : [];
  const unitsOf = new Map(units.map((row) => [row.deliveryId, row.qty]));
  return rows.map(({ delivery, orderNumber, customerName, fromName, driverName }) => ({
    id: delivery._id,
    number: delivery.number,
    orderId: delivery.orderId,
    orderNumber,
    customerName,
    status: delivery.status,
    method: delivery.method,
    fromLocationId: delivery.fromLocationId,
    fromName,
    deliveryOn: delivery.deliveryOn,
    driverName: driverName ?? null,
    units: unitsOf.get(delivery._id) ?? 0,
    signed: Boolean(delivery.signature),
    createdAt: delivery.createdAt.toISOString(),
    invoiceSaleId: delivery.invoiceSaleId,
  }));
}

export async function listDeliveries(query: { status?: "open" | "all" | SalesDeliveryStatus; orderId?: string; search?: string; limit?: number; page?: number; pageSize?: number }, scope: Scope): Promise<DeliverySummary[]> {
  const ids = scopeFilterIds(scope);
  const status = query.status ?? "open";
  const where = and(
    ids === null ? undefined : ids.length ? inArray(salesOrders.locationId, [...ids]) : sql`false`,
    status === "all" ? undefined : status === "open" ? inArray(deliveries.status, ["ready", "on_the_way"]) : eq(deliveries.status, status),
    query.orderId ? eq(deliveries.orderId, query.orderId) : undefined,
    query.search?.trim() ? or(ilike(deliveries.number, likeContains(query.search.trim())), ilike(salesOrders.number, likeContains(query.search.trim())), ilike(customers.name, likeContains(query.search.trim()))) : undefined,
  );
  const limit = Math.min(201, Math.max(1, query.limit ?? 100));
  // A caller that reads one row past its page to know whether there is a next one names the page's own size.
  const pageSize = Math.min(200, Math.max(1, query.pageSize ?? limit));
  return deliverySummaries(where, { limit, offset: ((query.page ?? 1) - 1) * pageSize });
}

export async function readSalesOrder(id: string, scope: Scope, options: { canViewCost?: boolean } = {}): Promise<SalesOrderView> {
  void options;
  const orderId = requireId(id, "Sales order");
  const db = getDb();
  const [row] = await db
    .select({ order: salesOrders, customerName: customers.name, creditLimit: customers.creditLimit, balanceDue: customers.balanceDue, locationName: locations.name, repName: staff.name })
    .from(salesOrders)
    .innerJoin(customers, eq(customers._id, salesOrders.customerId))
    .innerJoin(locations, eq(locations._id, salesOrders.locationId))
    .leftJoin(staff, eq(staff.id, salesOrders.accountRepId))
    .where(eq(salesOrders._id, orderId))
    .limit(1);
  if (!row) throw new NotFoundError("Sales order");
  const { order } = row;
  assertScope(order.locationId, scope);

  const lines = await orderLinesOf(orderId, db);
  const facts = await orderFactsOf(order, db);
  const waiting = await waitingOf([order], lines);
  const held = order.reserveStock ? ((await heldByOrder([orderId], db)).get(orderId) ?? new Map<string, number>()) : new Map<string, number>();
  const heldPerLine = allocateHold(lines.map((line) => ({ key: itemKey(line), left: leftToDeliver(line) })), held);
  const waitByLine = new Map(waiting.lines.map((entry) => [entry.orderLineId, entry.waiting]));
  const names = await branchNames(db, order.shipFromLocationId ? [order.shipFromLocationId] : []);
  const [quotation] = order.quotationId ? await db.select({ number: quotations.number }).from(quotations).where(eq(quotations._id, order.quotationId)).limit(1) : [];

  const deliverySummary = await deliverySummaries(eq(deliveries.orderId, orderId));
  const saleIds = [...new Set(deliverySummary.map((delivery) => delivery.invoiceSaleId).filter((value): value is string => Boolean(value)))];
  const invoices = saleIds.length ? await db.select({ id: sales._id, number: sales.number, soldAt: sales.soldAt, total: sales.total, due: sales.due, status: sales.status, paymentStatus: sales.paymentStatus }).from(sales).where(inArray(sales._id, saleIds)).orderBy(asc(sales.soldAt)) : [];

  const lineViews = lines.map((line, index): SalesOrderLineView => ({
    id: line._id,
    position: line.position,
    productId: line.productId,
    variantId: line.variantId,
    name: line.name,
    sku: line.sku,
    ordered: line.qty,
    reserved: heldPerLine[index] ?? 0,
    delivered: line.qtyDelivered,
    invoiced: line.qtyInvoiced,
    backordered: waitByLine.get(line._id) ?? 0,
    unitPrice: line.unitPrice,
    lineTotal: roundQty(line.amount + line.taxAmount),
    lineDiscount: line.lineDiscount,
  }));
  const backordered = roundQty(lineViews.reduce((sum, line) => sum + line.backordered, 0));
  const expected = backordered > 0 ? await incomingFor(waiting.lines.map((entry) => entry.productId)) : null;
  const settings = await getSettingsLean();
  const today = businessDay(new Date(), resolveTimeZone(settings.general?.timezone));

  return {
    id: order._id,
    number: order.number,
    status: order.status,
    locationId: order.locationId,
    locationName: row.locationName,
    shipFromLocationId: order.shipFromLocationId,
    shipFromName: order.shipFromLocationId ? (names.get(order.shipFromLocationId)?.name ?? null) : null,
    customerId: order.customerId,
    customerName: row.customerName,
    contactId: order.contactId,
    customerPo: order.customerPo,
    deliveryAddress: order.deliveryAddress,
    promisedOn: order.promisedOn,
    daysLate: daysLate(order.promisedOn, today, order.status),
    invoiceMode: order.invoiceMode,
    reserveStock: order.reserveStock,
    quotationId: order.quotationId,
    quotationNumber: quotation?.number ?? null,
    accountRepId: order.accountRepId,
    accountRepName: row.repName ?? null,
    currency: order.currency,
    pricesIncludeTax: order.pricesIncludeTax,
    subtotal: order.subtotal,
    discountTotal: order.discountTotal,
    taxTotal: order.taxTotal,
    total: order.total,
    note: order.note,
    internalNote: order.internalNote,
    version: order.version,
    createdAt: order.createdAt.toISOString(),
    updatedAt: order.updatedAt.toISOString(),
    lines: lineViews,
    figures: {
      ordered: facts.ordered,
      delivered: facts.delivered,
      invoiced: roundQty(lines.reduce((sum, line) => sum + line.qtyInvoiced, 0)),
      backordered,
      invoicedAmount: roundQty(invoices.reduce((sum, invoice) => sum + invoice.total, 0)),
      balanceDue: roundQty(invoices.reduce((sum, invoice) => sum + invoice.due, 0)),
    },
    deliveries: deliverySummary,
    invoices: invoices.map((invoice) => ({ saleId: invoice.id, number: invoice.number, soldAt: invoice.soldAt.toISOString(), total: invoice.total, due: invoice.due, status: invoice.status, paymentStatus: invoice.paymentStatus })),
    history: order.events,
    actions: [...orderActions(facts)],
    overCreditBy: overCreditBy({ total: order.total }, { creditLimit: Number(row.creditLimit ?? 0), due: Number(row.balanceDue ?? 0) }),
    waiting: backordered > 0 ? { units: backordered, expected } : null,
  };
}

/** The soonest open purchase order line for any of these products: its number and day, for "Expected 6 Dec on PO-0210". */
async function incomingFor(productIds: readonly string[]): Promise<{ poNumber: string; expectedOn: string | null } | null> {
  if (productIds.length === 0) return null;
  const [row] = await getDb()
    .select({ number: purchaseOrders.number, expectedDate: purchaseOrders.expectedDate })
    .from(purchaseOrderLines)
    .innerJoin(purchaseOrders, eq(purchaseOrders._id, purchaseOrderLines.purchaseOrderId))
    .where(and(inArray(purchaseOrderLines.productId, [...new Set(productIds)]), inArray(purchaseOrders.status, ["sent", "partially_received"]), sql`${purchaseOrderLines.quantity} > ${purchaseOrderLines.receivedQuantity}`))
    .orderBy(sql`${purchaseOrders.expectedDate} asc nulls last`, asc(purchaseOrders.number))
    .limit(1);
  return row ? { poNumber: row.number, expectedOn: row.expectedDate ? row.expectedDate.toISOString().slice(0, 10) : null } : null;
}

export interface DeliveryView extends DeliverySummary {
  note: string | null;
  receivedBy: string | null;
  signature: string | null;
  proofFiles: Array<{ name: string; url: string }>;
  proofNote: string | null;
  dispatchedAt: string | null;
  deliveredAt: string | null;
  cancelledAt: string | null;
  customerId: string;
  lines: Array<{ id: string; orderLineId: string; productId: string; variantId: string | null; name: string; sku: string | null; qty: number; bin: string | null }>;
  actions: string[];
  history: SalesOrderEventJson[];
  closesOrder: boolean;
  /** For the printed note (COM-SO6): where it goes, the buyer's PO, who issued it, and what is still to come. */
  deliverTo: string | null;
  customerPo: string | null;
  businessName: string;
  stillToCome: Array<{ name: string; qty: number }>;
}

export async function readDelivery(id: string, scope: Scope): Promise<DeliveryView> {
  const deliveryId = requireId(id, "Delivery");
  const db = getDb();
  const [summary] = await deliverySummaries(eq(deliveries._id, deliveryId), { limit: 1 });
  if (!summary) throw new NotFoundError("Delivery");
  const [order] = await db.select({ locationId: salesOrders.locationId, customerId: salesOrders.customerId, deliveryAddress: salesOrders.deliveryAddress, customerPo: salesOrders.customerPo }).from(salesOrders).where(eq(salesOrders._id, summary.orderId)).limit(1);
  if (!order) throw new NotFoundError("Delivery");
  assertScope(order.locationId, scope, "Delivery");
  const [delivery] = await db.select().from(deliveries).where(eq(deliveries._id, deliveryId)).limit(1);
  const rows = await db
    .select({ line: deliveryLines, name: salesOrderLines.name, sku: salesOrderLines.sku })
    .from(deliveryLines)
    .innerJoin(salesOrderLines, eq(salesOrderLines._id, deliveryLines.orderLineId))
    .where(eq(deliveryLines.deliveryId, deliveryId))
    .orderBy(asc(salesOrderLines.position));
  const orderLines = await orderLinesOf(summary.orderId, db);
  const thisUnits = new Map(rows.map(({ line }) => [line.orderLineId, line.qty]));
  const stillToCome = orderLines
    .map((line) => ({ name: line.name, qty: roundQty(line.qty - line.qtyDelivered - (delivery!.status === "ready" ? (thisUnits.get(line._id) ?? 0) : 0)) }))
    .filter((entry) => entry.qty > 0);
  const settings = await getSettingsLean();
  return {
    ...summary,
    deliverTo: order.deliveryAddress,
    customerPo: order.customerPo,
    businessName: settings.general?.storeName ?? "",
    stillToCome,
    note: delivery!.note,
    receivedBy: delivery!.receivedBy,
    signature: delivery!.signature,
    proofFiles: delivery!.proofFiles,
    proofNote: delivery!.proofNote,
    dispatchedAt: delivery!.dispatchedAt?.toISOString() ?? null,
    deliveredAt: delivery!.deliveredAt?.toISOString() ?? null,
    cancelledAt: delivery!.cancelledAt?.toISOString() ?? null,
    customerId: order.customerId,
    lines: rows.map(({ line, name, sku }) => ({ id: line._id, orderLineId: line.orderLineId, productId: line.productId, variantId: line.variantId, name, sku, qty: line.qty, bin: line.bin })),
    actions: [...deliveryActions(delivery!.status, delivery!.method)],
    history: delivery!.events,
    closesOrder: delivery!.closesOrder,
  };
}

export interface BackorderGroup {
  productId: string;
  variantId: string | null;
  name: string;
  sku: string | null;
  waiting: number;
  orders: number;
  inStock: number;
  incoming: { qty: number; poNumber: string; expectedOn: string | null } | null;
  rows: Array<{ orderId: string; orderNumber: string; orderLineId: string; customerName: string; waiting: number; promisedOn: string | null; ageDays: number; canDeliver: boolean; locationId: string }>;
}

/** COM-SO7: what customers wait for, by product: oldest promise first. */
export async function listBackorders(query: { search?: string; locationId?: string; readyOnly?: boolean }, scope: Scope): Promise<{ groups: BackorderGroup[] }> {
  const db = getDb();
  const ids = scopeFilterIds(scope);
  const orders = await db
    .select()
    .from(salesOrders)
    .where(and(inArray(salesOrders.status, toDeliver), ids === null ? undefined : ids.length ? inArray(salesOrders.locationId, [...ids]) : sql`false`, query.locationId ? eq(salesOrders.locationId, query.locationId) : undefined))
    .limit(1000);
  if (orders.length === 0) return { groups: [] };
  const lines = await db.select().from(salesOrderLines).where(inArray(salesOrderLines.orderId, orders.map((order) => order._id)));
  const waiting = await waitingOf(orders, lines);
  if (waiting.lines.length === 0) return { groups: [] };

  const lineById = new Map(lines.map((line) => [line._id, line]));
  const orderById = new Map(orders.map((order) => [order._id, order]));
  const customerIds = [...new Set(orders.map((order) => order.customerId))];
  const customerRows = await db.select({ id: customers._id, name: customers.name }).from(customers).where(inArray(customers._id, customerIds));
  const customerName = new Map(customerRows.map((row) => [row.id, row.name]));
  const productIds = [...new Set(waiting.lines.map((entry) => entry.productId))];
  const productRows = await db.select({ id: products._id, name: products.name, sku: products.sku }).from(products).where(inArray(products._id, productIds));
  const productOf = new Map(productRows.map((row) => [row.id, row]));
  const levels = await db
    .select({ productId: stockLevels.productId, variantId: stockLevels.variantId, locationId: stockLevels.locationId, onHand: stockLevels.onHand, reserved: stockLevels.reserved })
    .from(stockLevels)
    .where(inArray(stockLevels.productId, productIds));
  const freeAt = new Map<string, number>();
  for (const level of levels) freeAt.set(`${itemKey(level)}|${level.locationId}`, Math.max(0, roundQty(level.onHand - level.reserved)));
  const settings = await getSettingsLean();
  const today = businessDay(new Date(), resolveTimeZone(settings.general?.timezone));

  const groups = new Map<string, BackorderGroup>();
  for (const entry of waiting.lines) {
    const line = lineById.get(entry.orderLineId)!;
    const order = orderById.get(entry.orderId)!;
    const product = productOf.get(entry.productId);
    const key = itemKey(entry);
    const group =
      groups.get(key) ??
      ({ productId: entry.productId, variantId: entry.variantId, name: line.name, sku: line.sku ?? product?.sku ?? null, waiting: 0, orders: 0, inStock: 0, incoming: null, rows: [] } as BackorderGroup);
    const free = freeAt.get(`${key}|${entry.stockAt}`) ?? 0;
    group.waiting = roundQty(group.waiting + entry.waiting);
    group.rows.push({
      orderId: order._id,
      orderNumber: order.number,
      orderLineId: line._id,
      customerName: customerName.get(order.customerId) ?? "",
      waiting: entry.waiting,
      promisedOn: order.promisedOn,
      ageDays: Math.max(0, Math.round((Date.parse(`${today}T00:00:00Z`) - Date.parse(`${order.createdAt.toISOString().slice(0, 10)}T00:00:00Z`)) / 86_400_000)),
      canDeliver: free >= entry.waiting,
      locationId: entry.stockAt,
    });
    groups.set(key, group);
  }
  const term = query.search?.trim().toLowerCase();
  const out: BackorderGroup[] = [];
  for (const group of groups.values()) {
    if (term && !group.name.toLowerCase().includes(term) && !(group.sku ?? "").toLowerCase().includes(term)) continue;
    group.rows.sort((a, b) => ((a.promisedOn ?? "9999") < (b.promisedOn ?? "9999") ? -1 : (a.promisedOn ?? "9999") > (b.promisedOn ?? "9999") ? 1 : a.orderNumber < b.orderNumber ? -1 : 1));
    group.orders = new Set(group.rows.map((row) => row.orderId)).size;
    group.inStock = roundQty([...new Set(group.rows.map((row) => row.locationId))].reduce((sum, locationId) => sum + (freeAt.get(`${group.productId}|${group.variantId ?? ""}|${locationId}`) ?? 0), 0));
    if (query.readyOnly && !group.rows.some((row) => row.canDeliver)) continue;
    out.push(group);
  }
  const incomingRows = out.length
    ? await db
        .select({ productId: purchaseOrderLines.productId, qty: sql<number>`sum(${purchaseOrderLines.quantity} - ${purchaseOrderLines.receivedQuantity})`.mapWith(Number), poNumber: sql<string>`min(${purchaseOrders.number})`, expected: sql<Date | null>`min(${purchaseOrders.expectedDate})` })
        .from(purchaseOrderLines)
        .innerJoin(purchaseOrders, eq(purchaseOrders._id, purchaseOrderLines.purchaseOrderId))
        .where(and(inArray(purchaseOrderLines.productId, out.map((group) => group.productId)), inArray(purchaseOrders.status, ["sent", "partially_received"]), sql`${purchaseOrderLines.quantity} > ${purchaseOrderLines.receivedQuantity}`))
        .groupBy(purchaseOrderLines.productId)
    : [];
  const incoming = new Map(incomingRows.map((row) => [row.productId, row]));
  for (const group of out) {
    const row = incoming.get(group.productId);
    if (row && row.qty > 0) group.incoming = { qty: roundQty(row.qty), poNumber: row.poNumber, expectedOn: row.expected ? new Date(row.expected).toISOString().slice(0, 10) : null };
  }
  out.sort((a, b) => ((a.rows[0]?.promisedOn ?? "9999") < (b.rows[0]?.promisedOn ?? "9999") ? -1 : 1));
  return { groups: out };
}

/** For the delivery sheet (COM-SO4): what each order line has left, where it can come from, and how many are here. */
export async function deliveryOptions(orderId: string, scope: Scope): Promise<{
  fromLocationId: string;
  warehouses: Array<{ id: string; name: string; kind: string }>;
  lines: Array<{ orderLineId: string; productId: string; variantId: string | null; name: string; sku: string | null; left: number; available: number; bin: string | null }>;
}> {
  const id = requireId(orderId, "Sales order");
  const db = getDb();
  const [order] = await db.select().from(salesOrders).where(eq(salesOrders._id, id)).limit(1);
  if (!order) throw new NotFoundError("Sales order");
  assertScope(order.locationId, scope);
  const lines = await orderLinesOf(id, db);
  const pendingRows = await db
    .select({ orderLineId: deliveryLines.orderLineId, qty: sql<number>`sum(${deliveryLines.qty})`.mapWith(Number) })
    .from(deliveryLines)
    .innerJoin(deliveries, eq(deliveries._id, deliveryLines.deliveryId))
    .where(and(eq(deliveries.orderId, id), eq(deliveries.status, "ready")))
    .groupBy(deliveryLines.orderLineId);
  const pending = new Map(pendingRows.map((row) => [row.orderLineId, row.qty]));
  const fromLocationId = order.shipFromLocationId ?? order.locationId;
  const levels = await db
    .select({ productId: stockLevels.productId, variantId: stockLevels.variantId, onHand: stockLevels.onHand, reserved: stockLevels.reserved, bin: stockLevels.bin })
    .from(stockLevels)
    .where(and(eq(stockLevels.locationId, fromLocationId), inArray(stockLevels.productId, [...new Set(lines.map((line) => line.productId))])));
  const levelOf = new Map(levels.map((level) => [itemKey(level), level]));
  const held = (await heldByOrder([id], db)).get(id) ?? new Map<string, number>();
  const places = await db
    .select({ id: locations._id, name: locations.name, kind: sql<string>`'branch'` })
    .from(locations)
    .where(and(eq(locations.isActive, true), eq(locations.stocksInventory, true)))
    .orderBy(asc(locations.name));
  return {
    fromLocationId,
    warehouses: places,
    lines: lines
      .map((line) => {
        const level = levelOf.get(itemKey(line));
        const left = Math.max(0, roundQty(line.qty - line.qtyDelivered - (pending.get(line._id) ?? 0)));
        const available = level ? Math.max(0, roundQty(level.onHand - (level.reserved - (held.get(itemKey(line)) ?? 0)))) : 0;
        return { orderLineId: line._id, productId: line.productId, variantId: line.variantId, name: line.name, sku: line.sku, left, available, bin: level?.bin ?? null };
      })
      .filter((line) => line.left > 0),
  };
}

