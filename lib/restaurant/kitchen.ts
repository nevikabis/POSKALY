import "server-only";

import { and, asc, desc, eq, gt, inArray, lt, ne, notInArray, or, sql } from "drizzle-orm";
import { AuthorizationError, ConflictError, NotFoundError, ValidationError } from "@/lib/api/errors";
import { canAccessLocation } from "@/lib/access/scope";
import { addDays, businessDay } from "@/lib/dates/business-time";
import { branchTimeZone } from "@/lib/hr/hr-time-server";
import { db } from "@/lib/pg/client";
import { nextSequence } from "@/lib/pg/counters";
import { products, rstKitchenTicketItems, rstKitchenTickets, rstStations, rstTabs, saleDraftLines, saleDrafts, users } from "@/lib/pg/schema";
import { withTransaction, type Executor, type Tx } from "@/lib/pg/transaction";
import { getSettingsLean } from "@/lib/settings/settings-store";
import { normalizeRestaurantSettings } from "@/lib/settings/sections/restaurant";
import { kitchenLineKey } from "./kitchen-lines";
import { bumpBranchChanges } from "./notify";
import type { TabActor } from "./restaurant-actor";
import {
  ACTIVE_TICKET_STATUSES,
  RESTAURANT_LIMITS,
  isTicketStatus,
  kitchenWaitLimits,
  mayMoveTicket,
  stationPrints,
  ticketOrderType,
  type KitchenWaitLimits,
  type RefireReason,
  type StationOutput,
  type TicketKind,
  type TicketOrderType,
  type TicketPrintStatus,
  type TicketPriority,
  type TicketStatus,
} from "./restaurant-values";
import { kitchenRouterAt } from "./stations";
import { isId, mayDo, scopeOfActor } from "./tab-store";

/**
 * Kitchen tickets (Posmic RST3, D-328). A send makes one ticket per station its items go to (the item's category's
 * stations, else the branch's default station), all under one order number, the branch's for the day, taken inside the
 * send's transaction from a counter; a ticket's items are what was sent, as the kitchen reads them. A ticket is never
 * deleted: items voided after a send are a void ticket to the same stations, and an order ticket whose items were all
 * voided is `void`.
 *
 * The kitchen display moves a ticket new → preparing → ready → served, or one step back (a recall). Every new and moved
 * ticket moves the branch's change counter in the same transaction (notify.ts), so a display polling it sees the change
 * exactly when it commits.
 *
 * v1.1 (docs/port-v1.1/PLAN.md D2, D6): one business; the staff member is a `users` row; no server push (Posmic's
 * `kds:` and `orders:` events are the branch's change counter); no customer "order ready" push; this app's products keep
 * no allergens, dietary marks or prep instructions, so a ticket carries those only when the caller sends them (a
 * re-fire copies the first ticket's). The business day of a ticket, its order number's and the recall list's, is read
 * on the branch's clock (Settings → Branches, else the business's).
 */

export interface KitchenTicketLineView {
  id: string;
  position: number;
  name: string;
  qty: number;
  /** The options' names as sent ("Hot", "No onion"). */
  modifiers: string[];
  note: string | null;
  /** The dish's standing prep instructions as sent, apart from the line note (null: none). */
  prepInstructions: string | null;
  status: "new" | "ready" | "void";
  /** The item it is (null on a void ticket's lines). */
  productId: string | null;
  variantId: string | null;
  /** The product's allergens and dietary flags when it was sent. */
  allergens: string[];
  dietary: string[];
  /** The seat the tab's line is for, as sent; null: shared, or a counter sale's. */
  seat: number | null;
  /** The course it was sent in (1 is Settings → Restaurant's first) and that course's name; null: none. */
  course: number | null;
  courseName: string | null;
}

export interface KitchenTicketView {
  id: string;
  locationId: string;
  stationId: string;
  businessDay: string;
  number: number;
  kind: TicketKind;
  status: TicketStatus;
  tabId: string | null;
  saleId: string | null;
  label: string;
  firedBy: string | null;
  /** The name of the staff member who fired it, read with the ticket as a tab's waiter is; null when unknown (never the id). */
  firedByName: string | null;
  /** The kind of order, from its tab (or counter for a sale's ticket); null when it has neither. */
  orderType: TicketOrderType | null;
  /** The guests at its tab; null when not known or not a seated order. */
  guests: number | null;
  firedAt: Date;
  /** When the kitchen accepted it (the accept step on); null otherwise. */
  acceptedAt: Date | null;
  preparingAt: Date | null;
  readyAt: Date | null;
  servedAt: Date | null;
  /** Rush tickets are made first. */
  priority: TicketPriority;
  /** A re-fire ticket's reason and note (null on others). */
  refireReason: RefireReason | null;
  refireNote: string | null;
  /**
   * Its paper: `none` (its station prints nothing), `waiting` (no till printed it yet), `printed`; when a till claimed it
   * to print (null when none holds it) and when it printed.
   */
  printStatus: TicketPrintStatus;
  printClaimedAt: Date | null;
  printedAt: Date | null;
  /** What the ticket asks for, in order. */
  lines: KitchenTicketLineView[];
}

/** One line going to the kitchen. */
export interface FireItem {
  productId: string;
  name: string;
  qty: number;
  modifiers: readonly string[];
  note: string | null;
  draftLineId?: string | null;
  saleLineId?: string | null;
  /** The variant, when it is one. */
  variantId?: string | null;
  /** The marks as sent (a re-fire copies the first ticket's); none when absent. */
  allergens?: readonly string[];
  dietary?: readonly string[];
  /** Standing prep instructions as sent (a re-fire copies the first ticket's); none when absent. */
  prepInstructions?: string | null;
  /** The seat the tab's line is for. */
  seat?: number | null;
  /** The course the tab's line is in. */
  course?: number | null;
}

type TicketRow = typeof rstKitchenTickets.$inferSelect;
type ItemRow = typeof rstKitchenTicketItems.$inferSelect;

function lineView(item: ItemRow, courses: readonly string[] = []): KitchenTicketLineView {
  return {
    id: item._id,
    position: item.position,
    name: item.name,
    qty: item.qty,
    modifiers: item.modifiers ?? [],
    note: item.note ?? null,
    prepInstructions: item.prepInstructions ?? null,
    status: item.status,
    productId: item.productId ?? null,
    variantId: item.variantId ?? null,
    allergens: item.allergens ?? [],
    dietary: item.dietary ?? [],
    seat: item.seat ?? null,
    course: item.course ?? null,
    courseName: item.course ? (courses[item.course - 1] ?? null) : null,
  };
}

/** What a ticket says beyond its own row: who fired it by name, and what its tab is. */
interface TicketFacts {
  names: ReadonlyMap<string, string>;
  tabs: ReadonlyMap<string, { kind: string; guests: number | null }>;
}

const NO_FACTS: TicketFacts = { names: new Map(), tabs: new Map() };

/** The staff names behind `firedBy` and the tabs behind `draftId`, two reads for any number of tickets. */
async function factsOf(executor: Executor, rows: readonly TicketRow[]): Promise<TicketFacts> {
  const staffIds = [...new Set(rows.map((row) => row.firedBy).filter((id): id is string => typeof id === "string" && isId(id)))];
  const draftIds = [...new Set(rows.map((row) => row.draftId).filter((id): id is string => Boolean(id)))];
  const [people, tabs] = await Promise.all([
    staffIds.length === 0 ? [] : executor.select({ id: users.id, name: users.name }).from(users).where(inArray(users.id, staffIds)),
    draftIds.length === 0
      ? []
      : executor
          .select({ id: saleDrafts._id, kind: saleDrafts.fulfillmentKind, guests: rstTabs.guests })
          .from(saleDrafts)
          .leftJoin(rstTabs, eq(rstTabs.draftId, saleDrafts._id))
          .where(inArray(saleDrafts._id, draftIds)),
  ]);
  return { names: new Map(people.map((person) => [person.id, person.name])), tabs: new Map(tabs.map((tab) => [tab.id, { kind: tab.kind, guests: tab.guests ?? null }])) };
}

function ticketView(row: TicketRow, items: readonly ItemRow[], courses: readonly string[] = [], facts: TicketFacts = NO_FACTS): KitchenTicketView {
  const tab = row.draftId ? facts.tabs.get(row.draftId) : undefined;
  return {
    id: row._id,
    locationId: row.locationId,
    stationId: row.stationId,
    businessDay: String(row.businessDay),
    number: row.number,
    kind: row.kind,
    status: row.status,
    tabId: row.draftId ?? null,
    saleId: row.saleId ?? null,
    label: row.label,
    firedBy: row.firedBy ?? null,
    firedByName: row.firedBy ? (facts.names.get(row.firedBy) ?? null) : null,
    orderType: ticketOrderType(tab?.kind, Boolean(row.saleId)),
    guests: tab?.guests ?? null,
    firedAt: row.firedAt,
    acceptedAt: row.acceptedAt ?? null,
    preparingAt: row.preparingAt ?? null,
    readyAt: row.readyAt ?? null,
    servedAt: row.servedAt ?? null,
    priority: row.priority,
    refireReason: row.refireReason ?? null,
    refireNote: row.refireNote ?? null,
    printStatus: row.printStatus,
    printClaimedAt: row.printClaimedAt ?? null,
    printedAt: row.printedAt ?? null,
    lines: [...items].sort((a, b) => a.position - b.position).map((item) => lineView(item, courses)),
  };
}

/** The business's courses, for the names of the courses a ticket's lines were sent in. */
async function coursesNow(): Promise<string[]> {
  return normalizeRestaurantSettings(((await getSettingsLean()) as { restaurant?: unknown }).restaurant).courses;
}

export async function withItems(executor: Executor, rows: readonly TicketRow[]): Promise<KitchenTicketView[]> {
  if (rows.length === 0) return [];
  const items = await executor.select().from(rstKitchenTicketItems).where(inArray(rstKitchenTicketItems.ticketId, rows.map((row) => row._id)));
  const byTicket = new Map<string, ItemRow[]>();
  for (const item of items) byTicket.set(item.ticketId, [...(byTicket.get(item.ticketId) ?? []), item]);
  const courses = items.some((item) => item.course) ? await coursesNow() : [];
  const facts = await factsOf(executor, rows);
  return rows.map((row) => ticketView(row, byTicket.get(row._id) ?? [], courses, facts));
}

/**
 * The kitchen's clock at a branch: its time zone (Settings → Branches, else the business's), today's business day on
 * it, and the age limits Settings → Restaurant's "Late after" sets (warm from half of it, late from it). The kitchen
 * display reads a ticket's age and whether it is left over from an earlier day against these (kitchen-board.ts).
 */
export interface KitchenClock {
  timeZone: string;
  today: string;
  limits: KitchenWaitLimits;
  now: Date;
}

export async function kitchenClockAt(locationId: string, now: Date = new Date()): Promise<KitchenClock> {
  const settings = await getSettingsLean();
  const timeZone = await branchTimeZone(locationId, settings);
  const restaurant = normalizeRestaurantSettings((settings as { restaurant?: unknown }).restaurant);
  return { timeZone, today: businessDay(now, timeZone), limits: kitchenWaitLimits(restaurant.kitchenLateMinutes), now };
}

/** The branch's next order number for its business day (one per send, shared by its stations' tickets). */
async function nextTicketNumber(tx: Tx, locationId: string, now: Date): Promise<{ day: string; number: number }> {
  const day = businessDay(now, await branchTimeZone(locationId));
  return { day, number: await nextSequence(`kitchen-ticket:${locationId}:${day}`, { tx }) };
}

/** The stations among these whose tickets wait for paper (switched on, their output a printer, a printer named). */
async function printingStationsOf(tx: Tx, stationIds: readonly string[]): Promise<Set<string>> {
  if (stationIds.length === 0) return new Set();
  const rows = await tx.select({ id: rstStations._id, output: rstStations.output, isActive: rstStations.isActive, printer: rstStations.printer }).from(rstStations).where(inArray(rstStations._id, [...stationIds]));
  return new Set(rows.filter(stationPrints).map((row) => row.id));
}

/**
 * rst-t2: the products' menu marks as they stand now (Products → the restaurant card), for the items a send names without
 * them: copied onto each ticket item, so a later menu edit changes no ticket. One read for the whole send.
 */
async function productMarksOf(tx: Tx, items: Iterable<FireItem>): Promise<Map<string, { allergens: string[]; dietary: string[]; prepInstructions: string | null }>> {
  const ids = [...new Set([...items].filter((item) => item.allergens === undefined || item.dietary === undefined || item.prepInstructions === undefined).map((item) => item.productId).filter((id) => isId(id)))];
  if (ids.length === 0) return new Map();
  const rows = await tx
    .select({ id: products._id, allergens: products.allergens, dietary: products.dietary, prepInstructions: products.prepInstructions })
    .from(products)
    .where(inArray(products._id, ids));
  return new Map(rows.map((row) => [row.id, { allergens: row.allergens ?? [], dietary: row.dietary ?? [], prepInstructions: row.prepInstructions ?? null }]));
}

/** Writes one ticket per station with its items; returns them as written, with its priority, or as a re-fire. */
export async function writeTickets(
  tx: Tx,
  params: {
    locationId: string;
    label: string;
    draftId: string | null;
    saleId: string | null;
    sendId?: string | null;
    kind: TicketKind;
    firedBy: string | null;
    now: Date;
    priority?: TicketPriority;
    refire?: { id: string; reason: RefireReason; note: string | null } | null;
  },
  byStation: ReadonlyMap<string, readonly FireItem[]>,
): Promise<KitchenTicketView[]> {
  if (byStation.size === 0) return [];
  const { day, number } = await nextTicketNumber(tx, params.locationId, params.now);
  const label = params.label.trim().slice(0, RESTAURANT_LIMITS.tabLabel) || "—";
  const isVoid = params.kind === "void";
  // A printing station's ticket waits for paper; whichever till prints it claims it first.
  const printing = await printingStationsOf(tx, [...byStation.keys()]);
  const tickets = await tx
    .insert(rstKitchenTickets)
    .values(
      [...byStation.keys()].map((stationId) => ({
        locationId: params.locationId,
        stationId,
        businessDay: day,
        number,
        kind: params.kind,
        status: "new" as const,
        printStatus: printing.has(stationId) ? ("waiting" as const) : ("none" as const),
        draftId: params.draftId,
        saleId: params.saleId,
        sendId: params.sendId ?? null,
        priority: params.priority ?? ("normal" as const),
        refireId: params.refire?.id ?? null,
        refireReason: params.refire?.reason ?? null,
        refireNote: params.refire?.note ?? null,
        label,
        firedBy: params.firedBy,
        firedAt: params.now,
        createdAt: params.now,
        updatedAt: params.now,
      })),
    )
    .returning();
  const marks = isVoid ? new Map() : await productMarksOf(tx, [...byStation.values()].flat());
  const items = await tx
    .insert(rstKitchenTicketItems)
    .values(
      tickets.flatMap((ticket) =>
        (byStation.get(ticket.stationId) ?? []).map((item, position) => ({
          ticketId: ticket._id,
          position,
          draftLineId: item.draftLineId ?? null,
          saleLineId: item.saleLineId ?? null,
          name: item.name.slice(0, 200) || "—",
          qty: item.qty,
          modifiers: [...item.modifiers],
          note: item.note ? item.note.slice(0, RESTAURANT_LIMITS.lineNote) : null,
          prepInstructions: isVoid ? null : ((item.prepInstructions !== undefined ? item.prepInstructions : marks.get(item.productId)?.prepInstructions)?.trim() || null),
          status: "new" as const,
          // The item, and its marks as sent (a void ticket names the line alone).
          productId: !isVoid && isId(item.productId) ? item.productId : null,
          variantId: !isVoid && item.variantId && isId(item.variantId) ? item.variantId : null,
          allergens: isVoid ? [] : [...(item.allergens ?? marks.get(item.productId)?.allergens ?? [])],
          dietary: isVoid ? [] : [...(item.dietary ?? marks.get(item.productId)?.dietary ?? [])],
          seat: item.seat ?? null,
          course: isVoid ? null : (item.course ?? null),
          createdAt: params.now,
        })),
      ),
    )
    .returning();
  const byTicket = new Map<string, ItemRow[]>();
  for (const item of items) byTicket.set(item.ticketId, [...(byTicket.get(item.ticketId) ?? []), item]);
  const courses = items.some((item) => item.course) ? await coursesNow() : [];
  const facts = await factsOf(tx, tickets);
  const views = tickets.map((ticket) => ticketView(ticket, byTicket.get(ticket._id) ?? [], courses, facts));
  await bumpBranchChanges(tx, params.locationId, params.now);
  return views;
}

/**
 * Sends items to the kitchen inside the caller's transaction (a tab's send, a counter sale): each to the stations the
 * one routing rule names (kitchen-routing.ts, which the till follows offline too): the switched-on stations that make its
 * category, else the default station; an item no station takes (a branch without a kitchen set up) is sent to none. One
 * order number covers the send; a tab's send names its row (`sendId`) on every ticket it makes.
 */
export async function fireTickets(
  tx: Tx,
  params: {
    locationId: string;
    label: string;
    draftId?: string | null;
    saleId?: string | null;
    sendId?: string | null;
    items: readonly FireItem[];
    firedBy: string | null;
    now: Date;
    /** Only the stations whose output is one of these (an offline counter sale's late ticket: the screens). */
    outputs?: readonly StationOutput[];
    /** Rush, set at the send; normal by default. */
    priority?: TicketPriority;
  },
): Promise<KitchenTicketView[]> {
  if (params.items.length === 0) return [];
  const router = await kitchenRouterAt(params.locationId, params.items.map((item) => item.productId), tx);
  if (router.stations.length === 0) return [];
  const byStation = new Map<string, FireItem[]>();
  for (const item of params.items) {
    for (const station of router.stationsOf(item.productId)) {
      if (params.outputs && !params.outputs.includes(station.output)) continue;
      byStation.set(station.id, [...(byStation.get(station.id) ?? []), item]);
    }
  }
  return writeTickets(
    tx,
    {
      locationId: params.locationId,
      label: params.label,
      draftId: params.draftId ?? null,
      saleId: params.saleId ?? null,
      sendId: params.sendId ?? null,
      kind: "order",
      firedBy: params.firedBy,
      now: params.now,
      priority: params.priority ?? "normal",
    },
    byStation,
  );
}

/** A sent line voided, whole or in part. */
export interface VoidedItem {
  /** The tab's line voided. */
  lineId: string;
  /** The line's kitchen reference (kitchen-lines.ts): the ticket items name it. */
  draftLineId: string;
  qty: number;
  /** The whole line: its items on the order tickets are voided too. */
  whole: boolean;
  name: string;
  modifiers: readonly string[];
  /**
   * A combo's parts as the kitchen got them ("Family Combo › Burger") and the units voided: each station is told of the
   * parts it made. Without it the line's own name is voided.
   */
  parts?: ReadonlyArray<{ name: string; qty: number }>;
}

/**
 * Tells the kitchen sent items are cancelled, inside the caller's transaction: a void ticket to every station that had
 * them, under a new order number, with the reason as each item's note. A whole line voids its items on the order
 * tickets, and an order ticket not yet served whose items are all void is `void` itself.
 */
export async function voidSentItems(
  tx: Tx,
  params: { locationId: string; label: string; draftId: string; voided: readonly VoidedItem[]; reason: string; firedBy: string | null; now: Date },
): Promise<KitchenTicketView[]> {
  if (params.voided.length === 0) return [];
  const lineIds = [...new Set(params.voided.map((item) => item.draftLineId))];
  const sent = await tx
    .select({ ticketId: rstKitchenTicketItems.ticketId, draftLineId: rstKitchenTicketItems.draftLineId, stationId: rstKitchenTickets.stationId, name: rstKitchenTicketItems.name })
    .from(rstKitchenTicketItems)
    .innerJoin(rstKitchenTickets, eq(rstKitchenTickets._id, rstKitchenTicketItems.ticketId))
    .where(and(inArray(rstKitchenTicketItems.draftLineId, lineIds), eq(rstKitchenTickets.kind, "order")));
  const stationsOf = new Map<string, Set<string>>();
  for (const row of sent) {
    const set = stationsOf.get(String(row.draftLineId)) ?? new Set<string>();
    set.add(row.stationId);
    stationsOf.set(String(row.draftLineId), set);
  }
  // A whole line voids its items only when no part of it is left on any tab (a split line's other parts are still
  // made); the draft lines were voided before this is called.
  const wholeAsked = [...new Set(params.voided.filter((item) => item.whole).map((item) => item.draftLineId))];
  const stillLive =
    wholeAsked.length > 0
      ? await tx
          .selectDistinct({ reference: kitchenLineKey })
          .from(saleDraftLines)
          .where(and(inArray(kitchenLineKey, wholeAsked), inArray(saleDraftLines.status, ["sent", "fulfilled"])))
      : [];
  const live = new Set(stillLive.map((row) => row.reference));
  const whole = wholeAsked.filter((reference) => !live.has(reference));
  if (whole.length > 0) {
    await tx.update(rstKitchenTicketItems).set({ status: "void" }).where(and(inArray(rstKitchenTicketItems.draftLineId, whole), ne(rstKitchenTicketItems.status, "void")));
    const touched = [...new Set(sent.filter((row) => whole.includes(String(row.draftLineId))).map((row) => row.ticketId))];
    if (touched.length > 0) {
      // An order ticket left with nothing to make is void; one already served stays on the record as served.
      const emptied = await tx
        .update(rstKitchenTickets)
        .set({ status: "void", updatedAt: params.now })
        .where(
          and(
            inArray(rstKitchenTickets._id, touched),
            inArray(rstKitchenTickets.status, [...ACTIVE_TICKET_STATUSES]),
            sql`not exists (select 1 from ${rstKitchenTicketItems} i where i.ticket_id = ${rstKitchenTickets._id} and i.status <> 'void')`,
          ),
        )
        .returning({ id: rstKitchenTickets._id });
      if (emptied.length > 0) await bumpBranchChanges(tx, params.locationId, params.now);
    }
  }
  const byStation = new Map<string, FireItem[]>();
  for (const item of params.voided) {
    for (const station of stationsOf.get(item.draftLineId) ?? []) {
      // A combo's parts this station made, by the names it was sent; else the line itself.
      const made = new Set(sent.filter((row) => row.stationId === station && String(row.draftLineId) === item.draftLineId).map((row) => row.name));
      const parts = (item.parts ?? []).filter((part) => made.has(part.name));
      const lines = parts.length > 0 ? parts.map((part) => ({ name: part.name, qty: part.qty, modifiers: [] as string[] })) : [{ name: item.name, qty: item.qty, modifiers: item.modifiers }];
      byStation.set(station, [...(byStation.get(station) ?? []), ...lines.map((line) => ({ productId: "", ...line, note: params.reason, draftLineId: item.draftLineId }))]);
    }
  }
  return writeTickets(tx, { locationId: params.locationId, label: params.label, draftId: params.draftId, saleId: null, kind: "void", firedBy: params.firedBy, now: params.now }, byStation);
}

/** The tickets one send of a tab made, in station order of writing (none when no item went to a station). */
export async function ticketsOfSend(sendId: string, executor: Executor = db): Promise<KitchenTicketView[]> {
  const rows = await executor.select().from(rstKitchenTickets).where(eq(rstKitchenTickets.sendId, sendId)).orderBy(asc(rstKitchenTickets.firedAt), asc(rstKitchenTickets._id));
  return withItems(executor, rows);
}

/** The tickets one re-fire made, in the order written. */
export async function ticketsOfRefire(refireId: string, executor: Executor = db): Promise<KitchenTicketView[]> {
  const rows = await executor.select().from(rstKitchenTickets).where(eq(rstKitchenTickets.refireId, refireId)).orderBy(asc(rstKitchenTickets.firedAt), asc(rstKitchenTickets._id));
  return withItems(executor, rows);
}

/** An item as sent, with its ticket's station and the line it came from. */
export interface SentKitchenItem {
  stationId: string;
  ticketId: string;
  item: KitchenTicketLineView;
  draftLineId: string | null;
  saleLineId: string | null;
}

/** The order tickets' items (not voided) naming these kitchen references, oldest first, with their stations. */
export async function sentItemsOfLines(executor: Executor, references: readonly string[]): Promise<SentKitchenItem[]> {
  if (references.length === 0) return [];
  const rows = await executor
    .select({ item: rstKitchenTicketItems, stationId: rstKitchenTickets.stationId })
    .from(rstKitchenTicketItems)
    .innerJoin(rstKitchenTickets, eq(rstKitchenTickets._id, rstKitchenTicketItems.ticketId))
    .where(and(inArray(rstKitchenTicketItems.draftLineId, [...references]), eq(rstKitchenTickets.kind, "order"), ne(rstKitchenTicketItems.status, "void")))
    .orderBy(asc(rstKitchenTickets.firedAt), asc(rstKitchenTicketItems.position));
  return rows.map(({ item, stationId }) => ({ stationId, ticketId: item.ticketId, item: lineView(item), draftLineId: item.draftLineId ?? null, saleLineId: item.saleLineId ?? null }));
}

/** A tab's tickets follow its lines into another tab (a merge); the merge's own write moves the branch's counter. */
export async function moveTabTickets(tx: Tx, fromTabId: string, toTabId: string, now: Date): Promise<void> {
  await tx.update(rstKitchenTickets).set({ draftId: toTabId, updatedAt: now }).where(eq(rstKitchenTickets.draftId, fromTabId));
}

// ---------------------------------------------------------------------------------------------
// The kitchen display

/** Where a page of tickets ends: the last ticket's time in the list's order (fired; served for the recall list), as PostgreSQL's text, and its id. */
export interface TicketKey {
  t: string;
  id: string;
}

/**
 * A branch's tickets, oldest first, one keyset page at a time: those not yet served by default (the board), one status,
 * or all of them (`all`); one station's or every station's.
 */
export async function listKitchenTicketsPage(
  actor: Pick<TabActor, "operator">,
  query: { locationId: string; stationId?: string | null; status?: TicketStatus | "active" | "all" | null; tabId?: string | null; saleId?: string | null; limit?: number; after?: TicketKey | null },
): Promise<{ tickets: KitchenTicketView[]; next: TicketKey | null }> {
  if (!canAccessLocation(scopeOfActor(actor), query.locationId)) throw new AuthorizationError("You do not work at this branch");
  const limit = Math.min(Math.max(1, query.limit ?? 50), 200);
  const status = query.status ?? "active";
  if (status !== "active" && status !== "all" && !isTicketStatus(status)) throw new ValidationError({ status: ["Unknown ticket status"] });
  const after = query.after ? sql`${query.after.t}::timestamptz` : null;
  const rows = await db
    .select({ ticket: rstKitchenTickets, cursorT: sql<string>`${rstKitchenTickets.firedAt}::text` })
    .from(rstKitchenTickets)
    .where(
      and(
        eq(rstKitchenTickets.locationId, query.locationId),
        query.stationId ? eq(rstKitchenTickets.stationId, query.stationId) : undefined,
        query.tabId ? eq(rstKitchenTickets.draftId, query.tabId) : undefined,
        // A counter sale's tickets, for the till that rang it up to print on the stations' printers.
        query.saleId ? eq(rstKitchenTickets.saleId, query.saleId) : undefined,
        // `all` is every status, for a reprint of a tab's or a sale's tickets.
        status === "all" ? undefined : status === "active" ? inArray(rstKitchenTickets.status, [...ACTIVE_TICKET_STATUSES]) : eq(rstKitchenTickets.status, status),
        after && query.after ? or(gt(rstKitchenTickets.firedAt, after), and(eq(rstKitchenTickets.firedAt, after), gt(rstKitchenTickets._id, query.after.id))) : undefined,
      ),
    )
    .orderBy(asc(rstKitchenTickets.firedAt), asc(rstKitchenTickets._id))
    .limit(limit + 1);
  const page = rows.slice(0, limit);
  const last = page[page.length - 1];
  return {
    tickets: await withItems(db, page.map((row) => row.ticket)),
    next: rows.length > limit && last ? { t: last.cursorT, id: last.ticket._id } : null,
  };
}

/** The most tickets one page of a kitchen display's recall list holds, and its default. */
export const RECALL_LIMIT = { max: 50, default: 20 } as const;

/**
 * A kitchen display's recall list, the branch's tickets served lately, the last served first, one keyset page at a
 * time: a ticket marked served by mistake is brought back from here. "Lately" is this business day and the one before
 * on the branch's clock (a ticket fired before midnight is served after it), read through the branch's day-numbered
 * index; a station's alone when one is named.
 */
export async function listRecentlyServedTickets(
  actor: Pick<TabActor, "operator">,
  query: { locationId: string; stationId?: string | null; limit?: number; after?: TicketKey | null },
  options: { now?: Date } = {},
): Promise<{ tickets: KitchenTicketView[]; next: TicketKey | null }> {
  if (!canAccessLocation(scopeOfActor(actor), query.locationId)) throw new AuthorizationError("You do not work at this branch");
  const limit = Math.min(Math.max(1, query.limit ?? RECALL_LIMIT.default), RECALL_LIMIT.max);
  const { today } = await kitchenClockAt(query.locationId, options.now ?? new Date());
  const days = [addDays(today, -1), today];
  const after = query.after ? sql`${query.after.t}::timestamptz` : null;
  const rows = await db
    .select({ ticket: rstKitchenTickets, cursorT: sql<string>`${rstKitchenTickets.servedAt}::text` })
    .from(rstKitchenTickets)
    .where(
      and(
        eq(rstKitchenTickets.locationId, query.locationId),
        inArray(rstKitchenTickets.businessDay, days),
        eq(rstKitchenTickets.status, "served"),
        query.stationId ? eq(rstKitchenTickets.stationId, query.stationId) : undefined,
        after && query.after ? or(lt(rstKitchenTickets.servedAt, after), and(eq(rstKitchenTickets.servedAt, after), lt(rstKitchenTickets._id, query.after.id))) : undefined,
      ),
    )
    .orderBy(desc(rstKitchenTickets.servedAt), desc(rstKitchenTickets._id))
    .limit(limit + 1);
  const page = rows.slice(0, limit);
  const last = page[page.length - 1];
  return {
    tickets: await withItems(db, page.map((row) => row.ticket)),
    next: rows.length > limit && last ? { t: last.cursorT, id: last.ticket._id } : null,
  };
}

export async function readKitchenTicket(actor: Pick<TabActor, "operator">, id: string): Promise<KitchenTicketView> {
  const [row] = isId(id) ? await db.select().from(rstKitchenTickets).where(eq(rstKitchenTickets._id, id)).limit(1) : [];
  if (!row || !canAccessLocation(scopeOfActor(actor), row.locationId)) throw new NotFoundError("Kitchen ticket");
  return (await withItems(db, [row]))[0]!;
}

/** A void ticket is only acknowledged (new → served) or brought back (served → new). */
function mayMove(kind: TicketKind, from: TicketStatus, to: TicketStatus): boolean {
  if (kind === "void") return (from === "new" && to === "served") || (from === "served" && to === "new");
  return mayMoveTicket(from, to);
}

const STAMP: Partial<Record<TicketStatus, "acceptedAt" | "preparingAt" | "readyAt" | "servedAt">> = { accepted: "acceptedAt", preparing: "preparingAt", ready: "readyAt", served: "servedAt" };

/** The accept step is on (Settings → Restaurant `kitchenAccept`). */
async function kitchenAcceptsTickets(): Promise<boolean> {
  return normalizeRestaurantSettings(((await getSettingsLean()) as { restaurant?: unknown }).restaurant).kitchenAccept;
}

/**
 * Moves a ticket on the board (the kitchen: preparing, ready; the floor: served), stamping when it reached the status.
 * The same status again is answered as it stands; a move another screen made first is a 409 with the status it found.
 */
export async function moveKitchenTicket(actor: Pick<TabActor, "operator">, id: string, input: { status: unknown }, options: { now?: Date } = {}): Promise<KitchenTicketView> {
  if (!mayDo(actor, "restaurant.kitchen") && !mayDo(actor, "restaurant.tables")) throw new AuthorizationError("You cannot move kitchen tickets");
  const to = input.status;
  if (!isTicketStatus(to) || to === "void") throw new ValidationError({ status: ["Choose new, accepted, preparing, ready or served"] });
  const ticket = await readKitchenTicket(actor, id);
  if (ticket.status === to) return ticket;
  if (!mayMove(ticket.kind, ticket.status, to)) throw new ConflictError(`A ${ticket.status} ticket cannot be moved to ${to}`, { status: ticket.status });
  // "accepted" only while the business has the kitchen accept its tickets (off: new → preparing).
  if (to === "accepted" && (ticket.kind === "void" || !(await kitchenAcceptsTickets()))) throw new ConflictError("The kitchen's accept step is off", { status: ticket.status });
  const now = options.now ?? new Date();
  const stamp = STAMP[to];
  await withTransaction("restaurant.kitchen.move", async (tx) => {
    const [moved] = await tx
      .update(rstKitchenTickets)
      .set({ status: to, updatedAt: now, ...(stamp ? { [stamp]: now } : {}) })
      .where(and(eq(rstKitchenTickets._id, ticket.id), eq(rstKitchenTickets.status, ticket.status)))
      .returning({ id: rstKitchenTickets._id });
    if (!moved) {
      const [current] = await tx.select({ status: rstKitchenTickets.status }).from(rstKitchenTickets).where(eq(rstKitchenTickets._id, ticket.id)).limit(1);
      throw new ConflictError("This ticket was moved meanwhile", { status: current?.status ?? null });
    }
    // Ready at the pass: what is still being made is made.
    if (to === "ready" || to === "served") {
      await tx.update(rstKitchenTicketItems).set({ status: "ready" }).where(and(eq(rstKitchenTicketItems.ticketId, ticket.id), notInArray(rstKitchenTicketItems.status, ["void", "ready"])));
    }
    // Called back from the pass to be made again: its items are not ready either.
    if (ticket.status === "ready" && (to === "new" || to === "preparing")) {
      await tx.update(rstKitchenTicketItems).set({ status: "new" }).where(and(eq(rstKitchenTicketItems.ticketId, ticket.id), eq(rstKitchenTicketItems.status, "ready")));
    }
    // The board, and every tab holding these items (the floor's "food ready"), are the branch's: one counter tells them.
    await bumpBranchChanges(tx, ticket.locationId, now);
  });
  return readKitchenTicket(actor, ticket.id);
}

/**
 * One item of a ticket marked ready, or back to new, by a tap on the kitchen display. The ticket follows its items:
 * every item not voided ready makes it ready; an item back to new makes a ready ticket preparing; the first item ready
 * on a new ticket makes it preparing. The same status again is answered as it stands; an item or a ticket another
 * screen moved first is a 409 with the status found.
 *
 * Two screens marking two items of one ticket at once: each first writes the ticket's row (REPEATABLE READ), so the
 * second waits, fails with 40001 once the first commits and runs again on a fresh snapshot (`withTransaction`), where
 * it sees the first's item: the ticket's status is worked out from every item as committed.
 */
export async function moveKitchenTicketItem(
  actor: Pick<TabActor, "operator">,
  ticketId: string,
  itemId: string,
  input: { status: unknown },
  options: { now?: Date } = {},
): Promise<KitchenTicketView> {
  if (!mayDo(actor, "restaurant.kitchen")) throw new AuthorizationError("You cannot mark kitchen items");
  const to = input.status;
  if (to !== "ready" && to !== "new") throw new ValidationError({ status: ["Choose ready or new"] });
  const ticket = await readKitchenTicket(actor, ticketId);
  const item = ticket.lines.find((line) => line.id === String(itemId ?? "").toLowerCase());
  if (!item) throw new NotFoundError("Kitchen item");
  // A re-fire's items are made and marked as an order's.
  if (ticket.kind === "void") throw new ConflictError("A void ticket's items are only acknowledged", { status: ticket.status });
  if (!(ACTIVE_TICKET_STATUSES as readonly string[]).includes(ticket.status)) throw new ConflictError(`This ticket is already ${ticket.status}`, { status: ticket.status });
  if (item.status === "void") throw new ConflictError("This item was voided", { status: "void" });
  if (item.status === to) return ticket;
  const now = options.now ?? new Date();
  await withTransaction("restaurant.kitchen.item", async (tx) => {
    const [guard] = await tx
      .update(rstKitchenTickets)
      .set({ updatedAt: now })
      .where(and(eq(rstKitchenTickets._id, ticket.id), inArray(rstKitchenTickets.status, [...ACTIVE_TICKET_STATUSES])))
      .returning({ status: rstKitchenTickets.status });
    if (!guard) {
      const [current] = await tx.select({ status: rstKitchenTickets.status }).from(rstKitchenTickets).where(eq(rstKitchenTickets._id, ticket.id)).limit(1);
      throw new ConflictError("This ticket was moved meanwhile", { status: current?.status ?? null });
    }
    const [marked] = await tx
      .update(rstKitchenTicketItems)
      .set({ status: to })
      .where(and(eq(rstKitchenTicketItems._id, item.id), eq(rstKitchenTicketItems.ticketId, ticket.id), eq(rstKitchenTicketItems.status, item.status)))
      .returning({ id: rstKitchenTicketItems._id });
    if (!marked) {
      const [current] = await tx.select({ status: rstKitchenTicketItems.status }).from(rstKitchenTicketItems).where(eq(rstKitchenTicketItems._id, item.id)).limit(1);
      throw new ConflictError("This item was marked meanwhile", { status: current?.status ?? null });
    }
    const [left] = await tx
      .select({ waiting: sql<number>`count(*) filter (where ${rstKitchenTicketItems.status} = 'new')::int` })
      .from(rstKitchenTicketItems)
      .where(eq(rstKitchenTicketItems.ticketId, ticket.id));
    const from = guard.status;
    // The first item ready on a new or accepted ticket makes it preparing.
    const next: TicketStatus = to === "ready" ? ((left?.waiting ?? 0) === 0 ? "ready" : from === "new" || from === "accepted" ? "preparing" : from) : from === "ready" ? "preparing" : from;
    if (next !== from) {
      await tx
        .update(rstKitchenTickets)
        .set({
          status: next,
          updatedAt: now,
          ...(next === "ready" ? { readyAt: now } : {}),
          ...(next === "preparing" ? { preparingAt: sql`coalesce(${rstKitchenTickets.preparingAt}, ${now.toISOString()}::timestamptz)` } : {}),
        })
        .where(eq(rstKitchenTickets._id, ticket.id));
    }
    // The displays redraw the ticket (its items' ticks) even when its status stands.
    await bumpBranchChanges(tx, ticket.locationId, now);
  });
  return readKitchenTicket(actor, ticket.id);
}
