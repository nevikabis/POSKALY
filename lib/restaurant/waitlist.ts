import "server-only";

import { and, asc, eq, gte, inArray, lt, or, sql } from "drizzle-orm";
import { AuthorizationError, ConflictError, NotFoundError, ValidationError } from "@/lib/api/errors";
import { canAccessLocation } from "@/lib/access/scope";
import { auditInTransaction } from "@/lib/audit";
import { findCustomerForSale } from "@/lib/customers/customers";
import { newId } from "@/lib/ids";
import { db } from "@/lib/pg/client";
import { locations, rstBookings, rstTables, rstTabs, rstWaitlist, saleDrafts, type RstWaitlistStatus } from "@/lib/pg/schema";
import { sqlState, withTransaction, type Executor, type Tx } from "@/lib/pg/transaction";
import { bumpBranchChanges } from "./notify";
import type { TabActor } from "./restaurant-actor";
import { prepareTabOpen, tabOpenedBy, writeTabOpen } from "./tab-lines";
import { assertMay, isId, readTab, scopeOfActor, textOrNull, type TabView } from "./tab-store";

/**
 * The waitlist (CG-16, D-463; docs/client-gap-plan.md): walk-in guests waiting for a table at a branch, in the order they
 * came. A party has a name, a phone (optional), its size, the wait it was told (minutes), a note; it waits, then is
 * seated (its tab opens at a table, as a booking's seating does, bookings.ts), or leaves without one, or is taken off
 * the list. Closed, never deleted. Rights: the bookings' (`restaurant.tables`).
 *
 * Seating is claimed by a conditional UPDATE of the party (`status = 'waiting'`, the transaction's first statement),
 * then the tab is written with the request key `waitlist_<id>`, then the party is marked seated with its tab: two seats
 * at once give one tab (the second fails with 40001, runs again, finds it seated and answers 409), and a seat sent again
 * after the first answers the tab it opened (`replayed`).
 *
 * The free tables offered for a party (`waitlistTables`) are the branch's active tables with no open tab, those that
 * fit the party first (fewest seats first), each marked when a live booking holds it within the next hour.
 *
 * The branch's devices hear every change on `orders:{branch}` (`waitlist.updated`). Every write leaves its Activity-log
 * row (`restaurantWaitlist`) in its own transaction; the phone and the note are named as changed, never copied.
 */

const WAITLIST_RIGHT = "restaurant.tables";
const NO_RIGHT = "You cannot keep the waitlist";

export const WAITLIST_LIMITS = {
  name: 80,
  phone: 30,
  note: 1000,
  partySize: { min: 1, max: 500 },
  quotedMinutes: { min: 0, max: 600 },
  /** A closed party stays on the list's "earlier" view this long. */
  closedHours: 24,
  /** A table booked within this many minutes is marked on the free tables. */
  bookedSoonMinutes: 60,
  list: 200,
} as const;

const MINUTE = 60_000;

export interface WaitlistEntryView {
  id: string;
  locationId: string;
  name: string;
  phone: string | null;
  customerId: string | null;
  partySize: number;
  quotedMinutes: number | null;
  note: string | null;
  status: RstWaitlistStatus;
  tableId: string | null;
  tableName: string | null;
  tabId: string | null;
  createdBy: string | null;
  /** When the party came (its place in the queue). */
  createdAt: Date;
  seatedAt: Date | null;
  leftAt: Date | null;
  cancelledAt: Date | null;
  updatedAt: Date;
  /** Minutes waited: until now while waiting, else until it was seated or closed. */
  waitedMinutes: number;
}

export interface WaitlistInput {
  locationId: string;
  name: string;
  phone?: string | null;
  customerId?: string | null;
  partySize: number;
  quotedMinutes?: number | null;
  note?: string | null;
}

export type WaitlistChange = Partial<Omit<WaitlistInput, "locationId">>;

type WaitlistRow = typeof rstWaitlist.$inferSelect;

function viewOf(row: WaitlistRow, tableName: string | null, now: Date): WaitlistEntryView {
  const until = row.seatedAt ?? row.leftAt ?? row.cancelledAt ?? now;
  return {
    id: row._id,
    locationId: row.locationId,
    name: row.name,
    phone: row.phone ?? null,
    customerId: row.customerId ?? null,
    partySize: row.partySize,
    quotedMinutes: row.quotedMinutes ?? null,
    note: row.note ?? null,
    status: row.status,
    tableId: row.tableId ?? null,
    tableName: row.tableId ? tableName : null,
    tabId: row.tabId ?? null,
    createdBy: row.createdBy ?? null,
    createdAt: row.createdAt,
    seatedAt: row.seatedAt ?? null,
    leftAt: row.leftAt ?? null,
    cancelledAt: row.cancelledAt ?? null,
    updatedAt: row.updatedAt,
    waitedMinutes: Math.max(0, Math.floor((until.getTime() - row.createdAt.getTime()) / MINUTE)),
  };
}

/** A party by id, with its table's name; null when there is none (another business's is none). */
export async function readWaitlistEntry(id: string, executor: Executor = db, now: Date = new Date()): Promise<WaitlistEntryView | null> {
  if (!isId(id)) return null;
  const [row] = await executor
    .select({ entry: rstWaitlist, tableName: rstTables.name })
    .from(rstWaitlist)
    .leftJoin(rstTables, eq(rstTables._id, rstWaitlist.tableId))
    .where(eq(rstWaitlist._id, id))
    .limit(1);
  return row ? viewOf(row.entry, row.tableName ?? null, now) : null;
}

/** A party the person may see (its branch in their scope), else 404: another branch's party is not named. */
export async function requireWaitlistEntry(actor: Pick<TabActor, "operator">, id: string, now: Date = new Date()): Promise<WaitlistEntryView> {
  assertMay(actor, WAITLIST_RIGHT, NO_RIGHT);
  const entry = await readWaitlistEntry(String(id ?? "").trim().toLowerCase(), db, now);
  if (!entry || !canAccessLocation(scopeOfActor(actor), entry.locationId)) throw new NotFoundError("Waitlist entry");
  return entry;
}

// ---------------------------------------------------------------------------------------------
// Checks

function nameOf(value: unknown): string {
  const name = textOrNull(value, WAITLIST_LIMITS.name + 1);
  if (!name) throw new ValidationError({ name: ["Say whose party it is"] });
  if (name.length > WAITLIST_LIMITS.name) throw new ValidationError({ name: [`A name is at most ${WAITLIST_LIMITS.name} characters`] });
  return name;
}

function partySizeOf(value: unknown): number {
  const { min, max } = WAITLIST_LIMITS.partySize;
  if (typeof value !== "number" || !Number.isInteger(value) || value < min || value > max) throw new ValidationError({ partySize: [`A party is ${min} to ${max} guests`] });
  return value;
}

function quotedOf(value: unknown): number | null {
  if (value === undefined || value === null) return null;
  const { min, max } = WAITLIST_LIMITS.quotedMinutes;
  if (typeof value !== "number" || !Number.isInteger(value) || value < min || value > max) throw new ValidationError({ quotedMinutes: [`A wait is ${min} to ${max} minutes`] });
  return value;
}

async function customerOf(value: unknown): Promise<string | null> {
  if (!value) return null;
  const id = String(value).trim().toLowerCase();
  if (!isId(id) || !(await findCustomerForSale(id))) throw new ValidationError({ customerId: ["Customer not found"] });
  return id;
}

async function branchOf(actor: Pick<TabActor, "operator">, value: unknown): Promise<string> {
  const locationId = String(value ?? "").trim().toLowerCase();
  if (!isId(locationId)) throw new ValidationError({ locationId: ["Choose the branch"] });
  if (!canAccessLocation(scopeOfActor(actor), locationId)) throw new AuthorizationError("You do not work at this branch");
  const [branch] = await db.select({ isActive: locations.isActive }).from(locations).where(eq(locations._id, locationId)).limit(1);
  if (!branch || branch.isActive === false) throw new NotFoundError("Branch");
  return locationId;
}

const STATUS_WORDS: Record<RstWaitlistStatus, string> = { waiting: "waiting", seated: "seated", left: "marked as left", cancelled: "taken off the list" };

function notWaiting(status: RstWaitlistStatus): ConflictError {
  return new ConflictError(`This party is already ${STATUS_WORDS[status]}`, { status });
}

async function emitWaitlistUpdated(tx: Tx, entry: { id: string; locationId: string; status: RstWaitlistStatus }, now: Date): Promise<void> {
  void entry.id;
  void entry.status;
  await bumpBranchChanges(tx, entry.locationId, now);
}

/** The party's facts the Activity log keeps (never the phone or the note). */
function entryFacts(row: Pick<WaitlistRow, "locationId" | "partySize" | "quotedMinutes">) {
  return { locationId: row.locationId, partySize: row.partySize, quotedMinutes: row.quotedMinutes ?? null };
}

async function after(id: string, now: Date): Promise<WaitlistEntryView> {
  return (await readWaitlistEntry(id, db, now))!;
}

// ---------------------------------------------------------------------------------------------
// Add, change, close

/** Puts a party on the branch's waitlist, at its end. */
export async function addToWaitlist(actor: TabActor, input: WaitlistInput, options: { now?: Date } = {}): Promise<WaitlistEntryView> {
  assertMay(actor, WAITLIST_RIGHT, NO_RIGHT);
  const now = options.now ?? new Date();
  const locationId = await branchOf(actor, input.locationId);
  const name = nameOf(input.name);
  const partySize = partySizeOf(input.partySize);
  const quotedMinutes = quotedOf(input.quotedMinutes);
  const customerId = await customerOf(input.customerId);
  const id = newId();
  await withTransaction("restaurant.waitlist.add", async (tx) => {
    await tx.insert(rstWaitlist).values({
      _id: id,
      locationId,
      name,
      phone: textOrNull(input.phone, WAITLIST_LIMITS.phone),
      customerId,
      partySize,
      quotedMinutes,
      note: textOrNull(input.note, WAITLIST_LIMITS.note),
      status: "waiting",
      createdBy: actor.actor.id,
      createdByKind: actor.actor.kind,
      createdAt: now,
      updatedAt: now,
    });
    await auditInTransaction(tx, actor.audit, { action: "CREATE", resource: "restaurantWaitlist", resourceId: id, resourceName: name, metadata: entryFacts({ locationId, partySize, quotedMinutes }) });
    await emitWaitlistUpdated(tx, { id, locationId, status: "waiting" }, now);
  });
  return after(id, now);
}

/** Changes a party still waiting: its name, phone, customer, size, the wait it was told, its note. */
export async function updateWaitlistEntry(actor: TabActor, id: string, change: WaitlistChange, options: { now?: Date } = {}): Promise<WaitlistEntryView> {
  const now = options.now ?? new Date();
  const current = await requireWaitlistEntry(actor, id, now);
  if (current.status !== "waiting") throw notWaiting(current.status);
  const set: Partial<typeof rstWaitlist.$inferInsert> = {};
  if (change.name !== undefined) set.name = nameOf(change.name);
  if (change.phone !== undefined) set.phone = textOrNull(change.phone, WAITLIST_LIMITS.phone);
  if (change.customerId !== undefined) set.customerId = await customerOf(change.customerId);
  if (change.partySize !== undefined) set.partySize = partySizeOf(change.partySize);
  if (change.quotedMinutes !== undefined) set.quotedMinutes = quotedOf(change.quotedMinutes);
  if (change.note !== undefined) set.note = textOrNull(change.note, WAITLIST_LIMITS.note);
  await withTransaction("restaurant.waitlist.update", async (tx) => {
    const [before] = await tx.select().from(rstWaitlist).where(eq(rstWaitlist._id, current.id)).limit(1);
    if (!before) throw new NotFoundError("Waitlist entry");
    const [changed] = await tx
      .update(rstWaitlist)
      .set({ ...set, updatedAt: now })
      .where(and(eq(rstWaitlist._id, current.id), eq(rstWaitlist.status, "waiting")))
      .returning();
    if (!changed) throw notWaiting(before.status);
    const fields = (["name", "phone", "customerId", "partySize", "quotedMinutes", "note"] as const).filter((key) => (before[key] ?? null) !== (changed[key] ?? null));
    if (fields.length > 0) {
      const was = entryFacts(before);
      const is = entryFacts(changed);
      const moved = (Object.keys(was) as Array<keyof typeof was>).filter((key) => was[key] !== is[key]);
      await auditInTransaction(tx, actor.audit, {
          action: "UPDATE",
          resource: "restaurantWaitlist",
          resourceId: changed._id,
          resourceName: changed.name,
          changes: { before: Object.fromEntries(moved.map((key) => [key, was[key]])), after: Object.fromEntries(moved.map((key) => [key, is[key]])), fields },
        });
    }
    await emitWaitlistUpdated(tx, { id: changed._id, locationId: changed.locationId, status: changed.status }, now);
  });
  return after(current.id, now);
}

/** Closes a party still waiting: it left without a table, or it is taken off the list (a mistake, a double entry). */
export async function closeWaitlistEntry(
  actor: TabActor,
  id: string,
  input: { status: "left" | "cancelled"; reason?: string | null },
  options: { now?: Date } = {},
): Promise<WaitlistEntryView> {
  const now = options.now ?? new Date();
  if (input.status !== "left" && input.status !== "cancelled") throw new ValidationError({ status: ["Choose left or cancelled"] });
  const current = await requireWaitlistEntry(actor, id, now);
  if (current.status !== "waiting") throw notWaiting(current.status);
  const reason = textOrNull(input.reason, 500);
  await withTransaction(`restaurant.waitlist.${input.status}`, async (tx) => {
    const [closed] = await tx
      .update(rstWaitlist)
      .set({
        status: input.status,
        ...(input.status === "left" ? { leftAt: now } : { cancelledAt: now }),
        ...(reason ? { note: [current.note, `${input.status === "left" ? "Left" : "Taken off"}: ${reason}`].filter(Boolean).join("\n").slice(0, WAITLIST_LIMITS.note) } : {}),
        updatedAt: now,
      })
      .where(and(eq(rstWaitlist._id, current.id), eq(rstWaitlist.status, "waiting")))
      .returning();
    if (!closed) {
      const [row] = await tx.select({ status: rstWaitlist.status }).from(rstWaitlist).where(eq(rstWaitlist._id, current.id)).limit(1);
      throw notWaiting(row?.status ?? current.status);
    }
    await auditInTransaction(tx, actor.audit, {
        action: "STATUS_CHANGE",
        resource: "restaurantWaitlist",
        resourceId: closed._id,
        resourceName: closed.name,
        changes: { before: { status: "waiting" }, after: { status: input.status } },
        metadata: { ...entryFacts(closed), waitedMinutes: Math.floor((now.getTime() - closed.createdAt.getTime()) / MINUTE), ...(reason ? { reason } : {}) },
      });
    await emitWaitlistUpdated(tx, { id: closed._id, locationId: closed.locationId, status: closed.status }, now);
  });
  return after(current.id, now);
}

// ---------------------------------------------------------------------------------------------
// Seat

export interface SeatWaitlistInput {
  /** The table the party sits at; none: eating in without a table, under the party's name. */
  tableId?: string | null;
  /** The register the tab is opened at, if any (a waiter's device stands at none). */
  registerId?: string | null;
  /** Guests at the table; the party's size by default. */
  guests?: number | null;
}

/** The request key a party's tab is opened with (`^[A-Za-z0-9_-]{8,64}$`). */
export function waitlistTabKey(entryId: string): string {
  return `waitlist_${entryId}`;
}

/**
 * Seats a waiting party: its tab opens at the table chosen (or eating in under its name) with its size, customer and
 * note, and the party is marked seated with its tab, in one transaction. The same seat sent again answers the tab it
 * opened (`replayed`); a party no longer waiting answers 409 with its status.
 */
export async function seatWaitlistEntry(
  actor: TabActor,
  id: string,
  input: SeatWaitlistInput = {},
  options: { now?: Date } = {},
): Promise<{ entry: WaitlistEntryView; tab: TabView; replayed: boolean }> {
  const now = options.now ?? new Date();
  const entry = await requireWaitlistEntry(actor, id, now);
  const key = waitlistTabKey(entry.id);
  const opened = await tabOpenedBy(key);
  if (opened) return { entry: await after(entry.id, now), tab: opened, replayed: true };
  if (entry.status !== "waiting") throw notWaiting(entry.status);
  const tableId = input.tableId ? String(input.tableId).trim().toLowerCase() : null;
  const prepared = await prepareTabOpen(
    actor,
    {
      locationId: entry.locationId,
      registerId: input.registerId ?? null,
      kind: tableId ? "table" : "dine_in",
      tableId,
      label: tableId ? null : entry.name,
      guests: input.guests ?? entry.partySize,
      customerId: entry.customerId,
      notes: [`Waitlist: ${entry.name}${entry.phone ? ` (${entry.phone})` : ""}`, entry.note].filter(Boolean).join("\n"),
      clientRequestId: key,
    },
  );
  try {
    await withTransaction("restaurant.waitlist.seat", async (tx) => {
      // The claim: the first statement, so a second seat waits here and runs again once this one commits.
      const [claimed] = await tx
        .update(rstWaitlist)
        .set({ updatedAt: now })
        .where(and(eq(rstWaitlist._id, entry.id), eq(rstWaitlist.status, "waiting")))
        .returning({ id: rstWaitlist._id });
      if (!claimed) {
        const [row] = await tx.select({ status: rstWaitlist.status }).from(rstWaitlist).where(eq(rstWaitlist._id, entry.id)).limit(1);
        throw notWaiting(row?.status ?? entry.status);
      }
      await writeTabOpen(tx, prepared, actor, now);
      const [seated] = await tx
        .update(rstWaitlist)
        .set({ status: "seated", seatedAt: now, tabId: prepared.tabId, tableId: prepared.tableId, updatedAt: now })
        .where(eq(rstWaitlist._id, entry.id))
        .returning();
      await auditInTransaction(tx, actor.audit, {
          action: "STATUS_CHANGE",
          resource: "restaurantWaitlist",
          resourceId: seated!._id,
          resourceName: seated!.name,
          changes: { before: { status: "waiting" }, after: { status: "seated" } },
          metadata: { ...entryFacts(seated!), tabId: prepared.tabId, tableId: prepared.tableId, guests: prepared.guests ?? null, waitedMinutes: Math.floor((now.getTime() - seated!.createdAt.getTime()) / MINUTE) },
        });
      await emitWaitlistUpdated(tx, { id: seated!._id, locationId: seated!.locationId, status: "seated" }, now);
    });
  } catch (error) {
    // The same seat's tab written by another request first: that tab stands.
    if (sqlState(error) === "23505") {
      const existing = await tabOpenedBy(key);
      if (existing) return { entry: await after(entry.id, now), tab: existing, replayed: true };
    }
    if (sqlState(error) === "23503") throw new ValidationError({ serverId: ["Choose a member of staff"] });
    throw error;
  }
  return { entry: await after(entry.id, now), tab: (await readTab(prepared.tabId))!, replayed: false };
}

// ---------------------------------------------------------------------------------------------
// Read

/**
 * A branch's waitlist in arrival order: the parties waiting (by default), or with `statuses` those too that were seated
 * or closed in the last 24 hours (the panel's "earlier today"). At most 200.
 */
export async function listWaitlist(
  actor: Pick<TabActor, "operator">,
  query: { locationId: string; statuses?: readonly RstWaitlistStatus[] | null; limit?: number },
  options: { now?: Date } = {},
): Promise<WaitlistEntryView[]> {
  assertMay(actor, WAITLIST_RIGHT, NO_RIGHT);
  if (!canAccessLocation(scopeOfActor(actor), query.locationId)) throw new AuthorizationError("You do not work at this branch");
  const now = options.now ?? new Date();
  const statuses = query.statuses && query.statuses.length > 0 ? [...new Set(query.statuses)] : (["waiting"] as RstWaitlistStatus[]);
  const closed = statuses.filter((status) => status !== "waiting");
  const since = new Date(now.getTime() - WAITLIST_LIMITS.closedHours * 60 * MINUTE);
  const limit = Math.min(Math.max(1, query.limit ?? WAITLIST_LIMITS.list), WAITLIST_LIMITS.list);
  const rows = await db
    .select({ entry: rstWaitlist, tableName: rstTables.name })
    .from(rstWaitlist)
    .leftJoin(rstTables, eq(rstTables._id, rstWaitlist.tableId))
    .where(
      and(
        eq(rstWaitlist.locationId, query.locationId),
        or(
          statuses.includes("waiting") ? eq(rstWaitlist.status, "waiting") : undefined,
          closed.length > 0 ? and(inArray(rstWaitlist.status, closed), gte(rstWaitlist.updatedAt, since)) : undefined,
        ),
      ),
    )
    .orderBy(asc(rstWaitlist.createdAt), asc(rstWaitlist._id))
    .limit(limit);
  return rows.map((row) => viewOf(row.entry, row.tableName ?? null, now));
}

export interface WaitlistTableView {
  id: string;
  name: string;
  seats: number;
  floorId: string;
  /** Seats the party: as many seats as guests, or more. */
  fits: boolean;
  /** A live booking holds it within the next hour: when it starts. */
  bookedAt: Date | null;
}

/**
 * The branch's tables free now (active, no open tab), for a party of `partySize`: those that fit first, fewest seats
 * first (the smallest table that seats them), then the rest, largest first (two tables pushed together). A table booked
 * within the next hour is marked with the booking's time.
 */
export async function waitlistTables(actor: Pick<TabActor, "operator">, query: { locationId: string; partySize: number }, options: { now?: Date } = {}): Promise<WaitlistTableView[]> {
  assertMay(actor, WAITLIST_RIGHT, NO_RIGHT);
  if (!canAccessLocation(scopeOfActor(actor), query.locationId)) throw new AuthorizationError("You do not work at this branch");
  const partySize = partySizeOf(query.partySize);
  const now = options.now ?? new Date();
  const soon = new Date(now.getTime() + WAITLIST_LIMITS.bookedSoonMinutes * MINUTE);
  const tables = await db
    .select({ id: rstTables._id, name: rstTables.name, seats: rstTables.seats, floorId: rstTables.floorId })
    .from(rstTables)
    .where(
      and(
        eq(rstTables.locationId, query.locationId),
        eq(rstTables.isActive, true),
        sql`not exists (select 1 from ${rstTabs} join ${saleDrafts} on ${saleDrafts._id} = ${rstTabs.draftId} where ${rstTabs.tableId} = ${rstTables._id} and ${saleDrafts.status} = 'open')`,
      ),
    );
  if (tables.length === 0) return [];
  const booked = await db
    .select({ tableId: rstBookings.tableId, startsAt: rstBookings.startsAt })
    .from(rstBookings)
    .where(
      and(
        inArray(
          rstBookings.tableId,
          tables.map((table) => table.id),
        ),
        eq(rstBookings.status, "booked"),
        lt(rstBookings.startsAt, soon),
        sql`${rstBookings.startsAt} + make_interval(mins => ${rstBookings.durationMinutes}) > ${now.toISOString()}::timestamptz`,
      ),
    )
    .orderBy(asc(rstBookings.startsAt));
  const bookedAt = new Map<string, Date>();
  for (const row of booked) if (row.tableId && !bookedAt.has(row.tableId)) bookedAt.set(row.tableId, row.startsAt);
  return tables
    .map((table) => ({ ...table, fits: table.seats >= partySize, bookedAt: bookedAt.get(table.id) ?? null }))
    .sort((a, b) => {
      if (a.fits !== b.fits) return a.fits ? -1 : 1;
      if (Boolean(a.bookedAt) !== Boolean(b.bookedAt)) return a.bookedAt ? 1 : -1;
      if (a.seats !== b.seats) return a.fits ? a.seats - b.seats : b.seats - a.seats;
      return a.name.localeCompare(b.name);
    });
}
