import { and, asc, desc, eq, inArray, ne, sql } from "drizzle-orm";
import { getDb } from "@/lib/pg/client";
import {
  b2bCarts,
  b2bRequests,
  customerContacts,
  customers,
  deliveries,
  priceListAssignments,
  priceLists,
  quotationLines,
  quotations,
  saleReturns,
  sales,
  salesOrderLines,
  salesOrders,
  type B2bLineJson,
  type SalesOrderStatus,
  type SalesDeliveryStatus,
} from "@/lib/pg/schema";
import { AGING_BUCKETS, daysBetween, type AgingAmounts } from "../accounting/aging";
import { ApiError, ConflictError, NotFoundError, ValidationError } from "../api/errors";
import { audit, createSystemAuditContext } from "../audit";
import { isValidId } from "../ids";
import { receivablesAging } from "../receivables/statements";
import { transitionQuotation } from "../sales/quotations/quotations";
import { getSettingsLean } from "../settings/settings-store";
import { businessDay, resolveTimeZone } from "../dates/business-time";
import { approvalVerdict, businessCurrency, orderSteps, requestNumberOf } from "./b2b-rules";
import { requireB2bSession, type B2bKey, type B2bSession } from "./b2b-session";
import { approversOf, limitsOf, makeOrder, nextRequestSeq, notify } from "./b2b-orders";
import { withTransaction } from "@/lib/pg/transaction";

/**
 * CG3 W3-T10 (COM-B3, COM-B8, COM-B9, COM-B10): what a signed-in B2B user reads (home, orders, quotes, statement) and the
 * two things they do beyond ordering: accept a quote and pay invoices. Every read is for the session's own company
 * (the company is the session's, never a request's); every role reads, `order` rights decide accepting and paying.
 */

const SYSTEM_VIEWER = { userId: "system", name: "System", scope: { locationIds: null, registerIds: null }, permissions: [] as string[] };
const num = (value: unknown): number => Number(value ?? 0);

function idOf(value: unknown, what: string): string {
  if (typeof value !== "string" || !isValidId(value)) throw new NotFoundError(what);
  return value.toLowerCase();
}

async function today(): Promise<string> {
  const settings = await getSettingsLean();
  return businessDay(new Date(), resolveTimeZone(settings.general?.timezone));
}

/** The day an invoice falls due: its day plus the company's payment terms. */
function dueDay(soldAt: Date, termsDays: number, timeZoneDay: (at: Date) => string): string {
  const base = new Date(`${timeZoneDay(soldAt)}T00:00:00Z`);
  base.setUTCDate(base.getUTCDate() + termsDays);
  return base.toISOString().slice(0, 10);
}

// ── Orders ───────────────────────────────────────────────────────────────────

export interface B2bOrderRow {
  id: string;
  number: string;
  status: SalesOrderStatus;
  createdAt: string;
  customerPo: string | null;
  placedBy: string | null;
  ordered: number;
  delivered: number;
  total: number;
  currency: string;
}

export async function listOrders(key: B2bKey, query: { status?: SalesOrderStatus | null; placedBy?: string | null } = {}): Promise<{ items: B2bOrderRow[] }> {
  const session = await requireB2bSession(key);
  const db = getDb();
  const rows = await db
    .select({ order: salesOrders, placedBy: customerContacts.name })
    .from(salesOrders)
    .leftJoin(customerContacts, eq(customerContacts._id, salesOrders.contactId))
    .where(and(eq(salesOrders.customerId, session.customerId), ne(salesOrders.status, "draft"), query.status ? eq(salesOrders.status, query.status) : undefined, query.placedBy && isValidId(query.placedBy) ? eq(salesOrders.contactId, query.placedBy.toLowerCase()) : undefined))
    .orderBy(desc(salesOrders.createdAt), desc(salesOrders._id))
    .limit(100);
  const totals = rows.length
    ? await db
        .select({ orderId: salesOrderLines.orderId, ordered: sql<string>`sum(${salesOrderLines.qty})`, delivered: sql<string>`sum(${salesOrderLines.qtyDelivered})` })
        .from(salesOrderLines)
        .where(inArray(salesOrderLines.orderId, rows.map((row) => row.order._id)))
        .groupBy(salesOrderLines.orderId)
    : [];
  const sums = new Map(totals.map((row) => [row.orderId, { ordered: num(row.ordered), delivered: num(row.delivered) }]));
  return {
    items: rows.map(({ order, placedBy }) => ({
      id: order._id,
      number: order.number,
      status: order.status,
      createdAt: order.createdAt.toISOString(),
      customerPo: order.customerPo,
      placedBy,
      ordered: sums.get(order._id)?.ordered ?? 0,
      delivered: sums.get(order._id)?.delivered ?? 0,
      total: num(order.total),
      currency: order.currency,
    })),
  };
}

export interface B2bOrderDetail extends B2bOrderRow {
  deliveryAddress: string | null;
  promisedOn: string | null;
  steps: Array<{ id: string; state: "done" | "current" | "later" }>;
  lines: Array<{ name: string; sku: string | null; ordered: number; delivered: number; stillToCome: number; unitPrice: number }>;
  deliveries: Array<{ id: string; number: string; status: SalesDeliveryStatus; deliveredAt: string | null; deliveryOn: string | null; signed: boolean }>;
  invoices: Array<{ id: string; number: string; total: number; due: number; status: string }>;
  /** The order was held for an approver and approved (the tracker shows "Approved"). */
  approved: boolean;
  /** The lines as cart lines, for "Order again". */
  again: Array<{ productId: string; variantId: string | null; qty: number; sku: string | null; name: string }>;
}

export async function readOrder(key: B2bKey, orderIdRaw: string): Promise<B2bOrderDetail> {
  const session = await requireB2bSession(key);
  const id = idOf(orderIdRaw, "Order");
  const db = getDb();
  const [row] = await db
    .select({ order: salesOrders, placedBy: customerContacts.name })
    .from(salesOrders)
    .leftJoin(customerContacts, eq(customerContacts._id, salesOrders.contactId))
    .where(and(eq(salesOrders._id, id), eq(salesOrders.customerId, session.customerId), ne(salesOrders.status, "draft")))
    .limit(1);
  if (!row) throw new NotFoundError("Order");
  const order = row.order;
  const [lines, trips, approvals] = await Promise.all([
    db.select().from(salesOrderLines).where(eq(salesOrderLines.orderId, id)).orderBy(asc(salesOrderLines.position)),
    db.select().from(deliveries).where(and(eq(deliveries.orderId, id), ne(deliveries.status, "cancelled"))).orderBy(asc(deliveries.createdAt)),
    db.select({ id: b2bRequests._id }).from(b2bRequests).where(and(eq(b2bRequests.orderId, id), eq(b2bRequests.status, "approved"))).limit(1),
  ]);
  const saleIds = [...new Set(trips.map((trip) => trip.invoiceSaleId).filter((value): value is string => Boolean(value)))];
  const invoices = saleIds.length ? await db.select({ id: sales._id, number: sales.number, total: sales.total, due: sales.due, status: sales.paymentStatus }).from(sales).where(inArray(sales._id, saleIds)) : [];
  const ordered = lines.reduce((sum, line) => sum + num(line.qty), 0);
  const delivered = lines.reduce((sum, line) => sum + num(line.qtyDelivered), 0);
  return {
    id: order._id,
    number: order.number,
    status: order.status,
    createdAt: order.createdAt.toISOString(),
    customerPo: order.customerPo,
    placedBy: row.placedBy,
    ordered,
    delivered,
    total: num(order.total),
    currency: order.currency,
    deliveryAddress: order.deliveryAddress,
    promisedOn: order.promisedOn,
    approved: approvals.length > 0,
    steps: orderSteps({ status: order.status, approvedByPerson: approvals.length > 0, delivered, ordered, invoiced: invoices.length > 0 }),
    lines: lines.map((line) => ({ name: line.name, sku: line.sku, ordered: num(line.qty), delivered: num(line.qtyDelivered), stillToCome: Math.max(0, num(line.qty) - num(line.qtyDelivered)), unitPrice: num(line.unitPrice) })),
    deliveries: trips.map((trip) => ({ id: trip._id, number: trip.number, status: trip.status, deliveredAt: trip.deliveredAt ? trip.deliveredAt.toISOString() : null, deliveryOn: trip.deliveryOn, signed: trip.proofFiles.length > 0 })),
    invoices: invoices.map((invoice) => ({ id: invoice.id, number: invoice.number, total: num(invoice.total), due: num(invoice.due), status: invoice.status })),
    again: lines.map((line) => ({ productId: line.productId, variantId: line.variantId, qty: num(line.qty), sku: line.sku, name: line.name })),
  };
}

// ── Home ─────────────────────────────────────────────────────────────────────

export interface B2bHome {
  company: { id: string; name: string };
  contact: { name: string };
  role: B2bSession["role"];
  attention: { approvalsWaiting: number; cartCount: number; overdueInvoices: number };
  balance: { due: number; invoices: number; overdue: number; overdueAmount: number; currency: string };
  recentOrders: B2bOrderRow[];
  prices: { listNames: string[]; tierFromQty: number | null };
}

async function openInvoices(session: B2bSession) {
  const db = getDb();
  const [customer] = await db.select({ terms: customers.paymentTermsDays }).from(customers).where(eq(customers._id, session.customerId)).limit(1);
  const settings = await getSettingsLean();
  const zone = resolveTimeZone(settings.general?.timezone);
  const rows = await db
    .select({ id: sales._id, number: sales.number, soldAt: sales.soldAt, total: sales.total, paid: sales.paidAmount, due: sales.due, currency: sales.currency, status: sales.paymentStatus })
    .from(sales)
    .where(and(eq(sales.customerId, session.customerId), ne(sales.status, "voided"), sql`${sales.due} > 0`))
    .orderBy(asc(sales.soldAt), asc(sales._id))
    .limit(200);
  const todayDay = businessDay(new Date(), zone);
  return rows.map((row) => {
    const dueOn = dueDay(row.soldAt, customer?.terms ?? 0, (at) => businessDay(at, zone));
    return { ...row, total: num(row.total), paid: num(row.paid), due: num(row.due), dueOn, lateDays: Math.max(0, daysBetween(dueOn, todayDay)) };
  });
}

export async function b2bHome(key: B2bKey): Promise<B2bHome> {
  const session = await requireB2bSession(key);
  const db = getDb();
  const [orders, invoices, cart, waiting, lists, settings] = await Promise.all([
    listOrders(key),
    openInvoices(session),
    db.select({ lines: b2bCarts.lines }).from(b2bCarts).where(eq(b2bCarts.portalUserId, session.portalUserId)).limit(1),
    session.role === "approver" ? db.select({ total: sql<number>`count(*)::int` }).from(b2bRequests).where(and(eq(b2bRequests.customerId, session.customerId), eq(b2bRequests.kind, "order"), eq(b2bRequests.status, "awaiting_approval"))) : Promise.resolve([{ total: 0 }]),
    db
      .select({ name: priceLists.name })
      .from(priceListAssignments)
      .innerJoin(priceLists, eq(priceLists._id, priceListAssignments.priceListId))
      .where(and(eq(priceListAssignments.kind, "customer"), eq(priceListAssignments.target, session.customerId), sql`${priceListAssignments.removedAt} is null`, eq(priceLists.status, "active")))
      .limit(5)
      .catch(() => [] as Array<{ name: string }>),
    getSettingsLean(),
  ]);
  const overdue = invoices.filter((invoice) => invoice.lateDays > 0);
  return {
    company: { id: session.customerId, name: session.companyName },
    contact: { name: session.contactName },
    role: session.role,
    attention: { approvalsWaiting: Number(waiting[0]?.total ?? 0), cartCount: ((cart[0]?.lines ?? []) as B2bLineJson[]).length, overdueInvoices: overdue.length },
    balance: { due: invoices.reduce((sum, invoice) => sum + invoice.due, 0), invoices: invoices.length, overdue: overdue.length, overdueAmount: overdue.reduce((sum, invoice) => sum + invoice.due, 0), currency: businessCurrency(invoices[0]?.currency, settings) },
    recentOrders: orders.items.slice(0, 5),
    prices: { listNames: lists.map((list) => list.name), tierFromQty: null },
  };
}

// ── Quotes ───────────────────────────────────────────────────────────────────

export interface B2bQuoteRow {
  /** The quotation id, or the request id for a request not yet answered. */
  id: string;
  kind: "quotation" | "request";
  number: string;
  date: string;
  validUntil: string | null;
  total: number | null;
  currency: string;
  /** A quotation's status (`expired` derived), or `quote_requested`. */
  status: string;
}

export async function listQuotes(key: B2bKey): Promise<{ items: B2bQuoteRow[] }> {
  const session = await requireB2bSession(key);
  const db = getDb();
  const day = await today();
  const [quotes, requests] = await Promise.all([
    db
      .select()
      .from(quotations)
      .where(and(eq(quotations.customerId, session.customerId), inArray(quotations.status, ["sent", "accepted", "declined", "converted"])))
      .orderBy(desc(quotations.createdAt))
      .limit(100),
    db
      .select()
      .from(b2bRequests)
      .where(and(eq(b2bRequests.customerId, session.customerId), eq(b2bRequests.kind, "quote")))
      .orderBy(desc(b2bRequests.createdAt))
      .limit(100),
  ]);
  const answered = new Set(quotes.map((quote) => quote._id));
  const items: B2bQuoteRow[] = [
    ...quotes.map((quote) => ({ id: quote._id, kind: "quotation" as const, number: quote.number, date: quote.issuedOn, validUntil: quote.validUntil, total: num(quote.total), currency: quote.currency, status: quote.status === "sent" && quote.validUntil < day ? "expired" : quote.status })),
    ...requests.filter((request) => !request.quotationId || !answered.has(request.quotationId)).map((request) => ({ id: request._id, kind: "request" as const, number: request.number, date: request.createdAt.toISOString().slice(0, 10), validUntil: null, total: null, currency: request.currency, status: "quote_requested" })),
  ];
  items.sort((a, b) => (a.date < b.date ? 1 : -1));
  return { items };
}

export interface B2bQuoteDetail extends B2bQuoteRow {
  lines: Array<{ name: string; sku: string | null; qty: number; unitPrice: number; amount: number }>;
  subtotal: number;
  taxTotal: number;
  note: string | null;
  canAccept: boolean;
  /** Accepting needs an approver's agreement first (the total is over the buyer's limit). */
  needsApproval: boolean;
}

export async function readQuote(key: B2bKey, quoteIdRaw: string): Promise<B2bQuoteDetail> {
  const session = await requireB2bSession(key);
  const id = idOf(quoteIdRaw, "Quote");
  const [quote] = await getDb().select().from(quotations).where(and(eq(quotations._id, id), eq(quotations.customerId, session.customerId), inArray(quotations.status, ["sent", "accepted", "declined", "converted"]))).limit(1);
  if (!quote) throw new NotFoundError("Quote");
  const lines = await getDb().select().from(quotationLines).where(eq(quotationLines.quotationId, id)).orderBy(asc(quotationLines.position));
  const day = await today();
  const expired = quote.status === "sent" && quote.validUntil < day;
  const total = num(quote.total);
  return {
    id: quote._id,
    kind: "quotation",
    number: quote.number,
    date: quote.issuedOn,
    validUntil: quote.validUntil,
    total,
    currency: quote.currency,
    status: expired ? "expired" : quote.status,
    lines: lines.map((line) => ({ name: line.name, sku: line.sku, qty: num(line.qty), unitPrice: num(line.unitPrice), amount: num(line.amount) })),
    subtotal: num(quote.subtotal),
    taxTotal: num(quote.taxTotal),
    note: quote.note,
    canAccept: quote.status === "sent" && !expired && session.role !== "viewer",
    needsApproval: approvalVerdict(total, session.role, limitsOf(session)).needed,
  };
}

/** Accepts a sent quote: an order from the quotation's own prices, or a request for an approver when it is over the limit. */
export async function acceptQuote(key: B2bKey, quoteIdRaw: string): Promise<{ kind: "order"; number: string; confirmed: boolean } | { kind: "approval"; number: string; approvers: string[] }> {
  const session = await requireB2bSession(key, "order");
  const id = idOf(quoteIdRaw, "Quote");
  const [quote] = await getDb().select().from(quotations).where(and(eq(quotations._id, id), eq(quotations.customerId, session.customerId))).limit(1);
  if (!quote || !["sent", "accepted"].includes(quote.status)) throw new NotFoundError("Quote");
  if (quote.status === "sent") {
    if (quote.validUntil < (await today())) throw new ConflictError("This quote has expired: ask for a new one", { code: "QUOTATION_EXPIRED" });
  }
  const verdict = approvalVerdict(num(quote.total), session.role, limitsOf(session));
  if (verdict.needed) {
    const lines = await getDb().select().from(quotationLines).where(eq(quotationLines.quotationId, id)).orderBy(asc(quotationLines.position));
    const requestKey = `b2bqa_${session.portalUserId}_${id}`;
    const request = await withTransaction("b2b.quote.approval", async (tx) => {
      const [existing] = await tx.select().from(b2bRequests).where(eq(b2bRequests.requestKey, requestKey)).limit(1);
      if (existing) return existing;
      const seq = await nextRequestSeq(tx);
      const [row] = await tx
        .insert(b2bRequests)
        .values({ seq, number: requestNumberOf(seq), customerId: session.customerId, portalUserId: session.portalUserId, kind: "order", status: "awaiting_approval", lines: lines.map((line) => ({ productId: line.productId, variantId: line.variantId, qty: num(line.qty) })), currency: quote.currency, total: num(quote.total), overBy: verdict.overBy, customerPo: null, quotationId: id, requestKey })
        .returning();
      return row!;
    });
    const approvers = await approversOf(session.customerId);
    await Promise.all(approvers.map((approver) => notify(approver.email, `Order ${request.number} waits for your approval`, [`${session.contactName} accepted quote ${quote.number} for ${session.companyName}: ${quote.currency} ${num(quote.total).toFixed(2)}.`, "Sign in to the ordering page and open Approvals."])));
    return { kind: "approval", number: request.number, approvers: approvers.map((approver) => approver.name) };
  }
  if (quote.status === "sent") {
    await transitionQuotation(id, "accept", { userId: session.portalUserId, name: session.contactName, isOwner: false, scope: { locationIds: null, registerIds: null }, permissions: ["quotations.create"], audit: { ...createSystemAuditContext(), userName: session.contactName } as never });
  }
  const placed = await makeOrder({ customerId: session.customerId, contactId: session.contactId, lines: [], customerPo: null, requestedOn: null, note: null, deliveryAddress: null, requestKey: `b2bqo_${id}`, quotationId: id });
  return { kind: "order", number: placed.number, confirmed: placed.confirmed };
}

// ── Statement and paying ─────────────────────────────────────────────────────

export interface B2bStatement {
  currency: string;
  balanceDue: number;
  overdueAmount: number;
  credit: { available: number; limit: number };
  aging: Array<{ bucket: (typeof AGING_BUCKETS)[number]; amount: number }>;
  invoices: Array<{ id: string; number: string; date: string; dueOn: string; lateDays: number; total: number; paid: number; due: number }>;
  creditNotes: Array<{ id: string; number: string; date: string; total: number; saleNumber: string }>;
  payments: Array<{ id: string; number: string; date: string; amount: number }>;
  canPay: boolean;
  payOnline: boolean;
}

export async function readStatement(key: B2bKey): Promise<B2bStatement> {
  const session = await requireB2bSession(key);
  const db = getDb();
  const [invoices, aging, [customer], notes, payOnline, settings] = await Promise.all([
    openInvoices(session),
    receivablesAging(SYSTEM_VIEWER as never, { customerId: session.customerId }),
    db.select({ creditLimit: customers.creditLimit, balanceDue: customers.balanceDue }).from(customers).where(eq(customers._id, session.customerId)).limit(1),
    db.select({ id: saleReturns._id, number: saleReturns.number, total: saleReturns.total, saleNumber: saleReturns.saleNumber, createdAt: saleReturns.createdAt }).from(saleReturns).where(eq(saleReturns.customerId, session.customerId)).orderBy(desc(saleReturns.createdAt)).limit(50),
    Promise.resolve(false),
    getSettingsLean(),
  ]);
  const buckets: AgingAmounts = aging.rows[0]?.aging ?? ({ current: 0, d1_30: 0, d31_60: 0, d61_90: 0, over_90: 0, total: 0 } as AgingAmounts);
  const limit = num(customer?.creditLimit);
  const due = invoices.reduce((sum, invoice) => sum + invoice.due, 0);
  const overdueAmount = invoices.filter((invoice) => invoice.lateDays > 0).reduce((sum, invoice) => sum + invoice.due, 0);
  const paid = await db
    .select({ id: sales._id, number: sales.number, paid: sales.paidAmount, at: sales.paidAt })
    .from(sales)
    .where(and(eq(sales.customerId, session.customerId), ne(sales.status, "voided"), sql`${sales.paidAmount} > 0`, sql`${sales.paidAt} is not null`))
    .orderBy(desc(sales.paidAt))
    .limit(50);
  return {
    currency: businessCurrency(invoices[0]?.currency, settings),
    balanceDue: due,
    overdueAmount,
    credit: { available: Math.max(0, limit - num(customer?.balanceDue)), limit },
    aging: AGING_BUCKETS.map((bucket) => ({ bucket, amount: num(buckets[bucket]) })),
    invoices: invoices.map((invoice) => ({ id: invoice.id, number: invoice.number, date: invoice.soldAt.toISOString().slice(0, 10), dueOn: invoice.dueOn, lateDays: invoice.lateDays, total: invoice.total, paid: invoice.paid, due: invoice.due })),
    creditNotes: notes.map((note) => ({ id: note.id, number: note.number, date: note.createdAt.toISOString().slice(0, 10), total: num(note.total), saleNumber: note.saleNumber })),
    payments: paid.map((row) => ({ id: row.id, number: row.number, date: row.at!.toISOString().slice(0, 10), amount: num(row.paid) })),
    canPay: session.role !== "viewer",
    payOnline: Boolean(payOnline),
  };
}



/**
 * BT port wave 3: posmic made a pay link here (its online payments). Posify does not take payments online, by
 * decision: the portal's statement says `payOnline: false`, and paying from the portal answers 409.
 */
export async function payInvoices(key: B2bKey, _saleIds: readonly string[]): Promise<{ payUrl: string; amount: number; currency: string }> {
  await requireB2bSession(key, "order");
  throw new ApiError("This business does not take payments online", 409, "ONLINE_PAYMENTS_OFF");
}
