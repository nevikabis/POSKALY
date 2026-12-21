import "server-only";

import { and, eq, inArray, ne, notExists, sql } from "drizzle-orm";
import { getDb } from "@/lib/pg/client";
import { kioskOrders, rstKitchenTickets, rstStations, saleDrafts, sales } from "@/lib/pg/schema";
import type { FULFILLMENT_KINDS } from "@/lib/pg/schema/sales";
import { businessDay, resolveTimeZone } from "@/lib/dates/business-time";
import { getSettingsLean } from "@/lib/settings/settings-store";
import { ACTIVE_TICKET_STATUSES } from "./restaurant-values";

/**
 * CG-36 (D-467): the customers' order board, a branch's orders as numbers in two columns: Preparing and Ready.
 *
 * - **An order is one send to the kitchen**: the tickets that share the branch's order number for the day, one per
 *   station (RST3, D-328). It is Ready when every one of them is ready, Preparing while any is still new or being made,
 *   and gone once all are served, or `ORDER_BOARD_READY_MINUTES` after it became ready, so a pass that never marks
 *   "served" does not fill the board. Re-fire and void tickets are no orders of their own (as the tab's kitchen state
 *   reads them, D-460). Only the tickets the kitchen display shows count: a switched-on station with a screen (RST9,
 *   D-375); a printer-only station's paper is never marked ready, so it would hold an order in Preparing for good.
 * - **Its number** is the kitchen's order number ("42"), except a kiosk order's, which is the ticket its customer holds
 *   ("A-042"). A kiosk order handed over or cancelled is gone, one the till marked ready is Ready; a paid kiosk order
 *   none of whose items went to a station's screen stands by its own status (paid: Preparing, ready: Ready), as the
 *   kiosk's board always showed it (P10).
 * - **Which orders** (`ORDER_BOARD_SOURCES`): counter sales, kiosk orders, pickup tabs and (CG-47, D-500) delivery tabs,
 *   whose rider waits for the number. A table's or a dine-in
 *   tab's are served at the table. The list is open: a source joins by being named there (CG-34's QR orders, once
 *   they land, by their send).
 * - **What it says**: the number and the state, nothing of the order (no name, label, item or amount): the board
 *   faces customers and its device reaches nothing else.
 *
 * Today's and yesterday's business days are read (an order sent before midnight is made after it), through the
 * stations' board index (their tickets not yet served), so a poll costs a few rows however long the branch's history.
 */

/** Where an order on the board came from: a counter sale, a kiosk's, or a tab by how it is served. */
export type OrderSource = "counter" | "kiosk" | (typeof FULFILLMENT_KINDS)[number];

/** The orders a customers' board shows. Open: CG-34's QR orders join here once they land (by their send). */
// CG-47 (D-500): + delivery orders, called by number when ready for their rider.
export const ORDER_BOARD_SOURCES: readonly OrderSource[] = ["counter", "kiosk", "pickup", "delivery"];

/** Minutes a ready order stays on the board when nobody marks it served. */
export const ORDER_BOARD_READY_MINUTES = 5;

/** The most orders a column holds: a screen shows a few dozen numbers at most. */
export const ORDER_BOARD_LIMIT = 60;

export type OrderBoardState = "preparing" | "ready";

export interface OrderBoardEntry {
  /** What the customer holds: the kitchen's order number, or a kiosk order's ticket. */
  number: string;
  state: OrderBoardState;
  source: OrderSource;
  businessDay: string;
  /** When it entered its state: its first ticket fired (Preparing), its last ticket ready (Ready). */
  since: Date;
}

/** What a board's screen reads: numbers only. */
export interface OrderBoardView {
  preparing: Array<{ number: string }>;
  ready: Array<{ number: string }>;
}

const DAY_MS = 86_400_000;

/** One send's tickets on the board so far. */
interface SendGroup {
  day: string;
  number: number;
  draftId: string | null;
  saleId: string | null;
  /** Any ticket still new or being made. */
  making: boolean;
  firstFired: number;
  lastReady: number;
}

/** The kiosk orders the till settled, by their sale: their ticket and where the till has them. */
interface KioskLink {
  ticket: string;
  status: string;
  readyAt: Date | null;
}

const GONE_KIOSK_STATUSES = new Set(["handed_over", "cancelled", "expired"]);

/**
 * The branch's orders on the board now, Preparing first (oldest first), then Ready (the newest first), each column at
 * most `ORDER_BOARD_LIMIT`. `sources` narrows them (the kiosk's own board reads its kiosk orders alone).
 */
export async function orderBoardEntries(locationId: string, options: { now?: Date; sources?: readonly OrderSource[] } = {}): Promise<OrderBoardEntry[]> {
  const now = options.now ?? new Date();
  const sources = new Set<OrderSource>(options.sources ?? ORDER_BOARD_SOURCES);
  const timeZone = resolveTimeZone((await getSettingsLean()).general?.timezone);
  const days = [...new Set([businessDay(new Date(now.getTime() - DAY_MS), timeZone), businessDay(now, timeZone)])];
  const readyFrom = now.getTime() - ORDER_BOARD_READY_MINUTES * 60_000;
  const db = getDb();
  // The stations the kitchen display shows (switched on, with a screen): only their tickets are marked ready.
  const screens = db
    .select({ id: rstStations._id })
    .from(rstStations)
    .where(and(eq(rstStations.locationId, locationId), eq(rstStations.isActive, true), ne(rstStations.output, "printer")));

  // The branch's order tickets not yet served, today's and yesterday's, on those stations.
  const tickets = await db
    .select({
      businessDay: rstKitchenTickets.businessDay,
      number: rstKitchenTickets.number,
      draftId: rstKitchenTickets.draftId,
      saleId: rstKitchenTickets.saleId,
      status: rstKitchenTickets.status,
      firedAt: rstKitchenTickets.firedAt,
      readyAt: rstKitchenTickets.readyAt,
      updatedAt: rstKitchenTickets.updatedAt,
    })
    .from(rstKitchenTickets)
    .where(
      and(
        inArray(rstKitchenTickets.stationId, screens),
        eq(rstKitchenTickets.locationId, locationId),
        inArray(rstKitchenTickets.status, [...ACTIVE_TICKET_STATUSES]),
        eq(rstKitchenTickets.kind, "order"),
        inArray(rstKitchenTickets.businessDay, days),
      ),
    );

  const groups = new Map<string, SendGroup>();
  for (const ticket of tickets) {
    const day = String(ticket.businessDay);
    const key = `${day}:${ticket.number}`;
    const fired = ticket.firedAt.getTime();
    const group = groups.get(key) ?? { day, number: ticket.number, draftId: null, saleId: null, making: false, firstFired: fired, lastReady: 0 };
    group.draftId ??= ticket.draftId ?? null;
    group.saleId ??= ticket.saleId ?? null;
    group.firstFired = Math.min(group.firstFired, fired);
    if (ticket.status === "ready") group.lastReady = Math.max(group.lastReady, (ticket.readyAt ?? ticket.updatedAt).getTime());
    else group.making = true;
    groups.set(key, group);
  }

  // How each send is served: a tab's by its fulfilment kind; a counter sale's, unless the kiosk's.
  const draftIds = [...new Set([...groups.values()].flatMap((group) => (group.draftId ? [group.draftId] : [])))];
  const saleIds = [...new Set([...groups.values()].flatMap((group) => (!group.draftId && group.saleId ? [group.saleId] : [])))];
  const [drafts, settled] = await Promise.all([
    draftIds.length > 0 ? db.select({ id: saleDrafts._id, kind: saleDrafts.fulfillmentKind }).from(saleDrafts).where(inArray(saleDrafts._id, draftIds)) : Promise.resolve([]),
    saleIds.length > 0
      ? db
          .select({ id: sales._id, ticket: kioskOrders.ticket, status: kioskOrders.status, readyAt: kioskOrders.readyAt })
          .from(sales)
          .innerJoin(kioskOrders, eq(kioskOrders._id, sales.kioskOrderId))
          .where(inArray(sales._id, saleIds))
      : Promise.resolve([]),
  ]);
  const kindOf = new Map(drafts.map((row) => [row.id, row.kind]));
  const kioskOf = new Map<string, KioskLink>(settled.map((row) => [row.id, { ticket: row.ticket, status: row.status, readyAt: row.readyAt ?? null }]));

  const entries: OrderBoardEntry[] = [];
  for (const group of groups.values()) {
    const kiosk = !group.draftId && group.saleId ? kioskOf.get(group.saleId) : undefined;
    const source: OrderSource = group.draftId ? (kindOf.get(group.draftId) ?? "table") : kiosk ? "kiosk" : "counter";
    if (!sources.has(source)) continue;
    if (kiosk && GONE_KIOSK_STATUSES.has(kiosk.status)) continue;
    const ready = !group.making || kiosk?.status === "ready";
    const since = ready ? Math.max(group.lastReady, kiosk?.status === "ready" ? (kiosk.readyAt?.getTime() ?? 0) : 0) || group.firstFired : group.firstFired;
    if (ready && since < readyFrom) continue;
    entries.push({ number: kiosk ? kiosk.ticket : String(group.number), state: ready ? "ready" : "preparing", source, businessDay: group.day, since: new Date(since) });
  }

  // Paid kiosk orders with nothing for a station's screen: by their own status, as the kiosk's board read them (P10).
  if (sources.has("kiosk")) {
    const unrouted = await db
      .select({ ticket: kioskOrders.ticket, status: kioskOrders.status, businessDate: kioskOrders.businessDate, placedAt: kioskOrders.placedAt, paidAt: kioskOrders.paidAt, readyAt: kioskOrders.readyAt })
      .from(kioskOrders)
      .where(
        and(
          eq(kioskOrders.locationId, locationId),
          inArray(kioskOrders.status, ["paid", "ready"]),
          inArray(kioskOrders.businessDate, days),
          notExists(db.select({ one: sql`1` }).from(rstKitchenTickets).where(and(eq(rstKitchenTickets.saleId, kioskOrders.saleId), eq(rstKitchenTickets.kind, "order"), inArray(rstKitchenTickets.stationId, screens)))),
        ),
      );
    for (const order of unrouted) {
      const ready = order.status === "ready";
      const since = (ready ? (order.readyAt ?? order.paidAt ?? order.placedAt) : (order.paidAt ?? order.placedAt)).getTime();
      if (ready && since < readyFrom) continue;
      entries.push({ number: order.ticket, state: ready ? "ready" : "preparing", source: "kiosk", businessDay: order.businessDate, since: new Date(since) });
    }
  }

  const preparing = entries.filter((entry) => entry.state === "preparing").sort((a, b) => a.since.getTime() - b.since.getTime() || a.number.localeCompare(b.number, undefined, { numeric: true }));
  const ready = entries.filter((entry) => entry.state === "ready").sort((a, b) => b.since.getTime() - a.since.getTime() || a.number.localeCompare(b.number, undefined, { numeric: true }));
  return [...preparing.slice(0, ORDER_BOARD_LIMIT), ...ready.slice(0, ORDER_BOARD_LIMIT)];
}

/** CG-36 (D-467): a branch's board as its screen reads it: the numbers in each column, nothing else. */
export async function readOrderBoard(locationId: string, options: { now?: Date } = {}): Promise<OrderBoardView> {
  const entries = await orderBoardEntries(locationId, options);
  return {
    preparing: entries.filter((entry) => entry.state === "preparing").map((entry) => ({ number: entry.number })),
    ready: entries.filter((entry) => entry.state === "ready").map((entry) => ({ number: entry.number })),
  };
}
