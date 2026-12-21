import { and, desc, eq, inArray, ne, sql } from "drizzle-orm";
import { getDb } from "@/lib/pg/client";
import { b2bRequests, customerContacts, portalUsers, quotations, salesOrderLines, salesOrders, type B2bRequestKind, type B2bRequestStatus, type SalesOrderStatus } from "@/lib/pg/schema";
import { withTransaction } from "@/lib/pg/transaction";
import { ConflictError, NotFoundError } from "../api/errors";
import { businessDay, resolveTimeZone } from "../dates/business-time";
import { isValidId } from "../ids";
import { createQuotation, transitionQuotation, type QuotationActor } from "../sales/quotations/quotations";
import { getSettingsLean } from "../settings/settings-store";
import { branchForCustomer } from "./b2b-catalogue";
import { notify } from "./b2b-orders";

/**
 * CG3 W3-T10 (COM-B1 Orders tab; COM-B8): the business's side of a company's B2B traffic: its requests (orders that waited
 * for an approver, quote requests) and its orders, and answering a quote request with a quotation (`customers.edit`
 * and `quotations.create` to answer; the quotation is made and sent by the member, so it follows the sales module's own
 * rules and appears in the company's portal under Quotes).
 */

const num = (value: unknown): number => Number(value ?? 0);

export interface CompanyRequestRow {
  id: string;
  number: string;
  kind: B2bRequestKind;
  status: B2bRequestStatus;
  placedBy: string;
  createdAt: string;
  total: number;
  overBy: number;
  currency: string;
  lineCount: number;
  quotationId: string | null;
  quotationNumber: string | null;
  orderId: string | null;
}

export async function listCompanyRequests(customerIdRaw: string): Promise<{ items: CompanyRequestRow[] }> {
  if (!isValidId(customerIdRaw)) throw new NotFoundError("Customer");
  const rows = await getDb()
    .select({ request: b2bRequests, name: customerContacts.name })
    .from(b2bRequests)
    .innerJoin(portalUsers, eq(portalUsers._id, b2bRequests.portalUserId))
    .innerJoin(customerContacts, eq(customerContacts._id, portalUsers.contactId))
    .where(eq(b2bRequests.customerId, customerIdRaw.toLowerCase()))
    .orderBy(desc(b2bRequests.createdAt))
    .limit(200);
  const quotationIds = rows.map(({ request }) => request.quotationId).filter((id): id is string => Boolean(id));
  const numbers = quotationIds.length ? new Map((await getDb().select({ id: quotations._id, number: quotations.number }).from(quotations).where(inArray(quotations._id, quotationIds))).map((row) => [row.id, row.number])) : new Map<string, string>();
  return {
    items: rows.map(({ request, name }) => ({
      id: request._id,
      number: request.number,
      kind: request.kind,
      status: request.status,
      placedBy: name,
      createdAt: request.createdAt.toISOString(),
      total: num(request.total),
      overBy: num(request.overBy),
      currency: request.currency,
      lineCount: request.lines.length,
      quotationId: request.quotationId,
      quotationNumber: request.quotationId ? (numbers.get(request.quotationId) ?? null) : null,
      orderId: request.orderId,
    })),
  };
}

export interface CompanyOrderRow {
  id: string;
  number: string;
  status: SalesOrderStatus;
  createdAt: string;
  customerPo: string | null;
  placedBy: string | null;
  total: number;
  currency: string;
  ordered: number;
  delivered: number;
}

/** The company's orders for the Orders tab of its record (every channel, drafts included: staff see all). */
export async function listCompanyOrders(customerIdRaw: string): Promise<{ items: CompanyOrderRow[] }> {
  if (!isValidId(customerIdRaw)) throw new NotFoundError("Customer");
  const customerId = customerIdRaw.toLowerCase();
  const db = getDb();
  const rows = await db
    .select({ order: salesOrders, placedBy: customerContacts.name })
    .from(salesOrders)
    .leftJoin(customerContacts, eq(customerContacts._id, salesOrders.contactId))
    .where(and(eq(salesOrders.customerId, customerId), ne(salesOrders.status, "cancelled")))
    .orderBy(desc(salesOrders.createdAt), desc(salesOrders._id))
    .limit(100);
  const sums = rows.length
    ? await db
        .select({ orderId: salesOrderLines.orderId, ordered: sql<string>`sum(${salesOrderLines.qty})`, delivered: sql<string>`sum(${salesOrderLines.qtyDelivered})` })
        .from(salesOrderLines)
        .where(inArray(salesOrderLines.orderId, rows.map((row) => row.order._id)))
        .groupBy(salesOrderLines.orderId)
    : [];
  const by = new Map(sums.map((row) => [row.orderId, row]));
  return {
    items: rows.map(({ order, placedBy }) => ({
      id: order._id,
      number: order.number,
      status: order.status,
      createdAt: order.createdAt.toISOString(),
      customerPo: order.customerPo,
      placedBy,
      total: num(order.total),
      currency: order.currency,
      ordered: num(by.get(order._id)?.ordered),
      delivered: num(by.get(order._id)?.delivered),
    })),
  };
}

/**
 * Answers a quote request: makes a quotation at the company's prices from the request's lines, sends it, and links it
 * to the request (`quotation_id`). The company reads it under Quotes and may accept it there. A request is answered
 * once (409); change the quotation itself afterwards.
 */
export async function makeQuotationFromRequest(requestIdRaw: string, input: { validUntil?: string | null }, actor: QuotationActor): Promise<{ quotationId: string; number: string }> {
  if (!isValidId(requestIdRaw)) throw new NotFoundError("Request");
  const id = requestIdRaw.toLowerCase();
  const [request] = await getDb().select().from(b2bRequests).where(and(eq(b2bRequests._id, id), eq(b2bRequests.kind, "quote"))).limit(1);
  if (!request) throw new NotFoundError("Request");
  if (request.quotationId) throw new ConflictError("This request was already answered with a quotation");
  const settings = await getSettingsLean();
  const todayDay = businessDay(new Date(), resolveTimeZone(settings.general?.timezone));
  const until = input.validUntil && /^\d{4}-\d{2}-\d{2}$/.test(input.validUntil) ? input.validUntil : new Date(new Date(`${todayDay}T00:00:00Z`).getTime() + 15 * 86_400_000).toISOString().slice(0, 10);
  const locationId = await branchForCustomer(request.customerId);
  const quotation = await createQuotation(
    {
      locationId,
      customerId: request.customerId,
      validUntil: until,
      lines: request.lines.map((line) => ({ productId: line.productId, variantId: line.variantId, qty: line.qty })),
      note: [request.customerPo ? `Customer PO ${request.customerPo}` : null, request.note].filter(Boolean).join(" · ") || undefined,
      send: false,
      requestKey: `b2bq_${id}`,
    },
    actor,
  );
  const claimed = await withTransaction("b2b.request.quoted", async (tx) => {
    const done = await tx.update(b2bRequests).set({ quotationId: quotation._id, updatedAt: new Date() }).where(and(eq(b2bRequests._id, id), sql`${b2bRequests.quotationId} is null`)).returning({ id: b2bRequests._id });
    return done.length === 1;
  });
  if (!claimed) throw new ConflictError("This request was already answered with a quotation");
  await transitionQuotation(quotation._id, "send", actor);
  const [buyer] = await getDb()
    .select({ email: customerContacts.email, name: customerContacts.name })
    .from(portalUsers)
    .innerJoin(customerContacts, eq(customerContacts._id, portalUsers.contactId))
    .where(eq(portalUsers._id, request.portalUserId))
    .limit(1);
  await notify(buyer?.email ?? null, `Quote ${quotation.number} is ready`, [`Your request ${request.number} was answered: quote ${quotation.number}, valid until ${until}.`, "Sign in to the ordering page and open Quotes to accept it."]);
  return { quotationId: quotation._id, number: quotation.number };
}
