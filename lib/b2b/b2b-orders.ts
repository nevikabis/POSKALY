import { and, asc, desc, eq, inArray, ne, sql } from "drizzle-orm";
import { getDb } from "@/lib/pg/client";
import { withTransaction } from "@/lib/pg/transaction";
import {
  b2bCarts,
  b2bRequests,
  customerCompanyProfiles,
  customerContacts,
  customers,
  MAX_CART_LINES,
  portalUsers,
  products,
  quotations,
  salesOrders as salesOrdersTable,
  type B2bLineJson,
  type B2bRequestKind,
  type B2bRequestStatus,
  type DeliveryAddressJson,
} from "@/lib/pg/schema";
import { ConflictError, NotFoundError, ValidationError } from "../api/errors";
import { assertDocumentMoq } from "../wholesale/moq/moq-enforce"; // posify-cloud (BT W1, D-763)
import { audit, createSystemAuditContext } from "../audit";
import { brandedEmailHtml } from "../email/email-layout";
import { sendEmail } from "../email/email";
import { isValidId } from "../ids";
import { notificationTranslator } from "../notifications/notification-text";
import { confirmSalesOrder, convertQuotationToOrder, createSalesOrder } from "../sales-orders/order-store";
import { previewSalesOrder, type OrderPreview } from "../sales-orders/order-form";
import type { SalesOrderActor } from "../sales-orders/order-support";
import { transitionQuotation } from "../sales/quotations/quotations";
import { getSettingsLean } from "../settings/settings-store";
import { approvalVerdict, mergeLines, requestNumberOf, type ApprovalVerdict } from "./b2b-rules";
import { branchForCustomer } from "./b2b-catalogue";
import { requireB2bSession, type B2bKey, type B2bSession } from "./b2b-session";
import { isCreditHoldError } from "../wholesale/credit/credit-hold"; // posify-cloud (BT W2 Wholesale, D-764)

/**
 * CG3 W3-T10 (COM-B6, COM-B7; G13.3): the cart, placing an order, the approval an order over the buyer's limit waits
 * for, and asking for a quote.
 *
 * - **The cart** is one row a portal user (`b2b_carts`): item and quantity only. Every read prices it again through
 *   `previewSalesOrder`, so a price list that changed shows the new price and the order is made at that price (the
 *   order service prices as a quotation does; nothing the browser sends sets a price).
 * - **Placing** (`placeOrder`): a viewer cannot (403 B2B_ROLE_REFUSED). A buyer whose total is above the limit (their own,
 *   else the company's; approvers have none) does not make an order: a request `awaiting_approval` is made, the
 *   company's approvers are emailed, and the cart is emptied. Otherwise a sales order is made and confirmed at once
 *   (W3-T9: `createSalesOrder`, `confirmSalesOrder`, by the system as the actor); a company over its credit limit keeps
 *   the order a draft for staff to confirm (the page says "placed, waiting for confirmation").
 * - **Approving** (`decideApproval`): only an approver, only for their own company; the order is made at today's prices
 *   from the request's lines (the total may differ from when it was asked: the verdict does not look again). Rejecting
 *   needs a reason. Closed requests are never reopened (409).
 * - **Request numbers** `R-0001…` are the business's running number, taken inside the transaction under an advisory lock.
 */

const SYSTEM_ACTOR = (): SalesOrderActor => ({ audit: createSystemAuditContext(), userId: null, permissions: [], locationIds: null });

export interface CartLineView {
  productId: string;
  variantId: string | null;
  name: string;
  sku: string | null;
  imageUrl: string | null;
  qty: number;
  unitPrice: number;
  lineTotal: number;
  stock: { tracked: boolean; available: number; backordered: number };
}

export interface CartView {
  lines: CartLineView[];
  count: number;
  currency: string | null;
  subtotal: number;
  discountTotal: number;
  taxTotal: number;
  total: number;
  credit: { available: number; limit: number; overBy: number };
  approval: ApprovalVerdict & { approvers: string[] };
  customerPo: string | null;
  requestedOn: string | null;
  note: string | null;
  deliveryAddressId: string | null;
  addresses: DeliveryAddressJson[];
  canOrder: boolean;
}

function lineIds(lines: readonly B2bLineJson[]): B2bLineJson[] {
  if (lines.length > MAX_CART_LINES) throw new ValidationError({ lines: [`At most ${MAX_CART_LINES} lines`] });
  return lines.map((line) => {
    if (!isValidId(line.productId)) throw new NotFoundError("Product");
    const qty = Number(line.qty);
    if (!(Number.isFinite(qty) && qty > 0 && qty <= 1_000_000)) throw new ValidationError({ qty: ["A quantity above 0"] });
    return { productId: line.productId.toLowerCase(), variantId: line.variantId && isValidId(line.variantId) ? line.variantId.toLowerCase() : null, qty: Math.round(qty * 1e6) / 1e6 };
  });
}

async function cartRow(session: B2bSession) {
  const [row] = await getDb().select().from(b2bCarts).where(eq(b2bCarts.portalUserId, session.portalUserId)).limit(1);
  return row ?? null;
}

async function saveCart(session: B2bSession, patch: Partial<Pick<typeof b2bCarts.$inferInsert, "lines" | "customerPo" | "requestedOn" | "note" | "deliveryAddressId">>): Promise<void> {
  const now = new Date();
  await getDb()
    .insert(b2bCarts)
    .values({ portalUserId: session.portalUserId, customerId: session.customerId, ...patch })
    .onConflictDoUpdate({ target: [b2bCarts.portalUserId], set: { ...patch, updatedAt: now } });
}

/** The company's approvers' names, for "Orders over Br 50,000.00 need approval from Sara or Abel." */
export async function approversOf(customerId: string): Promise<Array<{ name: string; email: string | null; contactId: string }>> {
  const rows = await getDb()
    .select({ name: customerContacts.name, email: customerContacts.email, contactId: customerContacts._id })
    .from(portalUsers)
    .innerJoin(customerContacts, eq(customerContacts._id, portalUsers.contactId))
    .where(and(eq(portalUsers.customerId, customerId), eq(portalUsers.role, "approver"), eq(portalUsers.status, "active"), eq(customerContacts.isActive, true)))
    .orderBy(asc(customerContacts.name));
  return rows;
}

async function productNames(ids: readonly string[]) {
  if (ids.length === 0) return new Map<string, { name: string; sku: string | null; imageUrl: string | null }>();
  const rows = await getDb().select({ id: products._id, name: products.name, sku: products.sku, images: products.images }).from(products).where(inArray(products._id, [...ids]));
  return new Map(rows.map((row) => [row.id, { name: row.name, sku: row.sku ?? null, imageUrl: row.images?.[0] ?? null }]));
}

async function companyFacts(customerId: string) {
  const [row] = await getDb()
    .select({ creditLimit: customers.creditLimit, balanceDue: customers.balanceDue, addresses: customerCompanyProfiles.deliveryAddresses })
    .from(customers)
    .leftJoin(customerCompanyProfiles, eq(customerCompanyProfiles.customerId, customers._id))
    .where(eq(customers._id, customerId))
    .limit(1);
  if (!row) throw new NotFoundError("Customer");
  return { creditLimit: Number(row.creditLimit ?? 0), balanceDue: Number(row.balanceDue ?? 0), addresses: row.addresses ?? [] };
}

export function limitsOf(session: B2bSession) {
  return { userLimit: session.approvalOver, companyLimit: session.companyApprovalOver };
}

async function priced(session: B2bSession, lines: readonly B2bLineJson[]): Promise<OrderPreview | null> {
  if (lines.length === 0) return null;
  const locationId = await branchForCustomer(session.customerId);
  return previewSalesOrder({ locationId, customerId: session.customerId, lines: lines.map((line) => ({ productId: line.productId, variantId: line.variantId, qty: line.qty })) }, SYSTEM_ACTOR());
}

export async function readCart(key: B2bKey): Promise<CartView> {
  const session = await requireB2bSession(key);
  return cartViewOf(session);
}

async function cartViewOf(session: B2bSession): Promise<CartView> {
  const row = await cartRow(session);
  const lines = (row?.lines ?? []) as B2bLineJson[];
  const [preview, names, facts, approvers] = await Promise.all([priced(session, lines), productNames(lines.map((line) => line.productId)), companyFacts(session.customerId), approversOf(session.customerId)]);
  const views: CartLineView[] = lines.map((line, index) => {
    const priceLine = preview?.lines[index];
    const name = names.get(line.productId);
    return {
      productId: line.productId,
      variantId: line.variantId,
      name: name?.name ?? "Item",
      sku: name?.sku ?? null,
      imageUrl: name?.imageUrl ?? null,
      qty: line.qty,
      unitPrice: priceLine?.unitPrice ?? 0,
      lineTotal: (priceLine?.amount ?? 0) + (priceLine?.taxAmount ?? 0),
      stock: { tracked: priceLine?.stock.tracked ?? false, available: priceLine?.stock.available ?? 0, backordered: priceLine?.stock.backordered ?? 0 },
    };
  });
  const total = preview?.total ?? 0;
  return {
    lines: views,
    count: lines.reduce((sum, line) => sum + line.qty, 0),
    currency: preview?.currency ?? null,
    subtotal: preview?.subtotal ?? 0,
    discountTotal: preview?.discountTotal ?? 0,
    taxTotal: preview?.taxTotal ?? 0,
    total,
    credit: { available: Math.max(0, facts.creditLimit - facts.balanceDue), limit: facts.creditLimit, overBy: preview?.overCreditBy ?? 0 },
    approval: { ...approvalVerdict(total, session.role, limitsOf(session)), approvers: approvers.map((approver) => approver.name) },
    customerPo: row?.customerPo ?? null,
    requestedOn: row?.requestedOn ?? null,
    note: row?.note ?? null,
    deliveryAddressId: row?.deliveryAddressId ?? null,
    addresses: facts.addresses,
    canOrder: session.role !== "viewer",
  };
}

/** Adds items (quantities of an item already there are added up); the cart is the page's, so a viewer cannot fill one. */
export async function addToCart(key: B2bKey, add: readonly B2bLineJson[]): Promise<CartView> {
  const session = await requireB2bSession(key, "order");
  const row = await cartRow(session);
  const merged = mergeLines([...((row?.lines ?? []) as B2bLineJson[]), ...lineIds(add)]);
  if (merged.length > MAX_CART_LINES) throw new ValidationError({ lines: [`At most ${MAX_CART_LINES} lines`] });
  await assertSellable(merged);
  await saveCart(session, { lines: merged });
  return cartViewOf(session);
}

/** Replaces the cart's lines (a quantity changed, a line removed); quantity 0 removes. */
export async function setCartLines(key: B2bKey, lines: ReadonlyArray<{ productId: string; variantId?: string | null; qty: number }>): Promise<CartView> {
  const session = await requireB2bSession(key, "order");
  const kept = mergeLines(lineIds(lines.filter((line) => Number(line.qty) > 0).map((line) => ({ productId: line.productId, variantId: line.variantId ?? null, qty: line.qty }))));
  await assertSellable(kept);
  await saveCart(session, { lines: kept });
  return cartViewOf(session);
}

export async function updateCartDetails(key: B2bKey, details: { customerPo?: string | null; requestedOn?: string | null; note?: string | null; deliveryAddressId?: string | null }): Promise<CartView> {
  const session = await requireB2bSession(key, "order");
  const clean = (value: string | null | undefined, max: number) => (value === null || value === undefined ? null : String(value).trim().slice(0, max) || null);
  const requestedOn = details.requestedOn ?? null;
  if (requestedOn && !/^\d{4}-\d{2}-\d{2}$/.test(requestedOn)) throw new ValidationError({ requestedOn: ["Enter a valid date"] });
  const facts = await companyFacts(session.customerId);
  const addressId = details.deliveryAddressId ?? null;
  if (addressId && !facts.addresses.some((address) => address.id === addressId)) throw new ValidationError({ deliveryAddressId: ["Choose one of the company's addresses"] });
  await saveCart(session, { customerPo: clean(details.customerPo, 40), requestedOn, note: clean(details.note, 2000), deliveryAddressId: addressId });
  return cartViewOf(session);
}

async function assertSellable(lines: readonly B2bLineJson[]): Promise<void> {
  if (lines.length === 0) return;
  const rows = await getDb().select({ id: products._id, status: products.status, kind: products.kind }).from(products).where(inArray(products._id, lines.map((line) => line.productId)));
  const ok = new Set(rows.filter((row) => row.status === "active" && (row.kind === "stock" || row.kind === "service")).map((row) => row.id));
  if (lines.some((line) => !ok.has(line.productId))) throw new ValidationError({ lines: ["An item in the cart is no longer sold"] });
}

// ── Notes by email (best effort, after the commit) ───────────────────────────

export async function notify(to: string | null, subject: string, lines: string[]): Promise<void> {
  if (!to) return;
  try {
    const settings = await getSettingsLean();
    const t = notificationTranslator(settings.general?.defaultLanguage ?? null);
    await sendEmail({
      to,
      subject,
      html: brandedEmailHtml({ settings: settings as Parameters<typeof brandedEmailHtml>[0]["settings"], t, title: subject, paragraphs: lines }),
      text: lines.join("\n\n"),
      category: "b2b-approval",
      maxAttempts: 1,
      settings,
    });
  } catch (error) {
    console.error("A B2B note could not be sent:", error instanceof Error ? error.message : error);
  }
}

// ── Making the order ─────────────────────────────────────────────────────────

export interface PlacedOrder {
  kind: "order";
  orderId: string;
  number: string;
  /** False when the company is over its credit limit: the order waits as a draft for the business to confirm. */
  confirmed: boolean;
}

export interface SentForApproval {
  kind: "approval";
  requestId: string;
  number: string;
  approvers: string[];
}

export async function makeOrder(input: { customerId: string; contactId: string; lines: readonly B2bLineJson[]; customerPo: string | null; requestedOn: string | null; note: string | null; deliveryAddress: string | null; requestKey: string; quotationId?: string | null }): Promise<PlacedOrder> {
  const actor = SYSTEM_ACTOR();
  const locationId = await branchForCustomer(input.customerId);
  if (input.quotationId) {
    // A sent quotation is accepted by the company's act (its own, or an approver's for it) before it becomes an order.
    const [quote] = await getDb().select({ status: quotations.status }).from(quotations).where(eq(quotations._id, input.quotationId)).limit(1);
    if (quote?.status === "sent") await transitionQuotation(input.quotationId, "accept", { userId: input.contactId, name: "B2B portal", isOwner: false, scope: { locationIds: null, registerIds: null }, permissions: ["quotations.create"], audit: createSystemAuditContext() });
  }
  const made = input.quotationId
    ? await convertQuotationToOrder(input.quotationId, { contactId: input.contactId, customerPo: input.customerPo, deliveryAddress: input.deliveryAddress, promisedOn: input.requestedOn, invoiceMode: "per_delivery", reserveStock: true, requestKey: input.requestKey }, actor)
    : await createSalesOrder(
    {
      locationId,
      customerId: input.customerId,
      contactId: input.contactId,
      customerPo: input.customerPo,
      deliveryAddress: input.deliveryAddress,
      promisedOn: input.requestedOn,
      invoiceMode: "per_delivery",
      reserveStock: true,
      note: input.note,
      lines: input.lines.map((line) => ({ productId: line.productId, variantId: line.variantId, qty: line.qty })),
      requestKey: input.requestKey,
    },
    actor,
  );
  let confirmed = true;
  try {
    await confirmSalesOrder(made.id, {}, actor);
  } catch (error) {
    // Over the credit limit (or already confirmed by a replay): a draft stays for the business to look at.
    if (error instanceof ConflictError && (/credit limit/i.test(error.message) || isCreditHoldError(error))) confirmed = false;
    else if (!(error instanceof ConflictError)) throw error;
  }
  return { kind: "order", orderId: made.id, number: made.number, confirmed };
}

export async function nextRequestSeq(tx: Pick<ReturnType<typeof getDb>, "execute" | "select">): Promise<number> {
  await tx.execute(sql`select pg_advisory_xact_lock(hashtext('b2b-request-number'))`);
  const [row] = await tx.select({ next: sql<number>`coalesce(max(${b2bRequests.seq}), 0) + 1` }).from(b2bRequests);
  return Number(row?.next ?? 1);
}

export async function addressText(customerId: string, addressId: string | null): Promise<string | null> {
  if (!addressId) return null;
  const facts = await companyFacts(customerId);
  const found = facts.addresses.find((address) => address.id === addressId);
  return found ? `${found.label}\n${found.text}` : null;
}

/** Places the cart: an order now, or a request that waits for an approver (see the file's note). */
export async function placeOrder(key: B2bKey, options: { requestKey?: string | null } = {}): Promise<PlacedOrder | SentForApproval> {
  const session = await requireB2bSession(key, "order");
  const cart = await cartRow(session);
  const lines = (cart?.lines ?? []) as B2bLineJson[];
  if (!cart || lines.length === 0) throw new ValidationError({ lines: ["Your cart is empty"] });
  await assertSellable(lines);
  await assertDocumentMoq({ document: "b2b_order", customerId: session.customerId, lines }); // posify-cloud (BT W1, D-763): the minimum order
  const preview = (await priced(session, lines))!;
  const verdict = approvalVerdict(preview.total, session.role, limitsOf(session));
  const requestKey = options.requestKey ?? `b2b_${session.portalUserId}_${cart.updatedAt.getTime()}`;
  const deliveryAddress = await addressText(session.customerId, cart.deliveryAddressId);

  if (verdict.needed) {
    const request = await withTransaction("b2b.request.approval", async (tx) => {
      const [existing] = await tx.select().from(b2bRequests).where(eq(b2bRequests.requestKey, requestKey)).limit(1);
      if (existing) return existing;
      const seq = await nextRequestSeq(tx);
      const [row] = await tx
        .insert(b2bRequests)
        .values({
          seq,
          number: requestNumberOf(seq),
          customerId: session.customerId,
          portalUserId: session.portalUserId,
          kind: "order",
          status: "awaiting_approval",
          lines,
          currency: preview.currency,
          total: preview.total,
          overBy: verdict.overBy,
          customerPo: cart.customerPo,
          requestedOn: cart.requestedOn,
          deliveryAddress,
          note: cart.note,
          requestKey,
        })
        .returning();
      await tx.delete(b2bCarts).where(eq(b2bCarts.portalUserId, session.portalUserId));
      await audit(createSystemAuditContext(), { action: "CREATE", resource: "customer", resourceId: session.customerId, resourceName: session.companyName, changes: { summary: `${session.contactName} sent order request ${row!.number} for approval` } }, { tx });
      return row!;
    });
    const approvers = await approversOf(session.customerId);
    await Promise.all(
      approvers.map((approver) =>
        notify(approver.email, `Order ${request.number} waits for your approval`, [`${session.contactName} asked to order for ${session.companyName}: ${preview.currency} ${preview.total.toFixed(2)}, over the limit by ${verdict.overBy.toFixed(2)}.`, "Sign in to the ordering page and open Approvals."]),
      ),
    );
    return { kind: "approval", requestId: request._id, number: request.number, approvers: approvers.map((approver) => approver.name) };
  }

  const placed = await makeOrder({ customerId: session.customerId, contactId: session.contactId, lines, customerPo: cart.customerPo, requestedOn: cart.requestedOn, note: cart.note, deliveryAddress, requestKey });
  await getDb().delete(b2bCarts).where(eq(b2bCarts.portalUserId, session.portalUserId));
  return placed;
}

/** Sends the cart as a quote request (answered by the business with a quotation). */
export async function requestQuote(key: B2bKey, options: { requestKey?: string | null } = {}): Promise<{ requestId: string; number: string }> {
  const session = await requireB2bSession(key, "order");
  const cart = await cartRow(session);
  const lines = (cart?.lines ?? []) as B2bLineJson[];
  if (!cart || lines.length === 0) throw new ValidationError({ lines: ["Your cart is empty"] });
  await assertSellable(lines);
  const preview = (await priced(session, lines))!;
  const requestKey = options.requestKey ?? `b2bq_${session.portalUserId}_${cart.updatedAt.getTime()}`;
  const deliveryAddress = await addressText(session.customerId, cart.deliveryAddressId);
  const request = await withTransaction("b2b.request.quote", async (tx) => {
    const [existing] = await tx.select().from(b2bRequests).where(eq(b2bRequests.requestKey, requestKey)).limit(1);
    if (existing) return existing;
    const seq = await nextRequestSeq(tx);
    const [row] = await tx
      .insert(b2bRequests)
      .values({ seq, number: requestNumberOf(seq), customerId: session.customerId, portalUserId: session.portalUserId, kind: "quote", status: "quote_requested", lines, currency: preview.currency, total: preview.total, customerPo: cart.customerPo, requestedOn: cart.requestedOn, deliveryAddress, note: cart.note, requestKey })
      .returning();
    await tx.delete(b2bCarts).where(eq(b2bCarts.portalUserId, session.portalUserId));
    await audit(createSystemAuditContext(), { action: "CREATE", resource: "customer", resourceId: session.customerId, resourceName: session.companyName, changes: { summary: `${session.contactName} asked for a quote (${row!.number})` } }, { tx });
    return row!;
  });
  return { requestId: request._id, number: request.number };
}

// ── Approvals ────────────────────────────────────────────────────────────────

export interface ApprovalRow {
  id: string;
  number: string;
  kind: B2bRequestKind;
  status: B2bRequestStatus;
  placedBy: { portalUserId: string; name: string };
  createdAt: string;
  lineCount: number;
  total: number;
  overBy: number;
  currency: string;
  customerPo: string | null;
  note: string | null;
  decisionNote: string | null;
  orderNumber: string | null;
  lines: Array<{ productId: string; name: string; sku: string | null; qty: number }>;
}

export async function listApprovals(key: B2bKey, which: "waiting" | "done"): Promise<{ items: ApprovalRow[]; waiting: number }> {
  const session = await requireB2bSession(key, "approve");
  const db = getDb();
  const mine = and(eq(b2bRequests.customerId, session.customerId), eq(b2bRequests.kind, "order"));
  const rows = await db
    .select({ request: b2bRequests, name: customerContacts.name })
    .from(b2bRequests)
    .innerJoin(portalUsers, eq(portalUsers._id, b2bRequests.portalUserId))
    .innerJoin(customerContacts, eq(customerContacts._id, portalUsers.contactId))
    .where(and(mine, which === "waiting" ? eq(b2bRequests.status, "awaiting_approval") : ne(b2bRequests.status, "awaiting_approval")))
    .orderBy(which === "waiting" ? asc(b2bRequests.createdAt) : desc(b2bRequests.createdAt))
    .limit(100);
  const [{ waiting }] = await db.select({ waiting: sql<number>`count(*)::int` }).from(b2bRequests).where(and(mine, eq(b2bRequests.status, "awaiting_approval")));
  const ids = [...new Set(rows.flatMap(({ request }) => request.lines.map((line) => line.productId)))];
  const names = await productNames(ids);
  const orderIds = rows.map(({ request }) => request.orderId).filter((id): id is string => Boolean(id));
  const orderNumbers = orderIds.length ? new Map((await db.select({ id: salesOrdersTable._id, number: salesOrdersTable.number }).from(salesOrdersTable).where(inArray(salesOrdersTable._id, orderIds))).map((row) => [row.id, row.number])) : new Map<string, string>();
  return {
    waiting: Number(waiting),
    items: rows.map(({ request, name }) => ({
      id: request._id,
      number: request.number,
      kind: request.kind,
      status: request.status,
      placedBy: { portalUserId: request.portalUserId, name },
      createdAt: request.createdAt.toISOString(),
      lineCount: request.lines.length,
      total: Number(request.total),
      overBy: Number(request.overBy),
      currency: request.currency,
      customerPo: request.customerPo,
      note: request.note,
      decisionNote: request.decisionNote,
      orderNumber: request.orderId ? (orderNumbers.get(request.orderId) ?? null) : null,
      lines: request.lines.map((line) => ({ productId: line.productId, name: names.get(line.productId)?.name ?? "Item", sku: names.get(line.productId)?.sku ?? null, qty: line.qty })),
    })),
  };
}

/** Approve (makes the order) or reject (a reason is required). One decision per request; an approver never decides their own. */
export async function decideApproval(key: B2bKey, requestIdRaw: string, decision: { approve: true } | { approve: false; reason: string }): Promise<{ status: "approved" | "rejected"; orderNumber: string | null; orderConfirmed: boolean | null }> {
  const session = await requireB2bSession(key, "approve");
  if (typeof requestIdRaw !== "string" || !isValidId(requestIdRaw)) throw new NotFoundError("Request");
  const reason = decision.approve ? null : String(decision.reason ?? "").trim().slice(0, 1000);
  if (!decision.approve && !reason) throw new ValidationError({ reason: ["Tell the buyer why"] });
  const [request] = await getDb().select().from(b2bRequests).where(and(eq(b2bRequests._id, requestIdRaw.toLowerCase()), eq(b2bRequests.customerId, session.customerId))).limit(1);
  if (!request || request.kind !== "order") throw new NotFoundError("Request");
  if (request.status !== "awaiting_approval") throw new ConflictError("This request was already answered");
  if (request.portalUserId === session.portalUserId) throw new ConflictError("Someone else has to approve your own order", { code: "B2B_SELF_APPROVAL" });

  const [buyer] = await getDb()
    .select({ contactId: portalUsers.contactId, name: customerContacts.name, email: customerContacts.email })
    .from(portalUsers)
    .innerJoin(customerContacts, eq(customerContacts._id, portalUsers.contactId))
    .where(eq(portalUsers._id, request.portalUserId))
    .limit(1);
  if (!buyer) throw new NotFoundError("Buyer");

  let placed: PlacedOrder | null = null;
  if (decision.approve) {
    // The order first (idempotent by the request's id), then the request is closed: a crash between the two heals on retry.
    placed = await makeOrder({ customerId: request.customerId, contactId: buyer.contactId, lines: request.lines, customerPo: request.customerPo, requestedOn: request.requestedOn, note: request.note, deliveryAddress: request.deliveryAddress, requestKey: `b2br_${request._id}`, quotationId: request.quotationId });
  }
  const now = new Date();
  const closed = await getDb()
    .update(b2bRequests)
    .set({ status: decision.approve ? "approved" : "rejected", decidedByPortalUserId: session.portalUserId, decidedAt: now, decisionNote: reason, orderId: placed?.orderId ?? null, updatedAt: now })
    .where(and(eq(b2bRequests._id, request._id), eq(b2bRequests.status, "awaiting_approval")))
    .returning({ id: b2bRequests._id });
  if (closed.length !== 1) throw new ConflictError("This request was already answered");
  await audit(createSystemAuditContext(), { action: "STATUS_CHANGE", resource: "customer", resourceId: request.customerId, resourceName: session.companyName, changes: { after: { request: request.number, decision: decision.approve ? "approved" : "rejected" }, summary: `${session.contactName} ${decision.approve ? "approved" : "rejected"} order request ${request.number}` } });
  await notify(
    buyer.email,
    decision.approve ? `Order ${placed!.number} placed` : `Order request ${request.number} was not approved`,
    decision.approve ? [`${session.contactName} approved your order. It is now order ${placed!.number}.`] : [`${session.contactName} did not approve order request ${request.number}.`, `Reason: ${reason}`],
  );
  return { status: decision.approve ? "approved" : "rejected", orderNumber: placed?.number ?? null, orderConfirmed: placed?.confirmed ?? null };
}
