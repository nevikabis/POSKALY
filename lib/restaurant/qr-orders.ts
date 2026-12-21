import "server-only";

import { createHash } from "node:crypto";
import { and, asc, eq, gt, inArray, sql } from "drizzle-orm";
import { db } from "@/lib/pg/client";
import { rstKitchenTicketItems, rstKitchenTickets, rstQrOrderLines, rstQrOrders, rstTables, rstTabs, saleDrafts } from "@/lib/pg/schema";
import type { SaleLineModifierJson } from "@/lib/pg/schema/sales";
import { withTransaction, type Executor, type Tx } from "@/lib/pg/transaction";
import { ApiError, AuthorizationError, NotFoundError, ValidationError } from "@/lib/api/errors";
import { canAccessLocation } from "@/lib/access/scope";
import { audit, createSystemAuditContext } from "@/lib/audit";
import { newId } from "@/lib/ids";
import { quantizeToCurrency } from "@/lib/intl/money";
import type { PosOperator } from "@/lib/pos/operator";
import { ticketsOfSend, type KitchenTicketView } from "./kitchen";
import { bumpBranchChanges } from "./notify";
import { assertOnQrMenu, canonicalQrLines, qrMenuAt, type QrCanonicalLine, type QrLineInput } from "./qr-menu";
import { QR_LIMITS, kitchenStageOf, qrGuestStageOf, qrLapseCutoff, qrOrderLapsed, type QrGuestStage, type QrKitchenStage, type QrOrderStatus } from "./qr-values";
import type { TabActor } from "./restaurant-actor";
import { assertRestaurantOn } from "./restaurant-switch";
import { assertNotSoldOut } from "./sold-out";
import { requireQrTable, spendGuestAllowance, type GuestContext } from "./qr-guest";
import { openTableCalls, type TableCallView } from "./table-calls";
import { tableOfQrToken } from "./table-qr";
import { finishTabWrite, insertTabLinesIn, priceTabLines, sendLinesIn, writeTabOpen, type PricedLine } from "./tab-lines";
import { claimTab, isId, mayDo, readTab, scopeOfActor, type TabView } from "./tab-store";
import { blockIsActive } from "./table-state";

/**
 * CG-34 (D-468): a guest's order from a table's QR menu, from the menu to the kitchen (posmic qr-orders.ts).
 *
 * - **Placing** (no sign-in, the table's code): the lines checked against the menu as it stands (sold out, stock,
 *   required options), priced as the tab will price them, and kept once per the guest's request key. The table is held
 *   while it is written, so its cap of waiting orders holds two at once; the table and the guest's address are rate
 *   limited. Audited as the system's; the branch's screens hear it (the change counter).
 * - **Confirming** (a person with the floor's and the till's keys, or by itself when Settings → Restaurant sends QR
 *   orders straight to the kitchen): in one transaction, its lines join the table's open tab (the oldest, or one opened
 *   there) and go to the kitchen by the send's own path under the key `qr-<order>`.
 * - **Rejecting**: with a reason the guest reads.
 * - **The guest's reads**: only this table's orders, by the ids the guest's page placed, for a few hours.
 *
 * A blocked table's code takes no order (409 QR_TABLE_BLOCKED).
 */

const REQUEST_KEY = /^[A-Za-z0-9_-]{8,64}$/;
const TABLES_RIGHT = "restaurant.tables";
const TILL_RIGHT = "pos.access";

export interface QrOrderLineView {
  productId: string;
  name: string;
  variantLabel: string | null;
  qty: number;
  unitPrice: number;
  amount: number;
  modifiers: string[];
  note: string | null;
}

export interface QrGuestOrderView {
  id: string;
  status: QrOrderStatus;
  stage: QrGuestStage;
  placedAt: Date;
  decidedAt: Date | null;
  rejectReason: string | null;
  currency: string;
  estimatedTotal: number;
  lines: QrOrderLineView[];
}

export interface QrOrderView extends QrGuestOrderView {
  tableId: string;
  tableName: string;
  locationId: string;
  tabId: string | null;
}

type OrderRow = typeof rstQrOrders.$inferSelect;
type LineRow = typeof rstQrOrderLines.$inferSelect;

function refusal(message: string, status: number, code: string, details?: Record<string, unknown>): ApiError {
  const error = new ApiError(message, status, code);
  if (details) error.details = details;
  return error;
}

function lineView(line: LineRow, currency: string): QrOrderLineView {
  return {
    productId: line.productId,
    name: line.name,
    variantLabel: line.variantLabel ?? null,
    qty: Number(line.qty),
    unitPrice: Number(line.unitPrice),
    amount: quantizeToCurrency(Number(line.qty) * Number(line.unitPrice), currency),
    modifiers: (line.modifiers ?? []).map((choice) => choice.name),
    note: line.note ?? null,
  };
}

async function kitchenStagesOf(orders: readonly OrderRow[], lines: readonly LineRow[], executor: Executor): Promise<Map<string, Array<QrKitchenStage | null>>> {
  const confirmed = new Set(orders.filter((order) => order.status === "confirmed").map((order) => order._id));
  const references = lines.filter((line) => confirmed.has(line.orderId) && line.draftLineId).map((line) => line.draftLineId!);
  const out = new Map<string, Array<QrKitchenStage | null>>();
  if (references.length === 0) return out;
  const items = await executor
    .select({ reference: rstKitchenTicketItems.draftLineId, itemStatus: rstKitchenTicketItems.status, ticketStatus: rstKitchenTickets.status })
    .from(rstKitchenTicketItems)
    .innerJoin(rstKitchenTickets, eq(rstKitchenTickets._id, rstKitchenTicketItems.ticketId))
    .where(and(inArray(rstKitchenTicketItems.draftLineId, references), eq(rstKitchenTickets.kind, "order")));
  const orderOfReference = new Map(lines.filter((line) => line.draftLineId).map((line) => [line.draftLineId!, line.orderId]));
  for (const item of items) {
    const orderId = orderOfReference.get(String(item.reference));
    if (orderId) out.set(orderId, [...(out.get(orderId) ?? []), kitchenStageOf(item.ticketStatus, item.itemStatus)]);
  }
  return out;
}

async function viewsOf(orders: readonly OrderRow[], now: Date, executor: Executor = db): Promise<QrOrderView[]> {
  if (orders.length === 0) return [];
  const ids = orders.map((order) => order._id);
  const [lines, tables] = await Promise.all([
    executor.select().from(rstQrOrderLines).where(inArray(rstQrOrderLines.orderId, ids)).orderBy(asc(rstQrOrderLines.position)),
    executor.select({ id: rstTables._id, name: rstTables.name }).from(rstTables).where(inArray(rstTables._id, [...new Set(orders.map((order) => order.tableId))])),
  ]);
  const stages = await kitchenStagesOf(orders, lines, executor);
  const tableName = new Map(tables.map((table) => [table.id, table.name]));
  return orders.map((order) => ({
    id: order._id,
    status: order.status,
    stage: qrGuestStageOf(order, stages.get(order._id) ?? [], now),
    placedAt: order.placedAt,
    decidedAt: order.decidedAt ?? null,
    rejectReason: order.rejectReason ?? null,
    currency: order.currency,
    estimatedTotal: Number(order.estimatedTotal),
    lines: lines.filter((line) => line.orderId === order._id).map((line) => lineView(line, order.currency)),
    tableId: order.tableId,
    tableName: tableName.get(order.tableId) ?? "",
    locationId: order.locationId,
    tabId: order.tabId ?? null,
  }));
}

/** What a guest may read of an order: nothing of the floor, the tab or who decided it. */
export function guestViewOf(order: QrOrderView): QrGuestOrderView {
  const { tableId: _table, tableName: _name, locationId: _branch, tabId: _tab, ...guest } = order;
  return guest;
}

async function readOrder(id: string, executor: Executor = db): Promise<OrderRow | null> {
  if (!isId(id)) return null;
  const [order] = await executor.select().from(rstQrOrders).where(eq(rstQrOrders._id, id)).limit(1);
  return order ?? null;
}

export async function readQrOrder(id: string, now: Date = new Date(), executor: Executor = db): Promise<QrOrderView | null> {
  const order = await readOrder(String(id ?? "").toLowerCase(), executor);
  return order ? (await viewsOf([order], now, executor))[0]! : null;
}

function tableBlocked(): ApiError {
  return refusal("This table is not taking orders now. Please ask a member of staff.", 409, "QR_TABLE_BLOCKED");
}

/** The order's lines digested in one spelling (sorted): the same order always has the same digest. */
function digestOf(lines: readonly QrCanonicalLine[]): string {
  const sorted = lines.map((line) => JSON.stringify(line)).sort();
  return createHash("sha256").update(JSON.stringify(sorted)).digest("hex");
}

/** Holds a table for one QR write: a real UPDATE that changes nothing, so a concurrent write at the table waits. */
async function holdTable(tx: Tx, tableId: string): Promise<void> {
  await tx.update(rstTables).set({ updatedAt: sql`${rstTables.updatedAt}` }).where(eq(rstTables._id, tableId));
}

async function orderByKey(executor: Executor, tableId: string, key: string): Promise<OrderRow | null> {
  const [order] = await executor.select().from(rstQrOrders).where(and(eq(rstQrOrders.tableId, tableId), eq(rstQrOrders.clientRequestId, key))).limit(1);
  return order ?? null;
}

function sameOrderOrRefuse(order: OrderRow, digest: string): void {
  if (order.payloadDigest !== digest) throw refusal("This request key was used for another order", 409, "QR_REQUEST_MISMATCH");
}

/**
 * A guest's order from the table's code. The same request key again answers the same order; placed, it waits for a
 * person or, with Settings → Restaurant's `qrOrders: "kitchen"`, is confirmed at once by itself.
 */
export async function placeQrOrder(
  token: unknown,
  input: { clientRequestId: unknown; lines: readonly QrLineInput[] },
  context: GuestContext,
): Promise<{ order: QrGuestOrderView; replayed: boolean }> {
  const now = context.now ?? new Date();
  const table = await requireQrTable(token);
  const key = typeof input.clientRequestId === "string" ? input.clientRequestId.trim() : "";
  if (!REQUEST_KEY.test(key)) throw new ValidationError({ clientRequestId: ["The request key is malformed"] });
  const lines = canonicalQrLines(input.lines);
  const digest = digestOf(lines);
  // A retry after a lost answer is answered before any limit or price: it never becomes a second order.
  const prior = await orderByKey(db, table.id, key);
  if (prior) {
    sameOrderOrRefuse(prior, digest);
    return { order: guestViewOf((await readQrOrder(prior._id, now))!), replayed: true };
  }
  await spendGuestAllowance("orders", table, context.ip);
  const selection = await qrMenuAt(table.locationId, { now });
  assertOnQrMenu(selection, lines);
  // The tab's own pricing and options check (required groups, the most of a group), at the branch for no customer.
  const priced = await priceTabLines(lines, { locationId: table.locationId, customerId: null });
  const currency = selection.menu.currency;
  const total = quantizeToCurrency(priced.reduce((sum, line) => sum + line.qty * line.unitPrice, 0), currency);
  const auditContext = context.audit ?? createSystemAuditContext();

  const placed = await withTransaction("restaurant.qr.place", async (tx) => {
    await holdTable(tx, table.id);
    const raced = await orderByKey(tx, table.id, key);
    if (raced) {
      sameOrderOrRefuse(raced, digest);
      return { id: raced._id, replayed: true, straight: false };
    }
    const [block] = await tx.select({ reason: rstTables.blockedReason, until: rstTables.blockedUntil }).from(rstTables).where(eq(rstTables._id, table.id)).limit(1);
    if (block && blockIsActive({ blockedReason: block.reason, blockedUntil: block.until }, now)) throw tableBlocked();
    const [waiting] = await tx
      .select({ count: sql<number>`count(*)::int` })
      .from(rstQrOrders)
      .where(and(eq(rstQrOrders.tableId, table.id), eq(rstQrOrders.status, "waiting"), gt(rstQrOrders.placedAt, qrLapseCutoff(now))));
    if ((waiting?.count ?? 0) >= QR_LIMITS.waitingPerTable) {
      throw refusal("This table already has orders waiting for the staff: please wait until they are taken", 409, "QR_TABLE_ORDERS_WAITING", { waiting: waiting?.count ?? 0 });
    }
    const id = newId();
    await tx.insert(rstQrOrders).values({
      _id: id,
      locationId: table.locationId,
      tableId: table.id,
      status: "waiting",
      clientRequestId: key,
      payloadDigest: digest,
      currency,
      estimatedTotal: total,
      placedAt: now,
      createdAt: now,
      updatedAt: now,
    });
    await tx.insert(rstQrOrderLines).values(
      lines.map((line, position) => {
        const product = selection.byId.get(line.productId)!;
        const variant = line.variantId ? product.variants.find((candidate) => candidate.id === line.variantId) : null;
        return {
          _id: newId(),
          orderId: id,
          position,
          productId: line.productId,
          variantId: line.variantId,
          name: product.name,
          variantLabel: variant?.name ?? null,
          qty: line.qty,
          unitPrice: priced[position]!.unitPrice,
          modifiers: priced[position]!.modifiers as SaleLineModifierJson[],
          note: line.note,
          createdAt: now,
        };
      }),
    );
    await audit(
      auditContext,
      {
        action: "CREATE",
        resource: "restaurantQrOrder",
        resourceId: id,
        resourceName: table.name,
        changes: { summary: `A guest at ${table.name} ordered ${lines.length} ${lines.length === 1 ? "item" : "items"} from its QR menu` },
        metadata: { via: "table_qr", tableId: table.id, locationId: table.locationId, lines: lines.length, estimatedTotal: total, currency },
      },
      { tx },
    );
    await bumpBranchChanges(tx, table.locationId, now);
    return { id, replayed: false, straight: selection.menu.intake === "kitchen" };
  });

  if (placed.straight) {
    // Straight to the kitchen. A refusal now leaves it waiting on the floor, where a person confirms or rejects it.
    await confirmQrOrder(qrIntakeActor(table.locationId), placed.id, { now }).catch(() => undefined);
  }
  return { order: guestViewOf((await readQrOrder(placed.id, now))!), replayed: placed.replayed };
}

/** The guest's orders at this table among `ids` (the ones their page placed), placed in the last few hours. */
export async function guestQrOrders(token: unknown, ids: readonly string[], options: { now?: Date } = {}): Promise<{ valid: true; orders: QrGuestOrderView[] } | { valid: false }> {
  const now = options.now ?? new Date();
  const table = await tableOfQrToken(token);
  if (!table) return { valid: false };
  const wanted = [...new Set(ids.map((id) => String(id ?? "").toLowerCase()).filter(isId))].slice(0, QR_LIMITS.ordersPerRead);
  if (wanted.length === 0) return { valid: true, orders: [] };
  const since = new Date(now.getTime() - QR_LIMITS.guestReadHours * 3_600_000);
  const rows = await db
    .select()
    .from(rstQrOrders)
    .where(and(inArray(rstQrOrders._id, wanted), eq(rstQrOrders.tableId, table.id), gt(rstQrOrders.placedAt, since)))
    .orderBy(asc(rstQrOrders.placedAt), asc(rstQrOrders._id));
  return { valid: true, orders: (await viewsOf(rows, now)).map(guestViewOf) };
}

// ---------------------------------------------------------------------------------------------
// The floor

/** The orders waiting at a branch (not lapsed), oldest first. */
export async function waitingQrOrders(locationId: string, now: Date, executor: Executor = db): Promise<QrOrderView[]> {
  const rows = await executor
    .select()
    .from(rstQrOrders)
    .where(and(eq(rstQrOrders.locationId, locationId), eq(rstQrOrders.status, "waiting"), gt(rstQrOrders.placedAt, qrLapseCutoff(now))))
    .orderBy(asc(rstQrOrders.placedAt), asc(rstQrOrders._id))
    .limit(200);
  return viewsOf(rows, now, executor);
}

/** The floor's QR state at a branch: the orders waiting for the staff and the calls not yet answered. */
export async function readQrFloor(actor: Pick<TabActor, "operator">, locationId: string, options: { now?: Date } = {}): Promise<{ orders: QrOrderView[]; calls: TableCallView[] }> {
  const branch = String(locationId ?? "").toLowerCase();
  if (!isId(branch) || !canAccessLocation(scopeOfActor(actor), branch)) throw new AuthorizationError("You do not work at this branch");
  if (!mayDo(actor, TABLES_RIGHT)) throw new AuthorizationError("You cannot see the tables");
  const [orders, calls] = await Promise.all([waitingQrOrders(branch, options.now ?? new Date()), openTableCalls(branch)]);
  return { orders, calls };
}

/** Straight-to-the-kitchen confirms as the restaurant itself, recorded as the system (no person decided it). */
export function qrIntakeActor(locationId: string): TabActor {
  const operator = { id: "", name: "QR order", email: "", isOwner: false, roleSlug: null, permissions: [TABLES_RIGHT, TILL_RIGHT], locationIds: [locationId], registerIds: [], switched: false } as PosOperator;
  return { operator, sessionUserId: "", audit: createSystemAuditContext(), actor: { kind: "system", id: "system" }, registerId: null };
}

function assertMayDecide(actor: TabActor, order: OrderRow): void {
  if (!canAccessLocation(scopeOfActor(actor), order.locationId)) throw new NotFoundError("QR order");
  if (!mayDo(actor, TABLES_RIGHT) || !mayDo(actor, TILL_RIGHT)) throw new AuthorizationError("You cannot take the tables' orders");
}

function assertStillWaiting(order: OrderRow, now: Date): void {
  if (order.status !== "waiting") throw refusal(`This order was ${order.status} already`, 409, "QR_ORDER_DECIDED", { status: order.status });
  if (qrOrderLapsed(order, now)) throw refusal("This order waited too long and lapsed: ask the guests to order again", 409, "QR_ORDER_LAPSED");
}

/** The table's open tab a QR order joins: the oldest open table tab there. */
async function openTabAtTable(executor: Executor, tableId: string): Promise<{ id: string; version: number; customerId: string | null } | null> {
  const [row] = await executor
    .select({ id: saleDrafts._id, version: saleDrafts.version, customerId: saleDrafts.customerId })
    .from(rstTabs)
    .innerJoin(saleDrafts, eq(saleDrafts._id, rstTabs.draftId))
    .where(and(eq(rstTabs.tableId, tableId), eq(saleDrafts.status, "open"), eq(saleDrafts.fulfillmentKind, "table")))
    .orderBy(asc(saleDrafts.createdAt), asc(saleDrafts._id))
    .limit(1);
  return row ? { id: row.id, version: row.version, customerId: row.customerId ?? null } : null;
}

class TabMovedOn extends Error {}

export const qrSendKeyOf = (orderId: string): string => `qr-${orderId}`;

export interface QrConfirmation {
  order: QrOrderView;
  tab: TabView;
  tickets: KitchenTicketView[];
  replayed: boolean;
}

async function confirmedAnswer(order: OrderRow, now: Date): Promise<QrConfirmation> {
  const tab = order.tabId ? await readTab(order.tabId) : null;
  if (!tab) throw new NotFoundError("Tab");
  return { order: (await readQrOrder(order._id, now))!, tab, tickets: order.sendId ? await ticketsOfSend(order.sendId) : [], replayed: true };
}

/**
 * A person (or, straight to the kitchen, the restaurant) confirms a waiting order: its lines join the table's open tab
 * (opened when there is none) and go to the kitchen, in one transaction. Confirming it again answers the first answer.
 */
export async function confirmQrOrder(actor: TabActor, orderId: string, options: { now?: Date } = {}): Promise<QrConfirmation> {
  const now = options.now ?? new Date();
  const order = await readOrder(String(orderId ?? "").toLowerCase());
  if (!order) throw new NotFoundError("QR order");
  assertMayDecide(actor, order);
  if (order.status === "confirmed") return confirmedAnswer(order, now);
  assertStillWaiting(order, now);
  await assertRestaurantOn();
  const [table] = await db.select({ id: rstTables._id, name: rstTables.name }).from(rstTables).where(eq(rstTables._id, order.tableId)).limit(1);
  if (!table) throw new NotFoundError("Table");
  const lines = await db.select().from(rstQrOrderLines).where(eq(rstQrOrderLines.orderId, order._id)).orderBy(asc(rstQrOrderLines.position));
  const asked = lines.map((line) => ({
    productId: line.productId,
    variantId: line.variantId ?? null,
    qty: Number(line.qty),
    modifiers: (line.modifiers ?? []).map((choice) => ({ optionId: choice.optionId })),
    note: line.note ?? null,
  }));
  const by = actor.actor.kind === "system" ? null : actor.operator.id;

  for (let attempt = 1; ; attempt += 1) {
    const target = await openTabAtTable(db, table.id);
    const priced: PricedLine[] = (await priceTabLines(asked, { locationId: order.locationId, customerId: target?.customerId ?? null })).map((line, index) => ({
      ...line,
      extensions: { ...line.extensions, qrOrderId: order._id, qrLine: index },
    }));
    await assertNotSoldOut(order.locationId, priced, { now });
    try {
      const result = await withTransaction("restaurant.qr.confirm", async (tx: Tx) => {
        const [locked] = await tx.select().from(rstQrOrders).where(eq(rstQrOrders._id, order._id)).limit(1).for("update");
        if (!locked) throw new NotFoundError("QR order");
        if (locked.status === "confirmed") return { kind: "replay" as const, order: locked };
        assertStillWaiting(locked, now);
        await holdTable(tx, table.id);
        const current = await openTabAtTable(tx, table.id);
        if ((current?.id ?? null) !== (target?.id ?? null) || (current?.customerId ?? null) !== (target?.customerId ?? null)) throw new TabMovedOn();
        let tabId: string;
        let version: number;
        if (current) {
          tabId = current.id;
          version = current.version;
        } else {
          tabId = newId();
          await writeTabOpen(
            tx,
            { tabId, externalRef: null, locationId: order.locationId, registerId: null, kind: "table", tableId: table.id, label: table.name, guests: null, serverId: by, customerId: null, notes: null, priced: [] },
            actor,
            now,
          );
          version = 1;
        }
        const claimed = await claimTab(tx, tabId, version, actor, now);
        const lineIds = await insertTabLinesIn(tx, tabId, priced, now);
        const tab = (await readTab(tabId, tx))!;
        const sending = lineIds.map((id) => tab.lines.find((line) => line.id === id)!);
        const sent = await sendLinesIn(tx, tab, sending, { by, writer: null, key: qrSendKeyOf(order._id), version: claimed.version, now, priority: "normal" });
        await finishTabWrite(tx, tabId, now);
        await tx
          .update(rstQrOrders)
          .set({ status: "confirmed", decidedAt: now, decidedBy: by, decidedByKind: actor.actor.kind, tabId, sendId: sent.sendId, updatedAt: now })
          .where(and(eq(rstQrOrders._id, order._id), eq(rstQrOrders.status, "waiting")));
        for (const [index, line] of lines.entries()) {
          await tx.update(rstQrOrderLines).set({ draftLineId: lineIds[index]! }).where(eq(rstQrOrderLines._id, line._id));
        }
        await audit(
          actor.audit,
          {
            action: "APPROVAL",
            resource: "restaurantQrOrder",
            resourceId: order._id,
            resourceName: table.name,
            changes: {
              before: { status: "waiting" },
              after: { status: "confirmed" },
              summary: by ? `The QR order at ${table.name} was confirmed: its items joined the table's tab and went to the kitchen` : `The QR order at ${table.name} went straight to the kitchen (Settings → Restaurant)`,
            },
            metadata: { tableId: table.id, tabId, sendId: sent.sendId, tickets: sent.tickets.length, by: by ? "person" : "itself" },
          },
          { tx },
        );
        await bumpBranchChanges(tx, order.locationId, now);
        return { kind: "confirmed" as const, tabId, tickets: sent.tickets };
      });
      if (result.kind === "replay") return confirmedAnswer(result.order, now);
      return { order: (await readQrOrder(order._id, now))!, tab: (await readTab(result.tabId))!, tickets: result.tickets, replayed: false };
    } catch (error) {
      if (error instanceof TabMovedOn && attempt < 3) continue;
      if (error instanceof TabMovedOn) throw refusal("The table's tab changed meanwhile: try again", 409, "CONFLICT");
      throw error;
    }
  }
}

/** A person rejects a waiting order with the reason the guest reads; rejecting it again answers the first answer. */
export async function rejectQrOrder(actor: TabActor, orderId: string, input: { reason: unknown }, options: { now?: Date } = {}): Promise<{ order: QrOrderView; replayed: boolean }> {
  const now = options.now ?? new Date();
  const order = await readOrder(String(orderId ?? "").toLowerCase());
  if (!order) throw new NotFoundError("QR order");
  assertMayDecide(actor, order);
  if (order.status === "rejected") return { order: (await readQrOrder(order._id, now))!, replayed: true };
  const reason = typeof input.reason === "string" ? input.reason.trim() : "";
  if (!reason) throw new ValidationError({ reason: ["Say why, for the guests"] });
  if (reason.length > QR_LIMITS.rejectReason) throw new ValidationError({ reason: [`At most ${QR_LIMITS.rejectReason} characters`] });
  assertStillWaiting(order, now);
  const [table] = await db.select({ name: rstTables.name }).from(rstTables).where(eq(rstTables._id, order.tableId)).limit(1);
  const replayed = await withTransaction("restaurant.qr.reject", async (tx) => {
    const [locked] = await tx.select().from(rstQrOrders).where(eq(rstQrOrders._id, order._id)).limit(1).for("update");
    if (!locked) throw new NotFoundError("QR order");
    if (locked.status === "rejected") return true;
    assertStillWaiting(locked, now);
    const [decided] = await tx
      .update(rstQrOrders)
      .set({ status: "rejected", decidedAt: now, decidedBy: actor.actor.kind === "system" ? null : actor.operator.id, decidedByKind: actor.actor.kind, rejectReason: reason, updatedAt: now })
      .where(and(eq(rstQrOrders._id, order._id), eq(rstQrOrders.status, "waiting")))
      .returning();
    if (!decided) throw refusal("This order was decided already", 409, "QR_ORDER_DECIDED");
    await audit(
      actor.audit,
      {
        action: "REJECTION",
        resource: "restaurantQrOrder",
        resourceId: order._id,
        resourceName: table?.name ?? "",
        changes: { before: { status: "waiting" }, after: { status: "rejected" }, summary: `The QR order at ${table?.name ?? "a table"} was rejected: ${reason}` },
        metadata: { tableId: order.tableId, reason },
      },
      { tx },
    );
    await bumpBranchChanges(tx, order.locationId, now);
    return false;
  });
  return { order: (await readQrOrder(order._id, now))!, replayed };
}
