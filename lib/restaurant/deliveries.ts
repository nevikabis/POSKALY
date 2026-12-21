import "server-only";

import { and, asc, desc, eq, gte, inArray, isNull, lte, or, sql } from "drizzle-orm";
import { alias } from "drizzle-orm/pg-core";
import { canAccessLocation } from "@/lib/access/scope";
import { ApiError, AuthorizationError, ConflictError, NotFoundError, ValidationError } from "@/lib/api/errors";
import { audit, createSystemAuditContext } from "@/lib/audit";
import { findCustomerForSale } from "@/lib/customers/customers";
import { db } from "@/lib/pg/client";
import { customers, rstDeliveries, rstTabs, saleDrafts, sales, users } from "@/lib/pg/schema";
import { sqlState, withTransaction, type Tx } from "@/lib/pg/transaction";
import type { ManagerApprovalInput } from "@/lib/pos/manager-approval";
import type { PosOperator } from "@/lib/pos/operator";
import { createSale } from "@/lib/sales/create-sale";
import { normalizeRestaurantSettings } from "@/lib/settings/sections/restaurant";
import { normalizeTenderSettings } from "@/lib/settings/sections/tenders";
import { getSettingsLean } from "@/lib/settings/settings-store";
import { emitDeliveryUpdated } from "./delivery-store";
import {
  ACTIVE_DELIVERY_STATUSES,
  DELIVERY_LIMITS,
  fireTimeOf,
  isDeliveryKind,
  isDeliveryStatus,
  mayMoveDelivery,
  waitsForItsTime,
  type DeliveryKind,
  type DeliveryStatus,
} from "./delivery-values";
import type { KitchenTicketView } from "./kitchen";
import type { TabActor } from "./restaurant-actor";
import { RIDER_RIGHT, riderAt } from "./riders";
import { tabBill } from "./tab-bill";
import { finishTabWrite, prepareTabOpen, sendLinesIn, tabOpenedBy, writeTabOpen, type TabLineInput } from "./tab-lines";
import { cancelTab, takeOverTab } from "./tab-moves";
import { claimTab, currencyOfBusiness, isId, mayDo, readTab, readTabs, scopeOfActor, textOrNull, type TabView } from "./tab-store";

/**
 * rst-t4: posmic CG-35 (D-469) delivery orders, and pickups taken ahead (a phone order, an order for later).
 *
 * - **The order is a tab** of kind `delivery` (or `pickup`) with its delivery row beside it under the same id
 *   (`rst_deliveries`): who it is for and where (as taken), as soon as possible or for a time, its status with the time
 *   of each step, its rider, and how it was paid. Its items are a tab's: taken, sent to the kitchen and billed as any.
 *   Its delivery fee is kept on the tab (`rst_tabs.delivery_fee`); posify's sales carry no channel fees yet, so the bill
 *   does not add it.
 * - **For later**: its items wait, held, and go to the kitchen at the time less the lead time, once: the cron sweep
 *   (delivery-jobs.ts, run by `/api/cron/port-jobs` every five minutes). "Send now" sends it sooner.
 * - **Statuses**: received → preparing (its items sent) → ready → out for delivery (with its rider) → delivered, or
 *   failed (with the reason; tried again it is ready once more); cancelled while unpaid (its tab with it).
 * - **Riders** hold `restaurant.deliver` (the Rider preset) and see and move only their own deliveries. Whoever takes
 *   the floor's orders (`restaurant.tables`) dispatches.
 * - **Paid before or on delivery**: a tab paid at the till before it leaves is the delivery's sale. One delivered unpaid is
 *   cash (or another way) on delivery: the rider says how they collected it and the server keeps the bill's amount; no
 *   money moves until the rider hands it in at a drawer, where the tab is paid with that tender under the key
 *   `dlv-<id>`, once (the hand-in's claim on `handed_in_at` in the sale's transaction blocks a second).
 * - Settings → Restaurant: `onlineStatus` paused refuses new delivery orders, busy adds `onlineBusyMinutes` to an order
 *   for later's lead time; `onlineAutoAccept` sends an order taken for now straight to the kitchen.
 */

const TABS_RIGHT = "restaurant.tables";
const TILL_RIGHT = "pos.access";
const NO_RIGHT = "You cannot take delivery orders";
/** The ways a rider may collect on delivery: the money tenders, as Settings → Payments switches them on. */
export const COLLECTABLE_METHODS = ["cash", "card", "bank", "bkash", "nagad", "manual"] as const;
/** A delivery closed this long ago still shows on the board (the day's work). */
const BOARD_CLOSED_HOURS = 12;

type DeliveryRow = typeof rstDeliveries.$inferSelect;

export interface DeliveryView {
  id: string;
  locationId: string;
  kind: DeliveryKind;
  status: DeliveryStatus;
  label: string;
  tabStatus: string;
  tabVersion: number;
  customerId: string | null;
  name: string;
  phone: string | null;
  address: string | null;
  landmark: string | null;
  note: string | null;
  /** The tab's own delivery fee; null: none. */
  deliveryFee: number | null;
  scheduledFor: Date | null;
  fireAt: Date | null;
  firedAt: Date | null;
  riderId: string | null;
  riderName: string | null;
  assignedAt: Date | null;
  receivedAt: Date;
  readyAt: Date | null;
  outAt: Date | null;
  deliveredAt: Date | null;
  failedAt: Date | null;
  failReason: string | null;
  cancelledAt: Date | null;
  cancelReason: string | null;
  saleId: string | null;
  saleNumber: string | null;
  saleTotal: number | null;
  collectedMethod: string | null;
  collectedAmount: number | null;
  handedInAt: Date | null;
  itemCount: number;
  subtotal: number;
  kitchen: { unsent: number; held: number; waitingQty: number; readyQty: number };
  version: number;
}

const riders = alias(users, "rider");

const ROW_COLUMNS = { delivery: rstDeliveries, riderName: riders.name, saleNumber: sales.number, saleTotal: sales.total, deliveryFee: rstTabs.deliveryFee };

type JoinedRow = { delivery: DeliveryRow; riderName: string | null; saleNumber: string | null; saleTotal: unknown; deliveryFee: unknown };

async function viewsOf(rows: JoinedRow[]): Promise<DeliveryView[]> {
  if (rows.length === 0) return [];
  const tabs = await readTabs(rows.map((row) => row.delivery.draftId));
  return rows.map(({ delivery, riderName, saleNumber, saleTotal, deliveryFee }) => {
    const tab = tabs.get(delivery.draftId);
    const live = (tab?.lines ?? []).filter((line) => line.status !== "void");
    return {
      id: delivery.draftId,
      locationId: delivery.locationId,
      kind: delivery.kind,
      status: delivery.status,
      label: tab?.label ?? delivery.name,
      tabStatus: tab?.status ?? "open",
      tabVersion: tab?.version ?? 1,
      customerId: delivery.customerId ?? null,
      name: delivery.name,
      phone: delivery.phone ?? null,
      address: delivery.address ?? null,
      landmark: delivery.landmark ?? null,
      note: delivery.note ?? null,
      deliveryFee: deliveryFee === null || deliveryFee === undefined ? null : Number(deliveryFee),
      scheduledFor: delivery.scheduledFor ?? null,
      fireAt: delivery.fireAt ?? null,
      firedAt: delivery.firedAt ?? null,
      riderId: delivery.riderId ?? null,
      riderName: delivery.riderId ? (riderName ?? null) : null,
      assignedAt: delivery.assignedAt ?? null,
      receivedAt: delivery.createdAt,
      readyAt: delivery.readyAt ?? null,
      outAt: delivery.outAt ?? null,
      deliveredAt: delivery.deliveredAt ?? null,
      failedAt: delivery.failedAt ?? null,
      failReason: delivery.failReason ?? null,
      cancelledAt: delivery.cancelledAt ?? null,
      cancelReason: delivery.cancelReason ?? null,
      saleId: delivery.saleId ?? null,
      saleNumber: delivery.saleId ? (saleNumber ?? null) : null,
      saleTotal: delivery.saleId && saleTotal !== null && saleTotal !== undefined ? Number(saleTotal) : null,
      collectedMethod: delivery.collectedMethod ?? null,
      collectedAmount: delivery.collectedAmount === null || delivery.collectedAmount === undefined ? null : Number(delivery.collectedAmount),
      handedInAt: delivery.handedInAt ?? null,
      itemCount: live.length,
      subtotal: tab?.subtotal ?? 0,
      kitchen: {
        unsent: tab?.kitchenUnsentCount ?? 0,
        held: tab?.kitchenHeldCount ?? 0,
        waitingQty: tab?.kitchen.waitingQty ?? 0,
        readyQty: tab?.kitchen.readyQty ?? 0,
      },
      version: delivery.version,
    };
  });
}

function rowsQuery() {
  return db
    .select(ROW_COLUMNS)
    .from(rstDeliveries)
    .leftJoin(riders, eq(riders.id, rstDeliveries.riderId))
    .leftJoin(sales, eq(sales._id, rstDeliveries.saleId))
    .leftJoin(rstTabs, eq(rstTabs.draftId, rstDeliveries.draftId));
}

async function readRow(id: string): Promise<DeliveryRow | null> {
  if (!isId(id)) return null;
  const [row] = await db.select().from(rstDeliveries).where(eq(rstDeliveries.draftId, id)).limit(1);
  return row ?? null;
}

/** One delivery as the board and the rider read it; null when there is none. */
export async function readDelivery(id: string): Promise<DeliveryView | null> {
  if (!isId(id)) return null;
  const rows = await rowsQuery().where(eq(rstDeliveries.draftId, id)).limit(1);
  return (await viewsOf(rows as JoinedRow[]))[0] ?? null;
}

function refusal(message: string, status: number, code: string, details?: Record<string, unknown>): ApiError {
  const error = new ApiError(message, status, code);
  if (details) error.details = details;
  return error;
}

function assertBranch(actor: Pick<TabActor, "operator">, locationId: string): void {
  if (!canAccessLocation(scopeOfActor(actor), locationId)) throw new NotFoundError("Delivery");
}

function assertDispatcher(actor: Pick<TabActor, "operator">): void {
  if (!mayDo(actor, TABS_RIGHT)) throw new AuthorizationError(NO_RIGHT);
}

/** A delivery the person may see: the dispatcher's at their branches, a rider's own; 404 otherwise. */
async function requireDelivery(actor: Pick<TabActor, "operator">, id: string): Promise<DeliveryRow> {
  const row = await readRow(String(id ?? "").trim().toLowerCase());
  if (!row) throw new NotFoundError("Delivery");
  assertBranch(actor, row.locationId);
  if (!mayDo(actor, TABS_RIGHT) && !(mayDo(actor, RIDER_RIGHT) && row.riderId === actor.operator.id)) throw new NotFoundError("Delivery");
  return row;
}

function versionOf(value: unknown): number {
  if (typeof value !== "number" || !Number.isInteger(value) || value < 1) throw new ValidationError({ version: ["Send the version you read"] });
  return value;
}

/** The delivery claimed for one change at the version the caller read (409 otherwise), moved to the next. */
async function claimDelivery(tx: Tx, id: string, version: number, set: Partial<typeof rstDeliveries.$inferInsert>, now: Date): Promise<DeliveryRow> {
  const [claimed] = await tx
    .update(rstDeliveries)
    .set({ ...set, version: sql`${rstDeliveries.version} + 1`, updatedAt: now })
    .where(and(eq(rstDeliveries.draftId, id), eq(rstDeliveries.version, version)))
    .returning();
  if (claimed) return claimed;
  const [current] = await tx.select({ status: rstDeliveries.status, version: rstDeliveries.version }).from(rstDeliveries).where(eq(rstDeliveries.draftId, id)).limit(1);
  if (!current) throw new NotFoundError("Delivery");
  throw new ConflictError("This delivery changed meanwhile: load it again", { version: current.version, status: current.status });
}

async function auditDelivery(actor: Pick<TabActor, "audit">, row: Pick<DeliveryRow, "draftId" | "name">, entry: { action: "CREATE" | "UPDATE" | "STATUS_CHANGE"; summary: string; metadata?: Record<string, unknown> }, tx?: Tx): Promise<void> {
  await audit(
    actor.audit,
    { action: entry.action, resource: "restaurantDelivery", resourceId: row.draftId, resourceName: row.name, changes: { summary: entry.summary }, ...(entry.metadata ? { metadata: entry.metadata } : {}) } as never,
    tx ? { tx } : {},
  );
}

// ---------------------------------------------------------------------------------------------
// Reads

/** The branch's board: every delivery still in hand, and those closed in the last hours, the oldest first. */
export async function listDeliveryBoard(actor: Pick<TabActor, "operator">, locationId: string, options: { now?: Date } = {}): Promise<DeliveryView[]> {
  assertDispatcher(actor);
  const branch = String(locationId ?? "").trim().toLowerCase();
  if (!isId(branch) || !canAccessLocation(scopeOfActor(actor), branch)) throw new AuthorizationError("You do not work at this branch");
  const now = options.now ?? new Date();
  const since = new Date(now.getTime() - BOARD_CLOSED_HOURS * 3_600_000);
  const rows = await rowsQuery()
    .where(
      and(
        eq(rstDeliveries.locationId, branch),
        or(inArray(rstDeliveries.status, [...ACTIVE_DELIVERY_STATUSES]), and(inArray(rstDeliveries.status, ["delivered", "failed", "cancelled"]), gte(rstDeliveries.updatedAt, since))),
      ),
    )
    .orderBy(asc(sql`coalesce(${rstDeliveries.fireAt}, ${rstDeliveries.createdAt})`), asc(rstDeliveries.draftId))
    .limit(300);
  return viewsOf(rows as JoinedRow[]);
}

/** A rider's own: those given to them still in hand, and those delivered unpaid not handed in yet, with what they hold. */
export async function listMyDeliveries(actor: Pick<TabActor, "operator">): Promise<{ deliveries: DeliveryView[]; holding: Array<{ method: string; amount: number; count: number }> }> {
  if (!mayDo(actor, RIDER_RIGHT)) throw new AuthorizationError("You do not deliver orders");
  const me = actor.operator.id;
  if (!isId(me)) return { deliveries: [], holding: [] };
  const rows = await rowsQuery()
    .where(
      and(
        eq(rstDeliveries.riderId, me),
        or(inArray(rstDeliveries.status, [...ACTIVE_DELIVERY_STATUSES]), and(eq(rstDeliveries.status, "delivered"), isNull(rstDeliveries.handedInAt), sql`${rstDeliveries.collectedMethod} is not null`)),
      ),
    )
    .orderBy(asc(sql`coalesce(${rstDeliveries.fireAt}, ${rstDeliveries.createdAt})`), asc(rstDeliveries.draftId))
    .limit(200);
  const views = (await viewsOf(rows as JoinedRow[])).filter((view) => canAccessLocation(scopeOfActor(actor), view.locationId));
  const currency = await currencyOfBusiness();
  const round = (amount: number) => Number(amount.toFixed(currency === "JPY" ? 0 : 2));
  const byMethod = new Map<string, { amount: number; count: number }>();
  for (const view of views) {
    if (view.status !== "delivered" || !view.collectedMethod || view.handedInAt) continue;
    const held = byMethod.get(view.collectedMethod) ?? { amount: 0, count: 0 };
    byMethod.set(view.collectedMethod, { amount: round(held.amount + (view.collectedAmount ?? 0)), count: held.count + 1 });
  }
  return { deliveries: views, holding: [...byMethod.entries()].map(([method, held]) => ({ method, ...held })) };
}

/** One delivery, for whoever may see it (the dispatcher, or its own rider). */
export async function getDelivery(actor: Pick<TabActor, "operator">, id: string): Promise<DeliveryView> {
  const row = await requireDelivery(actor, id);
  return (await readDelivery(row.draftId))!;
}

/** What an unpaid delivery's bill comes to now (what the rider collects); null once paid or with nothing on it. */
export async function amountToCollect(actor: Pick<TabActor, "operator">, tab: TabView): Promise<number | null> {
  if (tab.status !== "open" || tab.lines.every((line) => line.status === "void")) return null;
  try {
    return (await tabBill(actor, tab.id)).totals.total;
  } catch {
    return null;
  }
}

/** What each unpaid delivery's rider collects now, by its id. */
export async function amountsToCollect(actor: Pick<TabActor, "operator">, views: readonly Pick<DeliveryView, "id" | "tabStatus">[]): Promise<Map<string, number>> {
  const open = views.filter((view) => view.tabStatus === "open");
  if (open.length === 0) return new Map();
  const tabs = await readTabs(open.map((view) => view.id));
  const out = new Map<string, number>();
  for (const view of open) {
    const tab = tabs.get(view.id);
    if (!tab) continue;
    const amount = await amountToCollect(actor, tab);
    if (amount !== null) out.set(view.id, amount);
  }
  return out;
}

/** The details a customer's last delivery was taken with (the form fills them), else their record's phone and address. */
export async function lastDeliveryDetails(actor: Pick<TabActor, "operator">, customerId: string): Promise<{ phone: string | null; address: string | null; landmark: string | null }> {
  assertDispatcher(actor);
  const id = String(customerId ?? "").trim().toLowerCase();
  if (!isId(id)) throw new NotFoundError("Customer");
  const [last] = await db
    .select({ phone: rstDeliveries.phone, address: rstDeliveries.address, landmark: rstDeliveries.landmark, locationId: rstDeliveries.locationId })
    .from(rstDeliveries)
    .where(and(eq(rstDeliveries.customerId, id), eq(rstDeliveries.kind, "delivery")))
    .orderBy(desc(rstDeliveries.createdAt))
    .limit(1);
  if (last && canAccessLocation(scopeOfActor(actor), last.locationId)) return { phone: last.phone ?? null, address: last.address ?? null, landmark: last.landmark ?? null };
  const [customer] = await db.select({ phone: customers.phone, address: customers.address }).from(customers).where(eq(customers._id, id)).limit(1);
  if (!customer) throw new NotFoundError("Customer");
  const stored = customer.address as { street?: string; apartment?: string; city?: string } | null;
  const address = stored ? [stored.street, stored.apartment, stored.city].filter(Boolean).join(", ") : "";
  return { phone: customer.phone ?? null, address: address || null, landmark: null };
}

// ---------------------------------------------------------------------------------------------
// Taking an order

export interface CreateDeliveryInput {
  locationId: string;
  registerId?: string | null;
  /** `delivery` (the default) or `pickup` (taken ahead). */
  kind?: string | null;
  customerId?: string | null;
  /** Who it is for; the customer's name by default. */
  name?: string | null;
  phone?: string | null;
  address?: string | null;
  landmark?: string | null;
  note?: string | null;
  /** The delivery's own charge, kept on its tab; none: no fee. */
  deliveryFee?: number | null;
  /** When it is wanted (ISO); none: as soon as possible. */
  scheduledFor?: string | Date | null;
  lines?: readonly TabLineInput[] | null;
  /** The device's key: the same key again answers the order it took. */
  clientRequestId?: string | null;
}

function scheduleOf(value: unknown, now: Date): Date | null {
  if (value === undefined || value === null || value === "") return null;
  const at = value instanceof Date ? value : new Date(String(value));
  if (Number.isNaN(at.getTime())) throw new ValidationError({ scheduledFor: ["Choose a date and time"] });
  if (at.getTime() < now.getTime() - 60_000) throw new ValidationError({ scheduledFor: ["Choose a time still to come"] });
  if (at.getTime() > now.getTime() + DELIVERY_LIMITS.scheduleDays * 86_400_000) throw new ValidationError({ scheduledFor: [`Take an order at most ${DELIVERY_LIMITS.scheduleDays} days ahead`] });
  return at;
}

function feeOf(value: unknown): number | null {
  if (value === undefined || value === null || value === "") return null;
  const fee = Number(value);
  if (!Number.isFinite(fee) || fee < 0 || fee > 1_000_000) throw new ValidationError({ deliveryFee: ["The delivery fee is a positive amount"] });
  return fee === 0 ? null : fee;
}

/** A delivery taken from a request key's tab (a replay), or null. */
async function deliveryOpenedBy(key: string | null): Promise<DeliveryView | null> {
  if (!key) return null;
  const tab = await tabOpenedBy(key);
  return tab ? readDelivery(tab.id) : null;
}

/**
 * Takes a delivery order (or a pickup ahead) at the till: the customer (named, or found), the address for a delivery
 * (with the phone the rider calls), as soon as possible or for a time; its tab opened with its items (held until its time
 * when for later), the delivery written beside it, in one transaction.
 */
export async function createDelivery(actor: TabActor, input: CreateDeliveryInput, options: { now?: Date } = {}): Promise<{ delivery: DeliveryView; tab: TabView; replayed: boolean }> {
  assertDispatcher(actor);
  const now = options.now ?? new Date();
  const key = textOrNull(input.clientRequestId, 64);
  const replay = await deliveryOpenedBy(key);
  if (replay) {
    assertBranch(actor, replay.locationId);
    return { delivery: replay, tab: (await readTab(replay.id))!, replayed: true };
  }
  const restaurant = normalizeRestaurantSettings(((await getSettingsLean()) as { restaurant?: unknown }).restaurant);
  if (restaurant.onlineStatus === "paused") throw refusal("Delivery orders are paused in Settings → Restaurant", 409, "DELIVERY_PAUSED");
  const kind: DeliveryKind =
    input.kind === undefined || input.kind === null || input.kind === ""
      ? "delivery"
      : isDeliveryKind(input.kind)
        ? input.kind
        : (() => {
            throw new ValidationError({ kind: ["Choose delivery or pickup"] });
          })();
  const customerId = input.customerId ? String(input.customerId).trim().toLowerCase() : null;
  const customer = customerId ? await findCustomerForSale(customerId) : null;
  if (customerId && !customer) throw new ValidationError({ customerId: ["Customer not found"] });
  const name = textOrNull(input.name, DELIVERY_LIMITS.name) ?? (customer?.name ? customer.name.slice(0, DELIVERY_LIMITS.name) : null);
  if (!name) throw new ValidationError({ name: ["Say who the order is for"] });
  const phone = textOrNull(input.phone, DELIVERY_LIMITS.phone);
  const address = textOrNull(input.address, DELIVERY_LIMITS.address);
  if (kind === "delivery" && !address) throw new ValidationError({ address: ["Give the delivery address"] });
  if (kind === "delivery" && !phone) throw new ValidationError({ phone: ["Give a phone number the rider can call"] });
  const deliveryFee = kind === "delivery" ? feeOf(input.deliveryFee) : null;
  const scheduledFor = scheduleOf(input.scheduledFor, now);
  const lead = DELIVERY_LIMITS.prepMinutes.fallback + (restaurant.onlineStatus === "busy" ? restaurant.onlineBusyMinutes : 0);
  const fireAt = scheduledFor ? fireTimeOf(scheduledFor, lead) : null;
  const forLater = fireAt !== null && fireAt.getTime() > now.getTime();
  const label = `${kind === "delivery" ? "Delivery" : "Pickup"} · ${name}`.slice(0, 60);
  const prepared = await prepareTabOpen(
    actor,
    { locationId: input.locationId, registerId: input.registerId ?? null, kind, label, customerId, notes: textOrNull(input.note, DELIVERY_LIMITS.note), lines: input.lines ?? [], clientRequestId: key, serverId: undefined },
    { delivery: true, holdLines: forLater },
  );
  try {
    await withTransaction("restaurant.delivery.create", async (tx) => {
      await writeTabOpen(tx, prepared, actor, now);
      if (deliveryFee !== null) await tx.update(rstTabs).set({ deliveryFee }).where(eq(rstTabs.draftId, prepared.tabId));
      const [row] = await tx
        .insert(rstDeliveries)
        .values({
          draftId: prepared.tabId,
          locationId: prepared.locationId,
          kind,
          status: "received",
          customerId,
          name,
          phone,
          address: kind === "delivery" ? address : null,
          landmark: kind === "delivery" ? textOrNull(input.landmark, DELIVERY_LIMITS.landmark) : null,
          note: textOrNull(input.note, DELIVERY_LIMITS.note),
          scheduledFor,
          fireAt,
          createdBy: isId(actor.operator.id) ? actor.operator.id : null,
          createdByKind: actor.actor.kind === "system" ? null : (actor.actor.kind as never),
          createdAt: now,
          updatedAt: now,
        })
        .returning();
      await auditDelivery(
        actor,
        row!,
        {
          action: "CREATE",
          summary: `${label}: ${kind === "delivery" ? "delivery" : "pickup"} order taken${scheduledFor ? ` for ${scheduledFor.toISOString()}` : ""}`,
          metadata: { kind, locationId: row!.locationId, scheduledFor: scheduledFor?.toISOString() ?? null, customerId, deliveryFee },
        },
        tx,
      );
      await emitDeliveryUpdated(tx, row!, now);
      // Settings → Restaurant's auto-accept: an order for now goes straight to the kitchen.
      if (!forLater && restaurant.onlineAutoAccept) {
        const tab = await readTab(prepared.tabId, tx);
        const lines = (tab?.lines ?? []).filter((line) => line.status === "open" && !line.held);
        if (tab && lines.length > 0) {
          const tabRow = await claimTab(tx, tab.id, tab.version, actor, now);
          await sendLinesIn(tx, tab, lines, { by: isId(actor.operator.id) ? actor.operator.id : null, writer: prepared.registerId, key: null, version: tabRow.version, now, priority: "normal" });
          await finishTabWrite(tx, tab.id, now);
        }
      }
    });
  } catch (error) {
    // The same order sent twice at once: the first one stands.
    if (sqlState(error) === "23505" && key) {
      const existing = await deliveryOpenedBy(key);
      if (existing) return { delivery: existing, tab: (await readTab(existing.id))!, replayed: true };
    }
    throw error;
  }
  return { delivery: (await readDelivery(prepared.tabId))!, tab: (await readTab(prepared.tabId))!, replayed: false };
}

export interface UpdateDeliveryInput {
  version: unknown;
  name?: string | null;
  phone?: string | null;
  address?: string | null;
  landmark?: string | null;
  note?: string | null;
  deliveryFee?: number | null;
  /** A new time, while the order still waits for its own (ISO). */
  scheduledFor?: string | Date | null;
}

/** Changes who an order is for and where, until it is delivered; its time while it still waits for it. */
export async function updateDelivery(actor: TabActor, id: string, input: UpdateDeliveryInput, options: { now?: Date } = {}): Promise<DeliveryView> {
  assertDispatcher(actor);
  const now = options.now ?? new Date();
  const version = versionOf(input.version);
  const row = await requireDelivery(actor, id);
  if (!["received", "preparing", "ready", "out_for_delivery"].includes(row.status)) throw refusal(`This order is already ${row.status.replace(/_/g, " ")}`, 409, "DELIVERY_CLOSED", { status: row.status });
  const set: Partial<typeof rstDeliveries.$inferInsert> = {};
  if (input.name !== undefined) {
    const name = textOrNull(input.name, DELIVERY_LIMITS.name);
    if (!name) throw new ValidationError({ name: ["Say who the order is for"] });
    set.name = name;
  }
  if (input.phone !== undefined) set.phone = textOrNull(input.phone, DELIVERY_LIMITS.phone);
  if (input.address !== undefined) set.address = textOrNull(input.address, DELIVERY_LIMITS.address);
  if (row.kind === "delivery" && (set.address === null || set.phone === null)) throw new ValidationError({ [set.address === null ? "address" : "phone"]: [set.address === null ? "Give the delivery address" : "Give a phone number the rider can call"] });
  if (input.landmark !== undefined) set.landmark = row.kind === "delivery" ? textOrNull(input.landmark, DELIVERY_LIMITS.landmark) : null;
  if (input.note !== undefined) set.note = textOrNull(input.note, DELIVERY_LIMITS.note);
  const fee = input.deliveryFee !== undefined && row.kind === "delivery" ? { value: feeOf(input.deliveryFee) } : null;
  if (input.scheduledFor !== undefined) {
    if (!waitsForItsTime(row)) throw refusal("This order went to the kitchen: its time can no longer change", 409, "DELIVERY_FIRED");
    const scheduledFor = scheduleOf(input.scheduledFor, now);
    if (!scheduledFor) throw new ValidationError({ scheduledFor: ["Choose the new time, or send it now"] });
    set.scheduledFor = scheduledFor;
    set.fireAt = fireTimeOf(scheduledFor, DELIVERY_LIMITS.prepMinutes.fallback);
  }
  if (Object.keys(set).length === 0 && !fee) return (await readDelivery(row.draftId))!;
  await withTransaction("restaurant.delivery.update", async (tx) => {
    const claimed = await claimDelivery(tx, row.draftId, version, set, now);
    if (set.scheduledFor) await tx.update(saleDrafts).set({ updatedAt: now }).where(eq(saleDrafts._id, row.draftId));
    if (fee) await tx.update(rstTabs).set({ deliveryFee: fee.value, updatedAt: now }).where(eq(rstTabs.draftId, row.draftId));
    await auditDelivery(actor, claimed, { action: "UPDATE", summary: `${claimed.name}: order details changed`, metadata: { changed: [...Object.keys(set), ...(fee ? ["deliveryFee"] : [])] } }, tx);
    await emitDeliveryUpdated(tx, claimed, now);
  });
  return (await readDelivery(row.draftId))!;
}

// ---------------------------------------------------------------------------------------------
// Riders and steps

/** Gives an order its rider (or takes them off while it is not out). Whoever dispatches. */
export async function assignRider(actor: TabActor, id: string, input: { version: unknown; riderId: string | null }, options: { now?: Date } = {}): Promise<DeliveryView> {
  assertDispatcher(actor);
  const now = options.now ?? new Date();
  const version = versionOf(input.version);
  const row = await requireDelivery(actor, id);
  if (row.kind !== "delivery") throw new ValidationError("A pickup has no rider");
  if (!["received", "preparing", "ready", "out_for_delivery", "failed"].includes(row.status)) throw refusal(`This order is already ${row.status}`, 409, "DELIVERY_CLOSED", { status: row.status });
  const riderId = input.riderId ? String(input.riderId).trim().toLowerCase() : null;
  if (!riderId && (row.status === "out_for_delivery" || row.status === "failed")) throw new ValidationError({ riderId: ["An order on its way keeps its rider"] });
  const rider = riderId ? await riderAt(riderId, row.locationId) : null;
  if (riderId && !rider) throw new ValidationError({ riderId: ["Choose a rider of this branch"] });
  if ((row.riderId ?? null) === riderId) return (await readDelivery(row.draftId))!;
  await withTransaction("restaurant.delivery.rider", async (tx) => {
    const claimed = await claimDelivery(tx, row.draftId, version, { riderId, assignedAt: riderId ? now : null }, now);
    await auditDelivery(actor, claimed, { action: "UPDATE", summary: rider ? `${claimed.name}: rider ${rider.name}` : `${claimed.name}: no rider`, metadata: { riderId, before: row.riderId ?? null } }, tx);
    await emitDeliveryUpdated(tx, claimed, now);
  });
  return (await readDelivery(row.draftId))!;
}

export interface MoveDeliveryInput {
  version: unknown;
  to: unknown;
  /** Failed or cancelled: why. */
  reason?: string | null;
  /** Delivered unpaid: how the rider collected (a money tender switched on). */
  method?: string | null;
  /** Out for delivery: the rider, when none is given yet. */
  riderId?: string | null;
  /** Cancelled with items in the kitchen: a colleague's PIN when the person lacks `pos.void`. */
  approval?: ManagerApprovalInput | null;
}

/**
 * Moves an order on. The dispatcher makes every move; its rider makes their own deliveries' picked up, delivered and
 * failed. Out for delivery needs its items sent and a rider; delivered unpaid keeps how and what the rider collected; a
 * pickup is collected once paid; cancelled cancels its unpaid tab.
 */
export async function moveDelivery(actor: TabActor, id: string, input: MoveDeliveryInput, options: { now?: Date } = {}): Promise<DeliveryView> {
  const now = options.now ?? new Date();
  const version = versionOf(input.version);
  const row = await requireDelivery(actor, id);
  if (!isDeliveryStatus(input.to) || input.to === "received" || input.to === "preparing") throw new ValidationError({ to: ["Choose the next step"] });
  const to = input.to;
  const dispatcher = mayDo(actor, TABS_RIGHT);
  const ownRider = mayDo(actor, RIDER_RIGHT) && row.riderId === actor.operator.id;
  if (!dispatcher && !(ownRider && ["out_for_delivery", "delivered", "failed"].includes(to))) throw new AuthorizationError("Only the floor moves this order that way");
  if (row.version !== version) throw new ConflictError("This delivery changed meanwhile: load it again", { version: row.version, status: row.status });
  if (!mayMoveDelivery(row.kind, row.status, to)) {
    throw refusal(`A ${row.kind === "delivery" ? "delivery" : "pickup"} ${row.status.replace(/_/g, " ")} cannot become ${to.replace(/_/g, " ")}`, 409, "DELIVERY_MOVE", { status: row.status, to });
  }
  const tab = await readTab(row.draftId);
  if (!tab) throw new NotFoundError("Tab");
  const reason = textOrNull(input.reason, DELIVERY_LIMITS.reason);

  if (to === "cancelled") return cancelDelivery(actor, row, tab, { version, reason, approval: input.approval ?? null }, now);

  const set: Partial<typeof rstDeliveries.$inferInsert> = { status: to };
  let summary = `${row.name}: ${to.replace(/_/g, " ")}`;
  if (to === "ready") set.readyAt = now;
  if (to === "out_for_delivery") {
    if (waitsForItsTime(row)) throw refusal("This order waits for its time: send it to the kitchen first", 409, "DELIVERY_NOT_SENT");
    if (tab.status === "open" && tab.kitchenUnsentCount + tab.kitchenHeldCount > 0) throw refusal("Some of its items have not gone to the kitchen yet", 409, "DELIVERY_NOT_SENT", { unsent: tab.kitchenUnsentCount, held: tab.kitchenHeldCount });
    const named = dispatcher && input.riderId ? String(input.riderId).trim().toLowerCase() : null;
    const riderId = named ?? row.riderId ?? (ownRider || mayDo(actor, RIDER_RIGHT) ? actor.operator.id : null);
    if (!riderId) throw new ValidationError({ riderId: ["Choose the rider taking it"] });
    const rider = await riderAt(riderId, row.locationId);
    if (!rider) throw new ValidationError({ riderId: ["Choose a rider of this branch"] });
    set.riderId = rider.id;
    if (rider.id !== row.riderId) set.assignedAt = now;
    set.outAt = now;
    summary = `${row.name}: out for delivery with ${rider.name}`;
  }
  if (to === "delivered") {
    set.deliveredAt = now;
    if (row.kind === "pickup") {
      if (tab.status === "open") throw refusal("Take the payment at the till first, then mark it collected", 409, "DELIVERY_UNPAID");
      summary = `${row.name}: collected`;
    } else if (tab.status === "open") {
      // Cash (or another way) on delivery: how the rider collected, and the bill's amount they hold.
      const method = String(input.method ?? "cash").trim();
      const enabled = normalizeTenderSettings((await getSettingsLean()).tenders).enabled as readonly string[];
      if (!(COLLECTABLE_METHODS as readonly string[]).includes(method) || !enabled.includes(method)) throw new ValidationError({ method: ["Choose how the money was collected"] });
      const amount = await amountToCollect(actor, tab);
      set.collectedMethod = method;
      set.collectedAmount = amount ?? 0;
      summary = `${row.name}: delivered, ${amount ?? 0} collected (${method})`;
    }
  }
  if (to === "failed") {
    if (!reason) throw new ValidationError({ reason: ["Say why it could not be delivered"] });
    set.failedAt = now;
    set.failReason = reason;
  }
  await withTransaction("restaurant.delivery.move", async (tx) => {
    const claimed = await claimDelivery(tx, row.draftId, version, set, now);
    await auditDelivery(actor, claimed, { action: "STATUS_CHANGE", summary, metadata: { from: row.status, to, ...(reason ? { reason } : {}), ...(set.collectedMethod ? { collected: { method: set.collectedMethod, amount: set.collectedAmount } } : {}) } }, tx);
    await emitDeliveryUpdated(tx, claimed, now);
  });
  return (await readDelivery(row.draftId))!;
}

async function cancelDelivery(actor: TabActor, row: DeliveryRow, tab: TabView, input: { version: number; reason: string | null; approval: ManagerApprovalInput | null }, now: Date): Promise<DeliveryView> {
  if (!input.reason) throw new ValidationError({ reason: ["Say why the order is cancelled"] });
  if (tab.status === "open") {
    // Its tab is cancelled with it (items in the kitchen voided, a void ticket sent); the tab's cancel closes the delivery.
    await cancelTab(actor, tab.id, { version: tab.version, reason: input.reason, approval: input.approval });
    await auditDelivery(actor, row, { action: "STATUS_CHANGE", summary: `${row.name}: cancelled`, metadata: { from: row.status, to: "cancelled", reason: input.reason } });
    return (await readDelivery(row.draftId))!;
  }
  const [sale] = row.saleId ? await db.select({ status: sales.status }).from(sales).where(eq(sales._id, row.saleId)).limit(1) : [];
  if (sale && sale.status !== "voided") throw refusal("This order is paid: void or return its sale first", 409, "DELIVERY_PAID", { saleId: row.saleId });
  await withTransaction("restaurant.delivery.cancel", async (tx) => {
    const claimed = await claimDelivery(tx, row.draftId, input.version, { status: "cancelled", cancelledAt: now, cancelReason: input.reason }, now);
    await auditDelivery(actor, claimed, { action: "STATUS_CHANGE", summary: `${claimed.name}: cancelled`, metadata: { from: row.status, to: "cancelled", reason: input.reason } }, tx);
    await emitDeliveryUpdated(tx, claimed, now);
  });
  return (await readDelivery(row.draftId))!;
}

// ---------------------------------------------------------------------------------------------
// To the kitchen at its time

/** The restaurant itself, for an order for later sent at its time: the floor's and the till's keys at its branch. */
export function deliverySystemActor(locationId: string): TabActor {
  const operator = { id: "", name: "Order for later", email: "", isOwner: false, roleSlug: null, permissions: [TABS_RIGHT, TILL_RIGHT], locationIds: [locationId], registerIds: [], switched: false } as unknown as PosOperator;
  return { operator, sessionUserId: "", audit: createSystemAuditContext(), actor: { kind: "system", id: "system" }, registerId: null };
}

export type FireOutcome = "fired" | "not_due" | "done" | "gone";

/**
 * Sends an order for later to the kitchen, once: at its time by the cron sweep, or sooner by a person ("send now",
 * `force`). Its fire is claimed first (`fired_at`, the guard), so two runs send it once. An open tab's items not sent go
 * as a send (the floor's own path); a tab already paid is only marked sent.
 */
export async function fireDelivery(draftId: string, options: { now?: Date; actor?: TabActor; force?: boolean } = {}): Promise<{ outcome: FireOutcome; tickets: KitchenTicketView[] }> {
  const now = options.now ?? new Date();
  const row = await readRow(String(draftId ?? "").toLowerCase());
  if (!row) return { outcome: "gone", tickets: [] };
  if (row.firedAt || row.status !== "received") return { outcome: "done", tickets: [] };
  if (!options.force && row.fireAt && row.fireAt.getTime() > now.getTime()) return { outcome: "not_due", tickets: [] };
  const tab = await readTab(row.draftId);
  if (!tab || tab.status === "cancelled" || tab.status === "expired") return { outcome: "gone", tickets: [] };
  const actor = options.actor ?? deliverySystemActor(row.locationId);
  const by = actor.actor.kind === "system" || !isId(actor.operator.id) ? null : actor.operator.id;
  const tickets = await withTransaction("restaurant.delivery.fire", async (tx) => {
    // The guard: one fire per order, whoever runs it.
    const [claimed] = await tx
      .update(rstDeliveries)
      .set({ firedAt: now, version: sql`${rstDeliveries.version} + 1`, updatedAt: now })
      .where(and(eq(rstDeliveries.draftId, row.draftId), isNull(rstDeliveries.firedAt), eq(rstDeliveries.status, "received")))
      .returning();
    if (!claimed) return null;
    let made: KitchenTicketView[] = [];
    const lines = tab.status === "open" ? tab.lines.filter((line) => line.status === "open") : [];
    if (lines.length > 0) {
      const tabRow = await claimTab(tx, tab.id, tab.version, actor, now);
      made = (await sendLinesIn(tx, tab, lines, { by, writer: null, key: null, version: tabRow.version, now, priority: "normal" })).tickets;
      await finishTabWrite(tx, tab.id, now);
    } else {
      await tx
        .update(rstDeliveries)
        .set({ status: sql`case when ${rstDeliveries.status} = 'received' then 'preparing' else ${rstDeliveries.status} end` })
        .where(eq(rstDeliveries.draftId, tab.id));
      await emitDeliveryUpdated(tx, claimed, now);
    }
    await auditDelivery(actor, claimed, { action: "STATUS_CHANGE", summary: `${claimed.name}: sent to the kitchen${options.force ? " now" : " at its time"}`, metadata: { event: "fired", fireAt: claimed.fireAt?.toISOString() ?? null, tickets: made.length } }, tx);
    return made;
  });
  return tickets === null ? { outcome: "done", tickets: [] } : { outcome: "fired", tickets };
}

/** "Send now": an order for later goes to the kitchen before its time (the floor's key). */
export async function fireDeliveryNow(actor: TabActor, id: string, options: { now?: Date } = {}): Promise<{ delivery: DeliveryView; tickets: KitchenTicketView[] }> {
  assertDispatcher(actor);
  const row = await requireDelivery(actor, id);
  if (!waitsForItsTime(row)) throw refusal("This order went to the kitchen already", 409, "DELIVERY_FIRED");
  const { tickets } = await fireDelivery(row.draftId, { now: options.now, actor, force: true });
  return { delivery: (await readDelivery(row.draftId))!, tickets };
}

/** The sweep: orders for later whose time came and that did not go, a page at a time (delivery-jobs.ts). */
export async function fireDueDeliveries(options: { now?: Date; limit?: number } = {}): Promise<{ fired: number }> {
  const now = options.now ?? new Date();
  const due = await db
    .select({ id: rstDeliveries.draftId })
    .from(rstDeliveries)
    .where(and(isNull(rstDeliveries.firedAt), eq(rstDeliveries.status, "received"), lte(rstDeliveries.fireAt, now)))
    .orderBy(asc(rstDeliveries.fireAt))
    .limit(options.limit ?? 50);
  let fired = 0;
  for (const { id } of due) {
    try {
      const { outcome } = await fireDelivery(id, { now });
      if (outcome === "fired") fired += 1;
    } catch (error) {
      console.error("restaurant.delivery.fire failed", id, error);
    }
  }
  return { fired };
}

// ---------------------------------------------------------------------------------------------
// The rider hands the money in

/** The deliveries delivered unpaid at a branch and not handed in yet (by one rider, when named). */
export async function listToHandIn(actor: Pick<TabActor, "operator">, locationId: string, riderId?: string | null): Promise<DeliveryView[]> {
  if (!mayDo(actor, TILL_RIGHT)) throw new AuthorizationError("You cannot take money in");
  const branch = String(locationId ?? "").trim().toLowerCase();
  if (!isId(branch) || !canAccessLocation(scopeOfActor(actor), branch)) throw new AuthorizationError("You do not work at this branch");
  const rider = riderId ? String(riderId).trim().toLowerCase() : null;
  const rows = await rowsQuery()
    .where(
      and(
        eq(rstDeliveries.locationId, branch),
        eq(rstDeliveries.status, "delivered"),
        isNull(rstDeliveries.handedInAt),
        isNull(rstDeliveries.saleId),
        sql`${rstDeliveries.collectedMethod} is not null`,
        rider ? eq(rstDeliveries.riderId, rider) : undefined,
      ),
    )
    .orderBy(asc(rstDeliveries.deliveredAt), asc(rstDeliveries.draftId))
    .limit(200);
  return viewsOf(rows as JoinedRow[]);
}

export interface HandInInput {
  registerId: string;
  registerSessionId?: string | null;
  registerSessionKey?: string | null;
  ids: readonly string[];
}

export type HandInResult =
  | { id: string; ok: true; saleId: string; number: string; amount: number; method: string; replayed: boolean }
  | { id: string; ok: false; code: string; message: string };

/** The hand-in's request key for one delivery: the same delivery handed in again answers its sale. */
export const handInKeyOf = (draftId: string): string => `dlv-${draftId}`;

/**
 * A rider hands in what they collected at a drawer: each delivery's tab is paid at this register with the tender it was
 * collected by, for its bill, under the delivery's own key (`dlv-<id>`), and the delivery is marked handed in, in the
 * sale's transaction: once, whatever is sent again. The till's key and the floor's take it in.
 */
export async function handInDeliveries(actor: TabActor, input: HandInInput, options: { now?: Date } = {}): Promise<HandInResult[]> {
  if (!mayDo(actor, TILL_RIGHT) || !mayDo(actor, TABS_RIGHT)) throw new AuthorizationError("You cannot take money in");
  const ids = [...new Set((Array.isArray(input.ids) ? input.ids : []).map((id) => String(id ?? "").trim().toLowerCase()))];
  if (ids.length === 0) throw new ValidationError({ ids: ["Choose the deliveries handed in"] });
  if (ids.length > 50) throw new ValidationError({ ids: ["Hand in at most 50 at once"] });
  const results: HandInResult[] = [];
  for (const id of ids) {
    try {
      results.push(await handInOne(actor, id, input, options.now ?? new Date()));
    } catch (error) {
      const api = error instanceof ApiError ? error : null;
      results.push({ id, ok: false, code: api?.code ?? "ERROR", message: error instanceof Error ? error.message : "Could not hand it in" });
    }
  }
  return results;
}

async function handInOne(actor: TabActor, id: string, input: HandInInput, now: Date): Promise<HandInResult> {
  const row = await requireDelivery(actor, id);
  const key = handInKeyOf(row.draftId);
  if (row.handedInAt && row.saleId) {
    const [sale] = await db.select({ number: sales.number, total: sales.total }).from(sales).where(eq(sales._id, row.saleId)).limit(1);
    return { id, ok: true, saleId: row.saleId, number: sale?.number ?? "", amount: Number(sale?.total ?? 0), method: row.collectedMethod ?? "cash", replayed: true };
  }
  if (row.status !== "delivered" || !row.collectedMethod) throw refusal("Only a delivery delivered unpaid is handed in", 409, "DELIVERY_NOT_COLLECTED", { status: row.status });
  if (row.saleId) throw refusal("This delivery was paid at the till", 409, "DELIVERY_PAID", { saleId: row.saleId });
  let tab = await readTab(row.draftId);
  if (!tab || tab.status !== "open") throw refusal("This delivery's tab is closed", 409, "DELIVERY_PAID");
  const registerId = String(input.registerId ?? "").trim().toLowerCase();
  // The drawer taking the money owns the tab from here.
  if (tab.ownerRegisterId && tab.ownerRegisterId !== registerId) tab = await takeOverTab({ ...actor, registerId }, tab.id, { version: tab.version, registerId });
  const method = row.collectedMethod;
  const amount = (await amountToCollect(actor, tab)) ?? 0;
  if (row.collectedAmount !== null && Number(row.collectedAmount) + 0.000001 < amount) {
    throw refusal(`The rider collected ${row.collectedAmount}; the bill is now ${amount}: settle it at the till`, 409, "DELIVERY_SHORT", { collected: Number(row.collectedAmount), amount });
  }
  const result = await createSale(
    {
      channel: "pos",
      registerId,
      registerSessionId: input.registerSessionId ?? null,
      registerSessionKey: input.registerSessionKey ?? null,
      lines: [],
      tenders: [{ kind: method as never, amount }],
      clientRequestId: key,
      draftId: tab.id,
      draftVersion: tab.version,
      draftTotal: amount,
    } as never,
    actor,
    {
      now,
      // The guard: one hand-in per delivery. The row is locked in the sale's own transaction and refused once handed in;
      // the sale hook (delivery-store.ts `recordDeliverySale`) marks it handed in with its sale, in the same transaction.
      beforeWrite: async (tx) => {
        const [locked] = await tx
          .select({ handedInAt: rstDeliveries.handedInAt, saleId: rstDeliveries.saleId, name: rstDeliveries.name, draftId: rstDeliveries.draftId })
          .from(rstDeliveries)
          .where(eq(rstDeliveries.draftId, row.draftId))
          .for("update");
        if (!locked || locked.handedInAt || locked.saleId) throw new ConflictError("This delivery was handed in already");
        await auditDelivery(actor, locked, { action: "UPDATE", summary: `${locked.name}: ${amount} handed in (${method})`, metadata: { event: "handed_in", amount, method, registerId } }, tx);
      },
    },
  );
  return { id, ok: true, saleId: String(result.sale._id), number: result.sale.number, amount, method, replayed: result.replayed };
}
