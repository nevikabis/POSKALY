import { and, asc, eq, gt, inArray, lt, or, type SQL } from "drizzle-orm";
import { getDb } from "@/lib/pg/client";
import { appointmentWaitlist, customers, products, type AppointmentWaitlistRow, type WaitlistStatus, type WaitlistTimeOfDay } from "@/lib/pg/schema";
import { withTransaction } from "@/lib/pg/transaction";
import { ConflictError, NotFoundError, ValidationError } from "@/lib/api/errors";
import { businessDay, businessMinuteOfDay } from "@/lib/dates/business-time";
import { findCustomerForSale, upsertCustomer } from "@/lib/customers/customers";
import { newId } from "@/lib/ids";
import { APPOINTMENT_KEYS, assertAppointmentBranch, assertAppointmentsOnPlan, assertId, employeeNames, requireAppointmentKey, staffIdOrNull, type AppointmentActor } from "./appointment-actor";
import { auditAppointment } from "./appointment-audit";
import { appointmentZone, readAppointmentSettings } from "./appointment-config";
import { queueWaitlistOffer } from "./appointment-queue";
import { MINUTE_MS, waitlistMatches, type Interval } from "./appointment-rules";
import { newManageToken } from "./appointment-store";
import { setFreedTimeHandler, type FreedTime } from "./freed-hook";
import { findSlots, type Slot } from "./slots";

/**
 * CG3 W3-T3 (G8.3; flow F5): the waiting list. A customer who found no free time says what they want (a service, days, a
 * time of day, a person or anyone); when a time frees (a cancellation or a move: ./freed-hook.ts) the first waiting entry
 * that matches is offered it: the entry becomes `offered`, the time is held for that customer for the settings' minutes
 * (`appointments.waitlist_hold_minutes`: other bookers on the public page are refused that time, `assertNotHeld`), and
 * they get a message with a link carrying the offer's token. Booking with the token books the held time (the public flow's
 * step 2 on: F2) and marks the entry `booked`; an offer not taken in time expires and the next match is offered. Staff can
 * offer a time by hand (SV9 "Offer a time").
 */

const NOTE_MAX = 500;
const MAX_WEEKDAYS = 7;

export interface WaitlistView {
  id: string;
  locationId: string;
  customerId: string;
  customerName: string;
  productId: string;
  productName: string;
  employeeId: string | null;
  employeeName: string | null;
  weekdays: number[];
  fromDay: string | null;
  toDay: string | null;
  timeOfDay: WaitlistTimeOfDay;
  note: string | null;
  status: WaitlistStatus;
  offeredStartsAt: Date | null;
  offeredEmployeeId: string | null;
  offeredUntil: Date | null;
  appointmentId: string | null;
  createdAt: Date;
}

async function viewsOf(rows: readonly AppointmentWaitlistRow[]): Promise<WaitlistView[]> {
  if (rows.length === 0) return [];
  const people = await getDb().select({ id: customers._id, name: customers.name }).from(customers).where(inArray(customers._id, [...new Set(rows.map((r) => r.customerId))]));
  const services = await getDb().select({ id: products._id, name: products.name }).from(products).where(inArray(products._id, [...new Set(rows.map((r) => r.productId))]));
  const staff = await employeeNames(rows.flatMap((r) => (r.employeeId ? [r.employeeId] : [])));
  return rows.map((row) => ({
    id: row._id,
    locationId: row.locationId,
    customerId: row.customerId,
    customerName: people.find((p) => p.id === row.customerId)?.name ?? "",
    productId: row.productId,
    productName: services.find((s) => s.id === row.productId)?.name ?? "",
    employeeId: row.employeeId ?? null,
    employeeName: row.employeeId ? (staff.get(row.employeeId) ?? null) : null,
    weekdays: row.weekdays ?? [],
    fromDay: row.fromDay ?? null,
    toDay: row.toDay ?? null,
    timeOfDay: row.timeOfDay,
    note: row.note ?? null,
    status: row.status,
    offeredStartsAt: row.offeredStartsAt ?? null,
    offeredEmployeeId: row.offeredEmployeeId ?? null,
    offeredUntil: row.offeredUntil ?? null,
    appointmentId: row.appointmentId ?? null,
    createdAt: row.createdAt,
  }));
}

export async function listWaitlist(actor: AppointmentActor, query: { locationId?: string | null; status?: WaitlistStatus | "open" | null } = {}): Promise<WaitlistView[]> {
  await assertAppointmentsOnPlan();
  requireAppointmentKey(actor, APPOINTMENT_KEYS.manage, "You cannot see the waiting list");
  const where: SQL[] = [];
  if (query.locationId) where.push(eq(appointmentWaitlist.locationId, assertId(query.locationId, "locationId")));
  if (actor.scope.locationIds !== null) where.push(inArray(appointmentWaitlist.locationId, [...actor.scope.locationIds]));
  if (query.status === "open") where.push(inArray(appointmentWaitlist.status, ["waiting", "offered"]));
  else if (query.status) where.push(eq(appointmentWaitlist.status, query.status));
  const rows = await getDb().select().from(appointmentWaitlist).where(and(...where)).orderBy(asc(appointmentWaitlist.createdAt)).limit(500);
  return viewsOf(rows);
}

export interface JoinWaitlistInput {
  locationId: string;
  customerId?: string | null;
  newCustomer?: { name: string; phone?: string | null; email?: string | null } | null;
  productId: string;
  employeeId?: string | null;
  weekdays?: number[];
  fromDay?: string | null;
  toDay?: string | null;
  timeOfDay?: WaitlistTimeOfDay;
  note?: string | null;
}

/** Adds a customer to the waiting list (a customer on the booking page, or staff for them). */
export async function joinWaitlist(actor: AppointmentActor, input: JoinWaitlistInput): Promise<WaitlistView> {
  await assertAppointmentsOnPlan();
  requireAppointmentKey(actor, APPOINTMENT_KEYS.book, "You cannot add to the waiting list");
  const settings = await readAppointmentSettings();
  if (!settings.waitlistEnabled) throw new ConflictError("The waiting list is off");
  const locationId = assertId(input.locationId, "locationId");
  assertAppointmentBranch(actor, locationId);
  const productId = assertId(input.productId, "productId");
  const weekdays = [...new Set(input.weekdays ?? [])].filter((d) => Number.isInteger(d) && d >= 0 && d <= 6).slice(0, MAX_WEEKDAYS);
  if (input.note && input.note.length > NOTE_MAX) throw new ValidationError({ note: [`At most ${NOTE_MAX} characters`] });
  let customerId: string;
  if (input.customerId) {
    customerId = assertId(input.customerId, "customerId");
    if (!(await findCustomerForSale(customerId))) throw new ValidationError({ customerId: ["Customer not found"] });
  } else if (input.newCustomer?.name?.trim()) {
    const made = await upsertCustomer(
      { name: input.newCustomer.name, ...(input.newCustomer.phone ? { phone: input.newCustomer.phone } : {}), ...(input.newCustomer.email ? { email: input.newCustomer.email } : {}), locationId },
      { id: actor.userId ?? "system", name: actor.name, scope: actor.scope },
      { source: "backoffice" },
    );
    customerId = made.customer.id;
  } else throw new ValidationError({ customerId: ["Choose the customer, or give a name and a phone"] });
  const id = newId();
  await withTransaction("appointments.waitlist.join", async (tx) => {
    await tx.insert(appointmentWaitlist).values({
      _id: id,
      locationId,
      customerId,
      productId,
      employeeId: input.employeeId ? assertId(input.employeeId, "employeeId") : null,
      weekdays,
      fromDay: input.fromDay ?? null,
      toDay: input.toDay ?? null,
      timeOfDay: input.timeOfDay ?? "any",
      note: input.note?.trim() || null,
      createdBy: await staffIdOrNull(actor.userId),
    });
    await auditAppointment(actor, "CREATE", { area: "waitlist", id, metadata: { locationId, productId } }, tx);
  });
  const [row] = await getDb().select().from(appointmentWaitlist).where(eq(appointmentWaitlist._id, id)).limit(1);
  return (await viewsOf([row!]))[0]!;
}

export async function removeFromWaitlist(actor: AppointmentActor, id: string): Promise<void> {
  await assertAppointmentsOnPlan();
  requireAppointmentKey(actor, APPOINTMENT_KEYS.manage, "You cannot change the waiting list");
  const [row] = await getDb().select().from(appointmentWaitlist).where(eq(appointmentWaitlist._id, assertId(id, "id"))).limit(1);
  if (!row) throw new NotFoundError("Waiting-list entry");
  assertAppointmentBranch(actor, row.locationId);
  await withTransaction("appointments.waitlist.remove", async (tx) => {
    await tx.update(appointmentWaitlist).set({ status: "expired", offerToken: null }).where(and(eq(appointmentWaitlist._id, row._id), inArray(appointmentWaitlist.status, ["waiting", "offered"])));
    await auditAppointment(actor, "UPDATE", { area: "waitlist", id: row._id, metadata: { event: "removed" } }, tx);
  });
}

// ── Offers ────────────────────────────────────────────────────────────────────────────────────

async function offerTo(entry: AppointmentWaitlistRow, slot: { startsAt: Date; employeeId: string }, now: Date, holdMinutes: number, by: AppointmentActor | null): Promise<boolean> {
  const token = newManageToken();
  const until = new Date(now.getTime() + holdMinutes * MINUTE_MS);
  return withTransaction("appointments.waitlist.offer", async (tx) => {
    const [changed] = await tx
      .update(appointmentWaitlist)
      .set({ status: "offered", offeredStartsAt: slot.startsAt, offeredEmployeeId: slot.employeeId, offeredUntil: until, offerToken: token, updatedAt: now })
      .where(and(eq(appointmentWaitlist._id, entry._id), eq(appointmentWaitlist.status, "waiting")))
      .returning();
    if (!changed) return false;
    await queueWaitlistOffer(tx, entry._id, { startsAt: slot.startsAt.toISOString(), until: until.toISOString() });
    await auditAppointment(by ?? { audit: { userId: "system", userRole: "system" } }, "UPDATE", { area: "waitlist", id: entry._id, metadata: { event: "offered", startsAt: slot.startsAt.toISOString(), employeeId: slot.employeeId, until: until.toISOString() } }, tx);
    return true;
  });
}

/** Whether the time is still free for this entry's service (the engine's own answer, so shifts, buffers and resources count). */
async function slotFor(entry: AppointmentWaitlistRow, startsAt: Date, employeeId: string | null, now: Date): Promise<Slot | null> {
  const zone = await appointmentZone(entry.locationId);
  const day = businessDay(startsAt, zone);
  const found = await findSlots({ locationId: entry.locationId, productId: entry.productId, fromDay: day, toDay: day, employeeId, now, ignoreNotice: true });
  return found.days[0]?.slots.find((slot) => slot.startsAt.getTime() === startsAt.getTime()) ?? null;
}

/** Staff offer a time by hand (SV9). The time must be free now. */
export async function offerTime(actor: AppointmentActor, id: string, input: { startsAt: Date | string; employeeId?: string | null }, options: { now?: Date } = {}): Promise<WaitlistView> {
  await assertAppointmentsOnPlan();
  requireAppointmentKey(actor, APPOINTMENT_KEYS.manage, "You cannot offer times");
  const now = options.now ?? new Date();
  const [entry] = await getDb().select().from(appointmentWaitlist).where(eq(appointmentWaitlist._id, assertId(id, "id"))).limit(1);
  if (!entry) throw new NotFoundError("Waiting-list entry");
  assertAppointmentBranch(actor, entry.locationId);
  if (entry.status !== "waiting") throw new ConflictError(`This entry is ${entry.status}`);
  const startsAt = new Date(input.startsAt);
  const slot = await slotFor(entry, startsAt, input.employeeId ? assertId(input.employeeId, "employeeId") : entry.employeeId ?? null, now);
  if (!slot) throw new ConflictError("That time is not free any more");
  const settings = await readAppointmentSettings();
  await offerTo(entry, { startsAt: slot.startsAt, employeeId: slot.employeeId }, now, settings.waitlistHoldMinutes, actor);
  const [after] = await getDb().select().from(appointmentWaitlist).where(eq(appointmentWaitlist._id, entry._id)).limit(1);
  return (await viewsOf([after!]))[0]!;
}

/** The first waiting entry that wants a freed time, and the engine's slot for it. */
async function offerFreed(time: { locationId: string; productId: string; employeeId: string | null; startsAt: Date }, now: Date, exceptEntryId: string | null): Promise<boolean> {
  const settings = await readAppointmentSettings();
  if (!settings.waitlistEnabled) return false;
  const zone = await appointmentZone(time.locationId);
  const day = businessDay(time.startsAt, zone);
  const minuteOfDay = businessMinuteOfDay(time.startsAt, zone);
  const entries = await getDb()
    .select()
    .from(appointmentWaitlist)
    .where(and(eq(appointmentWaitlist.locationId, time.locationId), eq(appointmentWaitlist.productId, time.productId), eq(appointmentWaitlist.status, "waiting")))
    .orderBy(asc(appointmentWaitlist.createdAt))
    .limit(200);
  for (const entry of entries) {
    if (entry._id === exceptEntryId) continue;
    if (!waitlistMatches({ weekdays: entry.weekdays ?? [], fromDay: entry.fromDay ?? null, toDay: entry.toDay ?? null, timeOfDay: entry.timeOfDay, employeeId: entry.employeeId ?? null }, { day, minuteOfDay, employeeId: time.employeeId })) continue;
    const slot = await slotFor(entry, time.startsAt, entry.employeeId ?? time.employeeId, now);
    if (!slot) continue;
    if (await offerTo(entry, { startsAt: slot.startsAt, employeeId: slot.employeeId }, now, settings.waitlistHoldMinutes, null)) return true;
  }
  return false;
}

/** The freed-time handler: offers each freed item's time to the waiting list (the first match takes it). */
export async function offerFreedTime(freed: FreedTime, now: Date): Promise<void> {
  for (const item of freed.items) {
    if (item.startsAt.getTime() <= now.getTime()) continue;
    await offerFreed({ locationId: freed.locationId, productId: item.productId, employeeId: item.employeeId, startsAt: item.startsAt }, now, null);
  }
}

setFreedTimeHandler(offerFreedTime);

// ── Holds and bookings ──────────────────────────────────────────────────────────────────────────

/** The live offer behind a token, or null. */
export async function offerByToken(token: string, now: Date = new Date()): Promise<WaitlistView | null> {
  const [row] = await getDb().select().from(appointmentWaitlist).where(and(eq(appointmentWaitlist.offerToken, token), eq(appointmentWaitlist.status, "offered"), gt(appointmentWaitlist.offeredUntil, now))).limit(1);
  return row ? (await viewsOf([row]))[0]! : null;
}

/**
 * Refuses a booking that overlaps a time held for someone else's offer (the holder's own token excepted). Called by the
 * create path for a customer; staff may book over a hold (they know).
 */
export async function assertNotHeld(windows: readonly Interval[], offerToken: string | null, locationId: string, now: Date): Promise<void> {
  if (windows.length === 0) return;
  const held = await getDb()
    .select({ startsAt: appointmentWaitlist.offeredStartsAt, token: appointmentWaitlist.offerToken, productId: appointmentWaitlist.productId, employeeId: appointmentWaitlist.offeredEmployeeId })
    .from(appointmentWaitlist)
    .where(and(eq(appointmentWaitlist.locationId, locationId), eq(appointmentWaitlist.status, "offered"), gt(appointmentWaitlist.offeredUntil, now)));
  for (const offer of held) {
    if (!offer.startsAt || (offerToken && offer.token === offerToken)) continue;
    const start = offer.startsAt.getTime();
    // A held time blocks bookings that start at it (the person's slot), not the whole day.
    if (windows.some((w) => w.start <= start && start < w.end)) throw new ConflictError("That time is being held for someone on the waiting list. Choose another time.", { held: true });
  }
}

/** After a booking made with an offer token: the entry is booked. */
export async function markOfferBooked(token: string, appointmentId: string, now: Date): Promise<void> {
  await withTransaction("appointments.waitlist.booked", async (tx) => {
    await tx.update(appointmentWaitlist).set({ status: "booked", appointmentId, offerToken: null, updatedAt: now }).where(and(eq(appointmentWaitlist.offerToken, token), eq(appointmentWaitlist.status, "offered")));
  });
}

/** The sweep's part: offers not taken in time expire and the next match is offered. Returns how many expired. */
export async function expireOffers(now: Date): Promise<number> {
  const stale = await getDb()
    .select()
    .from(appointmentWaitlist)
    .where(and(eq(appointmentWaitlist.status, "offered"), lt(appointmentWaitlist.offeredUntil, now)))
    .limit(200);
  for (const entry of stale) {
    const expired = await withTransaction("appointments.waitlist.expire", async (tx) => {
      const rows = await tx.update(appointmentWaitlist).set({ status: "expired", offerToken: null, updatedAt: now }).where(and(eq(appointmentWaitlist._id, entry._id), eq(appointmentWaitlist.status, "offered"))).returning({ id: appointmentWaitlist._id });
      return rows.length === 1;
    });
    if (expired && entry.offeredStartsAt && entry.offeredStartsAt.getTime() > now.getTime()) {
      await offerFreed({ locationId: entry.locationId, productId: entry.productId, employeeId: entry.offeredEmployeeId ?? null, startsAt: entry.offeredStartsAt }, now, entry._id);
    }
  }
  return stale.length;
}

/** How many open entries wait, and how many could be offered a free time today (SV6 "Waiting list matches"). */
export async function waitlistCounts(locationId: string): Promise<{ waiting: number; offered: number }> {
  const rows = await getDb().select({ status: appointmentWaitlist.status }).from(appointmentWaitlist).where(and(eq(appointmentWaitlist.locationId, locationId), or(eq(appointmentWaitlist.status, "waiting"), eq(appointmentWaitlist.status, "offered"))));
  return { waiting: rows.filter((r) => r.status === "waiting").length, offered: rows.filter((r) => r.status === "offered").length };
}

