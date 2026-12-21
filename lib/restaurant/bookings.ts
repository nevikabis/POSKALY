import "server-only";

import { and, asc, eq, gt, gte, inArray, lt, ne, or, sql } from "drizzle-orm";
import { AuthorizationError, ConflictError, NotFoundError, ValidationError } from "@/lib/api/errors";
import { canAccessLocation } from "@/lib/access/scope";
import { postCustomerReceiptSafely } from "@/lib/accounting/post-events";
import { auditInTransaction } from "@/lib/audit";
import { findCustomerForSale } from "@/lib/customers/customers";
import { newId } from "@/lib/ids";
import { db } from "@/lib/pg/client";
import { locations, rstBookings, rstTables, type RstBookingDepositStatus, type RstBookingStatus } from "@/lib/pg/schema";
import { sqlState, withTransaction, type Executor, type Tx } from "@/lib/pg/transaction";
import { postingsQueued } from "@/lib/port-shims/posting-queue";
import { keepCustomerAdvanceInTx } from "@/lib/receivables/customer-receipts";
import { bumpBranchChanges } from "./notify";
import type { TabActor } from "./restaurant-actor";
import { restaurantSettings } from "./restaurant-switch";
import { prepareTabOpen, tabOpenedBy, writeTabOpen } from "./tab-lines";
import { assertMay, isId, readTab, scopeOfActor, textOrNull, type TabView } from "./tab-store";

/**
 * Table bookings (RST16, D-372; docs/restaurant-gap-plan.md RG-21, DEC-10): a table booked ahead by name and phone (a
 * customer when known), how many, when and for how long; no SMS, no self-booking yet (CG-18, D-463: a deposit may be taken,
 * booking-deposits.ts; a booking closed with one held keeps it or owes it back, `depositOnClose`). A booking is made,
 * changed, cancelled, marked a no-show (15 minutes after its time at the earliest), or seated: its tab opens at the
 * table with its party, and the booking names the tab. Never "reservations": `sales/reservations.ts` is the stock holds.
 *
 * Two bookings on one table never overlap unless the person says so (`allowOverlap`). Every transaction here runs at
 * REPEATABLE READ, whose snapshot is taken at its first statement, and a lock taken later does not refresh it
 * (§0.4 (1), `packages/db/src/counters.ts`). So a booking write first raises `rst_tables.booking_version` on the
 * table(s) it touches (both, in id order, on a move): a real UPDATE. A second request on the same table waits for that
 * row, then fails with 40001 once the first commits; `withTransaction` runs it again on a fresh snapshot, which sees
 * the first booking, and the overlap check answers 409. A booking at no table needs no guard. (A later option: an
 * exclusion constraint over `tstzrange`, which needs btree_gist; see the migration.)
 *
 * Seating is claimed by a conditional UPDATE of the booking (`status = 'booked'`, the transaction's first statement),
 * then the tab is written with the request key `booking_<id>`, then the booking is marked seated with its tab: two
 * seats at once give one tab (the second fails with 40001, runs again, finds the booking seated, and answers 409),
 * and a seat sent again after the first answers the tab it opened.
 *
 * The branch's devices hear every change on `orders:{branch}` (`booking.updated`). Rights: `restaurant.tables`.
 *
 * Every write leaves its Activity-log row (`restaurantBooking`, RSTF1, D-379) in its own transaction: made, changed
 * (which fields; the table, time, length and party before and after), cancelled (with its reason), marked a no-show
 * or seated (with its tab). The guest's phone and the note are named as changed, never copied into the log.
 */

const BOOKINGS_RIGHT = "restaurant.tables";
const NO_RIGHT = "You cannot take tables' bookings";

export const BOOKING_LIMITS = {
  name: 80,
  phone: 30,
  note: 1000,
  partySize: { min: 1, max: 500 },
  duration: { min: 15, max: 720, default: 90 },
  /** A no-show is marked this long after the booked time at the earliest (DEC-10). */
  noShowAfterMinutes: 15,
  /** How far back a booking may be made (a booking written down late), and how far ahead. */
  pastHours: 24,
  aheadDays: 366,
  /** A list reads at most this many days at once. */
  listDays: 31,
} as const;

/** The statuses that hold a table: a booking expected, or seated there. */
const HOLDING: RstBookingStatus[] = ["booked", "seated"];

export interface BookingView {
  id: string;
  locationId: string;
  tableId: string | null;
  tableName: string | null;
  name: string;
  phone: string | null;
  customerId: string | null;
  partySize: number;
  startsAt: Date;
  durationMinutes: number;
  endsAt: Date;
  status: RstBookingStatus;
  note: string | null;
  tabId: string | null;
  createdBy: string | null;
  seatedAt: Date | null;
  cancelledAt: Date | null;
  noShowAt: Date | null;
  /** CG-18 (D-463): the deposit taken for it (a customer receipt left as the customer's advance), and where it stands. */
  deposit: BookingDepositView | null;
  createdAt: Date;
  updatedAt: Date;
}

export interface BookingDepositView {
  amount: number;
  status: RstBookingDepositStatus;
  receiptId: string;
  /** The tab's sale it paid toward (applied). */
  saleId: string | null;
  /** When it was applied, kept, owed back or paid back. */
  settledAt: Date | null;
}

export interface BookingInput {
  locationId: string;
  tableId?: string | null;
  name: string;
  phone?: string | null;
  customerId?: string | null;
  partySize: number;
  /** An instant (ISO-8601) or a Date. */
  startsAt: string | Date;
  durationMinutes?: number | null;
  note?: string | null;
  /** Keep the booking though the table is booked then (the person was told, and chose to). */
  allowOverlap?: boolean | null;
}

export type BookingChange = Partial<Omit<BookingInput, "locationId">>;

type BookingRow = typeof rstBookings.$inferSelect;

const MINUTE = 60_000;

function viewOf(row: BookingRow, tableName: string | null): BookingView {
  return {
    id: row._id,
    locationId: row.locationId,
    tableId: row.tableId ?? null,
    tableName: row.tableId ? tableName : null,
    name: row.name,
    phone: row.phone ?? null,
    customerId: row.customerId ?? null,
    partySize: row.partySize,
    startsAt: row.startsAt,
    durationMinutes: row.durationMinutes,
    endsAt: new Date(row.startsAt.getTime() + row.durationMinutes * MINUTE),
    status: row.status,
    note: row.note ?? null,
    tabId: row.tabId ?? null,
    createdBy: row.createdBy ?? null,
    seatedAt: row.seatedAt ?? null,
    cancelledAt: row.cancelledAt ?? null,
    noShowAt: row.noShowAt ?? null,
    deposit:
      row.depositReceiptId && row.depositStatus && row.depositAmount !== null
        ? { amount: row.depositAmount, status: row.depositStatus, receiptId: row.depositReceiptId, saleId: row.depositSaleId ?? null, settledAt: row.depositSettledAt ?? null }
        : null,
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
  };
}

/** A booking by id, with its table's name; null when there is none (another business's is none). */
export async function readBooking(id: string, executor: Executor = db): Promise<BookingView | null> {
  if (!isId(id)) return null;
  const [row] = await executor
    .select({ booking: rstBookings, tableName: rstTables.name })
    .from(rstBookings)
    .leftJoin(rstTables, eq(rstTables._id, rstBookings.tableId))
    .where(eq(rstBookings._id, id))
    .limit(1);
  return row ? viewOf(row.booking, row.tableName ?? null) : null;
}

/** A booking the person may see (its branch in their scope), else 404: another branch's booking is not named. */
export async function requireBooking(actor: Pick<TabActor, "operator">, id: string, executor: Executor = db): Promise<BookingView> {
  assertMay(actor, BOOKINGS_RIGHT, NO_RIGHT);
  const booking = await readBooking(String(id ?? "").trim().toLowerCase(), executor);
  if (!booking || !canAccessLocation(scopeOfActor(actor), booking.locationId)) throw new NotFoundError("Booking");
  return booking;
}

// ---------------------------------------------------------------------------------------------
// Checks

function nameOf(value: unknown): string {
  const name = textOrNull(value, BOOKING_LIMITS.name + 1);
  if (!name) throw new ValidationError({ name: ["Say whose booking it is"] });
  if (name.length > BOOKING_LIMITS.name) throw new ValidationError({ name: [`A name is at most ${BOOKING_LIMITS.name} characters`] });
  return name;
}

function partySizeOf(value: unknown): number {
  const { min, max } = BOOKING_LIMITS.partySize;
  if (typeof value !== "number" || !Number.isInteger(value) || value < min || value > max) throw new ValidationError({ partySize: [`A party is ${min} to ${max} guests`] });
  return value;
}

function durationOf(value: unknown): number {
  if (value === undefined || value === null) return BOOKING_LIMITS.duration.default;
  const { min, max } = BOOKING_LIMITS.duration;
  if (typeof value !== "number" || !Number.isInteger(value) || value < min || value > max) throw new ValidationError({ durationMinutes: [`A booking lasts ${min} to ${max} minutes`] });
  return value;
}

function startsAtOf(value: unknown, now: Date): Date {
  const at = value instanceof Date ? new Date(value.getTime()) : typeof value === "string" ? new Date(value) : new Date(Number.NaN);
  if (Number.isNaN(at.getTime())) throw new ValidationError({ startsAt: ["Choose the date and time"] });
  if (at.getTime() < now.getTime() - BOOKING_LIMITS.pastHours * 60 * MINUTE) throw new ValidationError({ startsAt: ["That time has passed"] });
  if (at.getTime() > now.getTime() + BOOKING_LIMITS.aheadDays * 24 * 60 * MINUTE) throw new ValidationError({ startsAt: [`Book at most ${BOOKING_LIMITS.aheadDays} days ahead`] });
  return at;
}

async function tableOfBranch(tableId: string, locationId: string): Promise<{ id: string; name: string }> {
  const id = String(tableId).trim().toLowerCase();
  const [table] = isId(id)
    ? await db.select({ id: rstTables._id, name: rstTables.name, locationId: rstTables.locationId, isActive: rstTables.isActive }).from(rstTables).where(eq(rstTables._id, id)).limit(1)
    : [];
  if (!table || table.locationId !== locationId || !table.isActive) throw new ValidationError({ tableId: ["Choose a table of this branch"] });
  return { id: table.id, name: table.name };
}

async function customerOf(value: unknown): Promise<string | null> {
  if (!value) return null;
  const id = String(value).trim().toLowerCase();
  if (!isId(id) || !(await findCustomerForSale(id))) throw new ValidationError({ customerId: ["Customer not found"] });
  return id;
}

async function branchOf(actor: TabActor, value: unknown): Promise<string> {
  const locationId = String(value ?? "").trim().toLowerCase();
  if (!isId(locationId)) throw new ValidationError({ locationId: ["Choose the branch"] });
  if (!canAccessLocation(scopeOfActor(actor), locationId)) throw new AuthorizationError("You do not work at this branch");
  const [branch] = await db.select({ isActive: locations.isActive }).from(locations).where(eq(locations._id, locationId)).limit(1);
  if (!branch || branch.isActive === false) throw new NotFoundError("Branch");
  return locationId;
}

const STATUS_WORDS: Record<RstBookingStatus, string> = { booked: "booked", seated: "seated", cancelled: "cancelled", no_show: "marked as a no-show" };

function notBooked(status: RstBookingStatus): ConflictError {
  return new ConflictError(`This booking is already ${STATUS_WORDS[status]}`, { status });
}

// ---------------------------------------------------------------------------------------------
// The guard and the overlap

/**
 * Raises the tables' booking guard (a real UPDATE, in id order): the first statement of a booking write, so the
 * transaction's snapshot is taken after it and a concurrent write to the same table fails with 40001.
 */
async function guardTables(tx: Tx, tableIds: ReadonlyArray<string | null | undefined>): Promise<void> {
  const ids = [...new Set(tableIds.filter((id): id is string => typeof id === "string" && id !== ""))].sort();
  for (const id of ids) {
    await tx
      .update(rstTables)
      .set({ bookingVersion: sql`${rstTables.bookingVersion} + 1` })
      .where(eq(rstTables._id, id));
  }
}

/** 409 when another booking holds the table for part of [startsAt, startsAt + duration). */
async function refuseOverlap(tx: Tx, tableId: string, startsAt: Date, durationMinutes: number, exceptId: string | null): Promise<void> {
  const endsAt = new Date(startsAt.getTime() + durationMinutes * MINUTE);
  const [clash] = await tx
    .select({ id: rstBookings._id, name: rstBookings.name, startsAt: rstBookings.startsAt, durationMinutes: rstBookings.durationMinutes })
    .from(rstBookings)
    .where(
      and(
        eq(rstBookings.tableId, tableId),
        inArray(rstBookings.status, HOLDING),
        exceptId ? ne(rstBookings._id, exceptId) : undefined,
        lt(rstBookings.startsAt, endsAt),
        sql`${rstBookings.startsAt} + make_interval(mins => ${rstBookings.durationMinutes}) > ${startsAt.toISOString()}::timestamptz`,
      ),
    )
    .orderBy(asc(rstBookings.startsAt))
    .limit(1);
  if (!clash) return;
  throw new ConflictError(`The table is booked for ${clash.name} at that time`, {
    overlap: { bookingId: clash.id, name: clash.name, startsAt: clash.startsAt.toISOString(), durationMinutes: clash.durationMinutes },
  });
}

export async function emitBookingUpdated(tx: Tx, booking: { id: string; locationId: string; tableId: string | null; status: RstBookingStatus; startsAt: Date }, now: Date): Promise<void> {
  await bumpBranchChanges(tx, booking.locationId, now);
}

async function after(id: string): Promise<BookingView> {
  return (await readBooking(id))!;
}

/** The booking's facts the Activity log keeps: where, when, how long, how many (never the phone or the note). */
export function bookingFacts(row: Pick<BookingRow, "locationId" | "tableId" | "startsAt" | "durationMinutes" | "partySize">) {
  return {
    locationId: row.locationId,
    tableId: row.tableId ?? null,
    startsAt: row.startsAt.toISOString(),
    durationMinutes: row.durationMinutes,
    partySize: row.partySize,
  };
}

/** The fields a change moved: the booking's facts before and after, and the names of the others it touched. */
function bookingChanges(before: BookingRow, after: BookingRow) {
  const was = bookingFacts(before);
  const is = bookingFacts(after);
  const moved = (Object.keys(was) as Array<keyof typeof was>).filter((key) => was[key] !== is[key]);
  const touched = (["name", "phone", "customerId", "note"] as const).filter((key) => (before[key] ?? null) !== (after[key] ?? null));
  return {
    before: Object.fromEntries(moved.map((key) => [key, was[key]])),
    after: Object.fromEntries(moved.map((key) => [key, is[key]])),
    fields: [...moved, ...touched],
  };
}

// ---------------------------------------------------------------------------------------------
// Make and change

/** Makes a booking (`restaurant.tables`); a table booked then answers 409 unless `allowOverlap`. */
export async function createBooking(actor: TabActor, input: BookingInput, options: { now?: Date } = {}): Promise<BookingView> {
  assertMay(actor, BOOKINGS_RIGHT, NO_RIGHT);
  const now = options.now ?? new Date();
  const locationId = await branchOf(actor, input.locationId);
  const name = nameOf(input.name);
  const partySize = partySizeOf(input.partySize);
  const startsAt = startsAtOf(input.startsAt, now);
  const durationMinutes = durationOf(input.durationMinutes);
  const table = input.tableId ? await tableOfBranch(input.tableId, locationId) : null;
  const customerId = await customerOf(input.customerId);
  const id = newId();
  await withTransaction("restaurant.booking.create", async (tx) => {
    if (table) {
      await guardTables(tx, [table.id]);
      if (!input.allowOverlap) await refuseOverlap(tx, table.id, startsAt, durationMinutes, null);
    }
    await tx.insert(rstBookings).values({
      _id: id,
      locationId,
      tableId: table?.id ?? null,
      name,
      phone: textOrNull(input.phone, BOOKING_LIMITS.phone),
      customerId,
      partySize,
      startsAt,
      durationMinutes,
      status: "booked",
      note: textOrNull(input.note, BOOKING_LIMITS.note),
      createdBy: actor.actor.id,
      createdByKind: actor.actor.kind,
      createdAt: now,
      updatedAt: now,
    });
    await auditInTransaction(tx, actor.audit, {
        action: "CREATE",
        resource: "restaurantBooking",
        resourceId: id,
        resourceName: name,
        metadata: { ...bookingFacts({ locationId, tableId: table?.id ?? null, startsAt, durationMinutes, partySize }), ...(input.allowOverlap ? { allowOverlap: true } : {}) },
      });
    await emitBookingUpdated(tx, { id, locationId, tableId: table?.id ?? null, status: "booked", startsAt }, now);
  });
  return after(id);
}

/**
 * Changes a booking still expected: its table (or none), time, length, party, name, phone, customer or note. A move
 * in time or to another table is checked for overlap (unless `allowOverlap`); both tables are guarded, in id order.
 */
export async function updateBooking(actor: TabActor, bookingId: string, change: BookingChange, options: { now?: Date } = {}): Promise<BookingView> {
  const now = options.now ?? new Date();
  const current = await requireBooking(actor, bookingId);
  if (current.status !== "booked") throw notBooked(current.status);
  const table = change.tableId === undefined ? undefined : change.tableId ? await tableOfBranch(change.tableId, current.locationId) : null;
  const set: Partial<typeof rstBookings.$inferInsert> = {};
  if (change.name !== undefined) set.name = nameOf(change.name);
  if (change.phone !== undefined) set.phone = textOrNull(change.phone, BOOKING_LIMITS.phone);
  if (change.customerId !== undefined) set.customerId = await customerOf(change.customerId);
  // CG-18 (D-463): a deposit held is its customer's advance: the booking keeps that customer.
  if (set.customerId !== undefined && current.deposit?.status === "held" && set.customerId !== current.customerId) throw new ValidationError({ customerId: ["The deposit is this customer's: pay it back before naming another"] });
  if (change.partySize !== undefined) set.partySize = partySizeOf(change.partySize);
  if (change.startsAt !== undefined) set.startsAt = startsAtOf(change.startsAt, now);
  if (change.durationMinutes !== undefined) set.durationMinutes = durationOf(change.durationMinutes);
  if (change.note !== undefined) set.note = textOrNull(change.note, BOOKING_LIMITS.note);
  if (table !== undefined) set.tableId = table?.id ?? null;

  await withTransaction("restaurant.booking.update", async (tx) => {
    await guardTables(tx, [current.tableId, table === undefined ? current.tableId : (table?.id ?? null)]);
    const [row] = await tx.select().from(rstBookings).where(eq(rstBookings._id, current.id)).limit(1);
    if (!row) throw new NotFoundError("Booking");
    if (row.status !== "booked") throw notBooked(row.status);
    // Another change moved it to a table this one did not guard: read it again.
    if ((row.tableId ?? null) !== current.tableId) throw new ConflictError("This booking changed meanwhile: load it again");
    const tableId = set.tableId === undefined ? (row.tableId ?? null) : set.tableId;
    const startsAt = set.startsAt ?? row.startsAt;
    const durationMinutes = set.durationMinutes ?? row.durationMinutes;
    const moved = tableId !== (row.tableId ?? null) || startsAt.getTime() !== row.startsAt.getTime() || durationMinutes !== row.durationMinutes;
    if (tableId && moved && !change.allowOverlap) await refuseOverlap(tx, tableId, startsAt, durationMinutes, row._id);
    const [changed] = await tx
      .update(rstBookings)
      .set({ ...set, updatedAt: now })
      .where(and(eq(rstBookings._id, row._id), eq(rstBookings.status, "booked")))
      .returning();
    if (!changed) throw new ConflictError("This booking changed meanwhile: load it again");
    const changes = bookingChanges(row, changed);
    if (changes.fields.length > 0) {
      await auditInTransaction(tx, actor.audit, {
          action: "UPDATE",
          resource: "restaurantBooking",
          resourceId: changed._id,
          resourceName: changed.name,
          changes: { before: changes.before, after: changes.after, fields: changes.fields },
          ...(change.allowOverlap && moved ? { metadata: { allowOverlap: true } } : {}),
        });
    }
    await emitBookingUpdated(tx, { id: changed._id, locationId: changed.locationId, tableId: changed.tableId ?? null, status: changed.status, startsAt: changed.startsAt }, now);
  });
  return after(current.id);
}

/** Closes a booking still expected: cancelled, or (15 minutes after its time at the earliest) a no-show. */
async function closeBooking(actor: TabActor, bookingId: string, status: "cancelled" | "no_show", input: { reason?: string | null }, now: Date): Promise<BookingView> {
  const current = await requireBooking(actor, bookingId);
  if (current.status !== "booked") throw notBooked(current.status);
  if (status === "no_show" && now.getTime() < current.startsAt.getTime() + BOOKING_LIMITS.noShowAfterMinutes * MINUTE) {
    throw new ValidationError(`A no-show is marked ${BOOKING_LIMITS.noShowAfterMinutes} minutes after the booked time`);
  }
  const reason = textOrNull(input.reason, 500);
  // CG-18 (D-463): a deposit held is kept or owed back, as Settings → Restaurant says (`depositOnClose`).
  const rule = current.deposit?.status === "held" ? await restaurantSettings() : null;
  let kept = false;
  await withTransaction(`restaurant.booking.${status}`, async (tx) => {
    kept = false;
    const [closed] = await tx
      .update(rstBookings)
      .set({
        status,
        ...(status === "cancelled" ? { cancelledAt: now } : { noShowAt: now }),
        ...(reason ? { note: [current.note, `Cancelled: ${reason}`].filter(Boolean).join("\n").slice(0, BOOKING_LIMITS.note) } : {}),
        updatedAt: now,
      })
      .where(and(eq(rstBookings._id, current.id), eq(rstBookings.status, "booked")))
      .returning();
    if (!closed) {
      const [row] = await tx.select({ status: rstBookings.status }).from(rstBookings).where(eq(rstBookings._id, current.id)).limit(1);
      throw notBooked(row?.status ?? current.status);
    }
    const deposit = rule && closed.depositStatus === "held" && closed.depositReceiptId && closed.depositAmount ? depositOnClose(closed, status, rule, now) : null;
    if (deposit === "kept") {
      await keepCustomerAdvanceInTx(tx, {
        receiptId: closed.depositReceiptId!,
        amount: closed.depositAmount!,
        reason: status === "no_show" ? `Booking deposit kept: no-show (${closed.name})` : `Booking deposit kept: cancelled late (${closed.name})`,
        by: { userId: actor.operator.id, name: actor.operator.name },
        key: `booking-deposit-kept:${closed._id}`,
        now,
      });
      kept = true;
    }
    if (deposit) {
      await tx
        .update(rstBookings)
        .set({ depositStatus: deposit, depositSettledAt: now, updatedAt: now })
        .where(and(eq(rstBookings._id, closed._id), eq(rstBookings.depositStatus, "held")));
    }
    await auditInTransaction(tx, actor.audit, {
        action: "STATUS_CHANGE",
        resource: "restaurantBooking",
        resourceId: closed._id,
        resourceName: closed.name,
        changes: { before: { status: "booked" }, after: { status } },
        metadata: { ...bookingFacts(closed), ...(reason ? { reason } : {}), ...(deposit ? { deposit: { amount: closed.depositAmount, receiptId: closed.depositReceiptId, status: deposit } } : {}) },
      });
    await emitBookingUpdated(tx, { id: closed._id, locationId: closed.locationId, tableId: closed.tableId ?? null, status: closed.status, startsAt: closed.startsAt }, now);
  });
  // CG-18 (D-463): the kept deposit's journal (Dr customer_advances / Cr Booking deposits kept), queued in a request.
  if (kept && current.deposit && !postingsQueued()) await postCustomerReceiptSafely(current.deposit.receiptId);
  return after(current.id);
}

/**
 * CG-18 (D-463): what becomes of a deposit held when its booking closes. A cancellation at least `depositNoticeHours`
 * before the booked time: owed back. A later cancellation or a no-show: kept as income (`noShowDeposit: keep`, the
 * default) or owed back (`refund`).
 */
export function depositOnClose(
  booking: Pick<typeof rstBookings.$inferSelect, "startsAt">,
  status: "cancelled" | "no_show",
  rule: { noShowDeposit: "keep" | "refund"; depositNoticeHours: number },
  now: Date,
): "kept" | "owed" {
  const inTime = status === "cancelled" && booking.startsAt.getTime() - now.getTime() >= rule.depositNoticeHours * 60 * MINUTE;
  if (inTime) return "owed";
  return rule.noShowDeposit === "keep" ? "kept" : "owed";
}

export async function cancelBooking(actor: TabActor, bookingId: string, input: { reason?: string | null } = {}, options: { now?: Date } = {}): Promise<BookingView> {
  return closeBooking(actor, bookingId, "cancelled", input, options.now ?? new Date());
}

export async function markBookingNoShow(actor: TabActor, bookingId: string, options: { now?: Date } = {}): Promise<BookingView> {
  return closeBooking(actor, bookingId, "no_show", {}, options.now ?? new Date());
}

// ---------------------------------------------------------------------------------------------
// Seat

export interface SeatBookingInput {
  /** The register the tab is opened at, if any (a waiter's device stands at none). */
  registerId?: string | null;
  /** Another table than the booked one (or a table for a booking without one). */
  tableId?: string | null;
  /** Guests at the table; the booking's party by default. */
  guests?: number | null;
}

/** The request key a booking's tab is opened with (`^[A-Za-z0-9_-]{8,64}$`: no colon, §0.4 (3)). */
export function bookingTabKey(bookingId: string): string {
  return `booking_${bookingId}`;
}

/**
 * Seats a booking: its tab opens at the table (or, without one, as eating in under the booking's name) with its party,
 * customer and note, and the booking is marked seated with its tab, in one transaction. The same seat sent again
 * answers the tab it opened (`replayed`); a booking no longer expected answers 409 with its status.
 */
export async function seatBooking(actor: TabActor, bookingId: string, input: SeatBookingInput = {}, options: { now?: Date } = {}): Promise<{ booking: BookingView; tab: TabView; replayed: boolean }> {
  const now = options.now ?? new Date();
  const booking = await requireBooking(actor, bookingId);
  const key = bookingTabKey(booking.id);
  const opened = await tabOpenedBy(key);
  if (opened) return { booking: await after(booking.id), tab: opened, replayed: true };
  if (booking.status !== "booked") throw notBooked(booking.status);
  const tableId = input.tableId === undefined || input.tableId === null ? booking.tableId : String(input.tableId).trim().toLowerCase();
  const prepared = await prepareTabOpen(actor, {
    locationId: booking.locationId,
    registerId: input.registerId ?? null,
    kind: tableId ? "table" : "dine_in",
    tableId,
    label: tableId ? null : booking.name,
    guests: input.guests ?? booking.partySize,
    customerId: booking.customerId,
    notes: [`Booking: ${booking.name}${booking.phone ? ` (${booking.phone})` : ""}`, booking.note].filter(Boolean).join("\n"),
    clientRequestId: key,
  });
  try {
    await withTransaction("restaurant.booking.seat", async (tx) => {
      // The claim: the first statement, so a second seat waits here and runs again once this one commits.
      const [claimed] = await tx
        .update(rstBookings)
        .set({ updatedAt: now })
        .where(and(eq(rstBookings._id, booking.id), eq(rstBookings.status, "booked")))
        .returning({ id: rstBookings._id });
      if (!claimed) {
        const [row] = await tx.select({ status: rstBookings.status }).from(rstBookings).where(eq(rstBookings._id, booking.id)).limit(1);
        throw notBooked(row?.status ?? booking.status);
      }
      await writeTabOpen(tx, prepared, actor, now);
      const [seated] = await tx
        .update(rstBookings)
        .set({ status: "seated", seatedAt: now, tabId: prepared.tabId, tableId: prepared.tableId, updatedAt: now })
        .where(eq(rstBookings._id, booking.id))
        .returning();
      await auditInTransaction(tx, actor.audit, {
          action: "STATUS_CHANGE",
          resource: "restaurantBooking",
          resourceId: seated!._id,
          resourceName: seated!.name,
          changes: { before: { status: "booked" }, after: { status: "seated" } },
          metadata: { ...bookingFacts(seated!), tabId: prepared.tabId, guests: prepared.guests ?? null },
        });
      await emitBookingUpdated(tx, { id: seated!._id, locationId: seated!.locationId, tableId: seated!.tableId ?? null, status: "seated", startsAt: seated!.startsAt }, now);
    });
  } catch (error) {
    // The same seat's tab written by another request first: that tab stands.
    if (sqlState(error) === "23505") {
      const existing = await tabOpenedBy(key);
      if (existing) return { booking: await after(booking.id), tab: existing, replayed: true };
    }
    if (sqlState(error) === "23503") throw new ValidationError({ serverId: ["Choose a member of staff"] });
    throw error;
  }
  return { booking: await after(booking.id), tab: (await readTab(prepared.tabId))!, replayed: false };
}

// ---------------------------------------------------------------------------------------------
// Read

/** Where a page of bookings ends: the last booking's time (PostgreSQL's text) and id. */
export interface BookingKey {
  t: string;
  id: string;
}

/**
 * A branch's bookings that start in [from, to) (at most 31 days), by time, one keyset page at a time; `statuses` keeps
 * those (all by default). The day list of the back office and the till's "today's bookings".
 */
export async function listBookingsPage(
  actor: Pick<TabActor, "operator">,
  query: { locationId: string; from: Date | string; to: Date | string; statuses?: readonly RstBookingStatus[] | null; tableId?: string | null; limit?: number; after?: BookingKey | null },
): Promise<{ bookings: BookingView[]; next: BookingKey | null }> {
  assertMay(actor, BOOKINGS_RIGHT, NO_RIGHT);
  if (!canAccessLocation(scopeOfActor(actor), query.locationId)) throw new AuthorizationError("You do not work at this branch");
  const from = new Date(query.from);
  const to = new Date(query.to);
  if (Number.isNaN(from.getTime()) || Number.isNaN(to.getTime()) || to.getTime() <= from.getTime()) throw new ValidationError({ to: ["Choose a time after the start"] });
  if (to.getTime() - from.getTime() > BOOKING_LIMITS.listDays * 24 * 60 * MINUTE) throw new ValidationError({ to: [`List at most ${BOOKING_LIMITS.listDays} days at once`] });
  const limit = Math.min(Math.max(1, query.limit ?? 100), 200);
  const after = query.after ? sql`${query.after.t}::timestamptz` : null;
  const rows = await db
    .select({ booking: rstBookings, tableName: rstTables.name, cursorT: sql<string>`${rstBookings.startsAt}::text` })
    .from(rstBookings)
    .leftJoin(rstTables, eq(rstTables._id, rstBookings.tableId))
    .where(
      and(
        eq(rstBookings.locationId, query.locationId),
        gte(rstBookings.startsAt, from),
        lt(rstBookings.startsAt, to),
        query.statuses && query.statuses.length > 0 ? inArray(rstBookings.status, [...query.statuses]) : undefined,
        query.tableId ? eq(rstBookings.tableId, query.tableId) : undefined,
        after && query.after ? or(gt(rstBookings.startsAt, after), and(eq(rstBookings.startsAt, after), gt(rstBookings._id, query.after.id))) : undefined,
      ),
    )
    .orderBy(asc(rstBookings.startsAt), asc(rstBookings._id))
    .limit(limit + 1);
  const page = rows.slice(0, limit);
  const last = page[page.length - 1];
  return {
    bookings: page.map((row) => viewOf(row.booking, row.tableName ?? null)),
    next: rows.length > limit && last ? { t: last.cursorT, id: last.booking._id } : null,
  };
}
