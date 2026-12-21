import { and, asc, desc, eq, gte, inArray, sql, type SQL } from "drizzle-orm";
import { db } from "@/lib/pg/client";
import { customers, GYM_EVENT_KINDS, GYM_EVENT_STATUSES, gymEventRegistrations, gymEvents, gymMembers, products, saleLines, sales, type GymEventKind, type GymEventStatus, type GymRegistrationStatus } from "@/lib/pg/schema";
import { withTransaction, type Tx } from "@/lib/pg/transaction";
import { canAccessLocation } from "../../access/scope";
import { ConflictError, isUniqueViolation, NotFoundError } from "../../api/errors";
import { actorId, clean, failIf, idOrNotFound, numberIn, optionalId, problemsBag, READ_GYM, requireAny, requireBranch, round4, textOrNull, WRITE_CLUB, type GymViewer } from "../gym-access";

/**
 * BT G Gym & Club (D-779, 09 row 5): events (a tournament, a seminar, a trip, a social night) with a capacity, a code, a fee for
 * members and one for guests (null: members only), and the service product a ticket is sold as. Registering takes a place
 * under the event's row lock (never past capacity) and a ticket no. (`<code>-0001`, counted over every registration so a
 * cancelled one's number is never given again). A fee is paid at the till (the ticket product) and the sale named on the
 * registration. Attendance is marked at the door (attended or no-show). Cancelling frees the place.
 */

export interface EventView {
  id: string;
  name: string;
  kind: GymEventKind;
  code: string;
  startsAt: string;
  endsAt: string | null;
  locationId: string;
  venue: string | null;
  capacity: number;
  registeredCount: number;
  placesLeft: number;
  memberFee: number;
  guestFee: number | null;
  ticketProductId: string | null;
  description: string | null;
  status: GymEventStatus;
}

export interface RegistrationView {
  id: string;
  eventId: string;
  customer: { id: string; name: string } | null;
  guestName: string | null;
  guestPhone: string | null;
  ticketNo: string;
  fee: number;
  saleId: string | null;
  paid: boolean;
  status: GymRegistrationStatus;
  attendedAt: string | null;
}

function eventView(row: typeof gymEvents.$inferSelect): EventView {
  return {
    id: row._id,
    name: row.name,
    kind: row.kind,
    code: row.code,
    startsAt: row.startsAt.toISOString(),
    endsAt: row.endsAt?.toISOString() ?? null,
    locationId: row.locationId,
    venue: row.venue ?? null,
    capacity: row.capacity,
    registeredCount: row.registeredCount,
    placesLeft: Math.max(0, row.capacity - row.registeredCount),
    memberFee: Number(row.memberFee),
    guestFee: row.guestFee === null ? null : Number(row.guestFee),
    ticketProductId: row.ticketProductId ?? null,
    description: row.description ?? null,
    status: row.status,
  };
}

export async function findEvents(query: { status?: GymEventStatus | "all"; upcoming?: boolean }, viewer: GymViewer): Promise<EventView[]> {
  requireAny(viewer, READ_GYM);
  const where: SQL[] = [];
  if (query.status && query.status !== "all") where.push(eq(gymEvents.status, query.status));
  if (query.upcoming) where.push(gte(gymEvents.startsAt, new Date(Date.now() - 86_400_000)));
  if (viewer.scope.locationIds !== null) where.push(viewer.scope.locationIds.length ? inArray(gymEvents.locationId, [...viewer.scope.locationIds]) : sql`false`);
  const rows = await db.select().from(gymEvents).where(where.length ? and(...where) : undefined).orderBy(query.upcoming ? asc(gymEvents.startsAt) : desc(gymEvents.startsAt)).limit(300);
  return rows.map(eventView);
}

async function eventRow(id: string, viewer: GymViewer) {
  const [row] = await db.select().from(gymEvents).where(eq(gymEvents._id, idOrNotFound(id, "Event"))).limit(1);
  if (!row || !canAccessLocation(viewer.scope, row.locationId)) throw new NotFoundError("Event");
  return row;
}

export async function readEvent(id: string, viewer: GymViewer): Promise<EventView & { registrations: RegistrationView[] }> {
  requireAny(viewer, READ_GYM);
  const row = await eventRow(id, viewer);
  const rows = await db.select().from(gymEventRegistrations).where(eq(gymEventRegistrations.eventId, row._id)).orderBy(asc(gymEventRegistrations.ticketNo));
  const ids = [...new Set(rows.map((entry) => entry.customerId).filter((value): value is string => Boolean(value)))];
  const names = new Map((ids.length ? await db.select({ id: customers._id, name: customers.name }).from(customers).where(inArray(customers._id, ids)) : []).map((entry) => [entry.id, entry.name]));
  return {
    ...eventView(row),
    registrations: rows.map((entry) => ({
      id: entry._id,
      eventId: entry.eventId,
      customer: entry.customerId ? { id: entry.customerId, name: names.get(entry.customerId) ?? "Customer" } : null,
      guestName: entry.guestName ?? null,
      guestPhone: entry.guestPhone ?? null,
      ticketNo: entry.ticketNo,
      fee: Number(entry.fee),
      saleId: entry.saleId ?? null,
      paid: Number(entry.fee) === 0 || entry.saleId !== null,
      status: entry.status,
      attendedAt: entry.attendedAt?.toISOString() ?? null,
    })),
  };
}

export interface EventInput {
  name: string;
  kind?: GymEventKind;
  code: string;
  startsAt: string;
  endsAt?: string | null;
  locationId: string;
  venue?: string | null;
  capacity: number;
  memberFee?: number | string | null;
  guestFee?: number | string | null;
  ticketProductId?: string | null;
  description?: string | null;
}

export async function saveEvent(id: string | null, input: EventInput, viewer: GymViewer): Promise<EventView> {
  requireAny(viewer, WRITE_CLUB);
  const { problems, add } = problemsBag();
  const name = clean(input.name).slice(0, 200);
  if (!name) add("name", "A name");
  const kind = input.kind ?? "other";
  if (!(GYM_EVENT_KINDS as readonly string[]).includes(kind)) add("kind", "Choose a kind");
  const code = clean(input.code).toUpperCase().replace(/[^A-Z0-9]/g, "").slice(0, 20);
  if (!code) add("code", "A short code for its tickets (letters and digits)");
  const startsAt = new Date(input.startsAt);
  if (Number.isNaN(startsAt.getTime())) add("startsAt", "When it starts");
  const endsAt = input.endsAt ? new Date(input.endsAt) : null;
  if (endsAt && (Number.isNaN(endsAt.getTime()) || endsAt < startsAt)) add("endsAt", "After it starts");
  const locationId = optionalId(input.locationId, "locationId", add);
  if (!locationId) add("locationId", "The branch");
  const capacity = numberIn(input.capacity, "capacity", { min: 1, max: 100_000 }, add);
  if (capacity === null) add("capacity", "How many places");
  const memberFee = numberIn(input.memberFee, "memberFee", { min: 0, max: 1e12 }, add) ?? 0;
  const guestFee = numberIn(input.guestFee, "guestFee", { min: 0, max: 1e12 }, add);
  const pickedProductId = optionalId(input.ticketProductId, "ticketProductId", add);
  failIf(problems);
  requireBranch(viewer, locationId!);
  if (pickedProductId) {
    const [product] = await db.select({ id: products._id }).from(products).where(eq(products._id, pickedProductId)).limit(1);
    if (!product) failIf({ ticketProductId: ["That ticket product was not found"] });
  }
  const current = id ? await eventRow(id, viewer) : null;
  if (current && Math.round(capacity!) < current.registeredCount) failIf({ capacity: [`${current.registeredCount} are registered already`] });
  const base = { name, kind, code, startsAt, endsAt, locationId: locationId!, venue: textOrNull(input.venue, 200), capacity: Math.round(capacity!), memberFee: round4(memberFee), guestFee: guestFee === null ? null : round4(guestFee), description: textOrNull(input.description, 1000) };
  try {
    const row = await withTransaction("gym.events.save", async (tx) => {
      // Gym & Club fixes (F24): a fee with no ticket product picked makes the event's own: a service at the member fee (the guest
      // fee when members go free), sold at the till like any ticket. One already picked or made is kept.
      const ticketProductId = pickedProductId ?? current?.ticketProductId ?? (memberFee > 0 || (guestFee ?? 0) > 0 ? await makeTicketProduct(tx, name, memberFee > 0 ? memberFee : (guestFee ?? 0)) : null);
      const values = { ...base, ticketProductId };
      if (!current) return (await tx.insert(gymEvents).values({ ...values, createdBy: actorId(viewer) }).returning())[0]!;
      return (await tx.update(gymEvents).set({ ...values, updatedAt: new Date() }).where(eq(gymEvents._id, current._id)).returning())[0]!;
    });
    return eventView(row);
  } catch (error) {
    if (isUniqueViolation(error)) throw new ConflictError("That code is used by another event", { field: "code" });
    throw error;
  }
}

/** The service a ticket is sold as, made for an event with a fee and no product picked (in the event's transaction). */
async function makeTicketProduct(tx: Tx, eventName: string, price: number): Promise<string> {
  const [made] = await tx
    .insert(products)
    .values({ name: `${eventName} ticket`.slice(0, 200), kind: "service", status: "active", trackStock: false, price: round4(price), notes: "Gym event ticket" })
    .returning({ id: products._id });
  return made!.id;
}

export async function setEventStatus(id: string, status: GymEventStatus, viewer: GymViewer): Promise<EventView> {
  requireAny(viewer, WRITE_CLUB);
  if (!(GYM_EVENT_STATUSES as readonly string[]).includes(status)) failIf({ status: ["open, closed, cancelled or done"] });
  const current = await eventRow(id, viewer);
  const [row] = await db.update(gymEvents).set({ status, updatedAt: new Date() }).where(eq(gymEvents._id, current._id)).returning();
  return eventView(row!);
}

/** Take a place: a customer (a member pays the member fee) or a guest by name (the guest fee; none: members only). */
export async function registerForEvent(eventId: string, input: { customerId?: string | null; guestName?: string | null; guestPhone?: string | null; waitlist?: boolean }, viewer: GymViewer): Promise<RegistrationView> {
  requireAny(viewer, WRITE_CLUB);
  const { problems, add } = problemsBag();
  const customerId = optionalId(input.customerId, "customerId", add);
  const guestName = textOrNull(input.guestName, 200);
  if (!customerId && !guestName) add("customerId", "A customer or a guest's name");
  failIf(problems);
  const current = await eventRow(eventId, viewer);
  const registrationId = await withTransaction("gym.events.register", async (tx) => {
    const [event] = await tx.select().from(gymEvents).where(eq(gymEvents._id, current._id)).for("update").limit(1);
    if (!event || event.status !== "open") throw new ConflictError("Registration is closed", { gymRefusal: "event_closed" });
    // Gym & Club fixes (F25): a full event takes the person on its waiting list when asked; a cancellation moves the first one in.
    const full = event.registeredCount >= event.capacity;
    if (full && !input.waitlist) throw new ConflictError("The event is full: put them on the waiting list", { gymRefusal: "event_full", capacity: event.capacity });
    let isMember = false;
    if (customerId) {
      const [customer] = await tx.select({ id: customers._id }).from(customers).where(eq(customers._id, customerId)).limit(1);
      if (!customer) throw new NotFoundError("Customer");
      const [member] = await tx.select({ id: gymMembers._id }).from(gymMembers).where(and(eq(gymMembers.customerId, customerId), eq(gymMembers.status, "active"))).limit(1);
      isMember = Boolean(member);
    }
    if (!isMember && event.guestFee === null) throw new ConflictError("This event is for members only", { gymRefusal: "members_only" });
    const fee = isMember ? Number(event.memberFee) : Number(event.guestFee);
    const [{ count } = { count: 0 }] = await tx.select({ count: sql<number>`count(*)::int` }).from(gymEventRegistrations).where(eq(gymEventRegistrations.eventId, event._id));
    const ticketNo = `${event.code}-${String(Number(count) + 1).padStart(4, "0")}`;
    try {
      const [row] = await tx
        .insert(gymEventRegistrations)
        .values({ eventId: event._id, customerId, guestName: customerId ? null : guestName, guestPhone: textOrNull(input.guestPhone, 40), ticketNo, fee, status: full ? "waitlisted" : "registered", byUserId: actorId(viewer) })
        .returning({ id: gymEventRegistrations._id });
      if (!full) await tx.update(gymEvents).set({ registeredCount: event.registeredCount + 1, updatedAt: new Date() }).where(eq(gymEvents._id, event._id));
      return row!.id;
    } catch (error) {
      if (isUniqueViolation(error)) throw new ConflictError("Already registered", { gymRefusal: "already_registered" });
      throw error;
    }
  });
  return (await readEvent(current._id, viewer)).registrations.find((row) => row.id === registrationId)!;
}

async function lockedRegistration(id: string, viewer: GymViewer, tx: Tx) {
  const [registration] = await tx.select().from(gymEventRegistrations).where(eq(gymEventRegistrations._id, idOrNotFound(id, "Registration"))).for("update").limit(1);
  if (!registration) throw new NotFoundError("Registration");
  const [event] = await tx.select().from(gymEvents).where(eq(gymEvents._id, registration.eventId)).for("update").limit(1);
  if (!event || !canAccessLocation(viewer.scope, event.locationId)) throw new NotFoundError("Registration");
  return { registration, event };
}

/** The ticket's sale at the till (the ticket product on it). */
export async function payRegistration(id: string, input: { saleId: string }, viewer: GymViewer): Promise<RegistrationView> {
  requireAny(viewer, WRITE_CLUB);
  const saleId = idOrNotFound(input.saleId, "Sale");
  const eventId = await withTransaction("gym.events.pay", async (tx) => {
    const { registration, event } = await lockedRegistration(id, viewer, tx);
    if (registration.status === "cancelled") throw new ConflictError("This registration is cancelled", { gymRefusal: "cancelled" });
    if (!(Number(registration.fee) > 0) || registration.saleId) throw new ConflictError("Nothing is due on this ticket", { gymRefusal: "not_due" });
    const [sale] = await tx.select({ id: sales._id, status: sales.status }).from(sales).where(eq(sales._id, saleId)).limit(1);
    if (!sale || sale.status === "voided") throw new NotFoundError("Sale");
    if (event.ticketProductId) {
      const [line] = await tx.select({ id: saleLines._id }).from(saleLines).where(and(eq(saleLines.saleId, saleId), eq(saleLines.productId, event.ticketProductId))).limit(1);
      if (!line) throw new ConflictError("That sale did not sell this event's ticket", { gymRefusal: "sale_not_matching" });
    }
    await tx.update(gymEventRegistrations).set({ saleId, updatedAt: new Date() }).where(eq(gymEventRegistrations._id, registration._id));
    return event._id;
  });
  return (await readEvent(eventId, viewer)).registrations.find((row) => row.id === id.toLowerCase())!;
}

/** Attended or no-show at the door (`attended` false after true: back to registered). */
export async function markAttendance(id: string, input: { status: "attended" | "no_show" | "registered" }, viewer: GymViewer): Promise<RegistrationView> {
  requireAny(viewer, WRITE_CLUB);
  if (!["attended", "no_show", "registered"].includes(input.status)) failIf({ status: ["attended, no_show or registered"] });
  const eventId = await withTransaction("gym.events.attend", async (tx) => {
    const { registration, event } = await lockedRegistration(id, viewer, tx);
    if (registration.status === "cancelled") throw new ConflictError("This registration is cancelled", { gymRefusal: "cancelled" });
    if (registration.status === "waitlisted") throw new ConflictError("They are on the waiting list, not registered yet", { gymRefusal: "waitlisted" });
    await tx.update(gymEventRegistrations).set({ status: input.status, attendedAt: input.status === "attended" ? new Date() : null, updatedAt: new Date() }).where(eq(gymEventRegistrations._id, registration._id));
    return event._id;
  });
  return (await readEvent(eventId, viewer)).registrations.find((row) => row.id === id.toLowerCase())!;
}

/** Gym & Club fixes (F25): the oldest on the event's waiting list takes the place freed (in the caller's transaction, the event locked). */
export async function promoteFirstWaiting(tx: Tx, eventId: string): Promise<string | null> {
  const [first] = await tx
    .select({ id: gymEventRegistrations._id })
    .from(gymEventRegistrations)
    .where(and(eq(gymEventRegistrations.eventId, eventId), eq(gymEventRegistrations.status, "waitlisted")))
    .orderBy(asc(gymEventRegistrations.createdAt), asc(gymEventRegistrations.ticketNo))
    .limit(1)
    .for("update");
  if (!first) return null;
  await tx.update(gymEventRegistrations).set({ status: "registered", updatedAt: new Date() }).where(eq(gymEventRegistrations._id, first.id));
  return first.id;
}

/** Give the place back (a paid ticket's money is refunded at the till by returning its sale). */
export async function cancelRegistration(id: string, viewer: GymViewer): Promise<RegistrationView> {
  requireAny(viewer, WRITE_CLUB);
  const eventId = await withTransaction("gym.events.cancel", async (tx) => {
    const { registration, event } = await lockedRegistration(id, viewer, tx);
    if (registration.status === "cancelled") throw new ConflictError("Already cancelled", { gymRefusal: "cancelled" });
    await tx.update(gymEventRegistrations).set({ status: "cancelled", attendedAt: null, updatedAt: new Date() }).where(eq(gymEventRegistrations._id, registration._id));
    // A waiting place frees nothing; a taken one goes to the first on the waiting list (its count stays), else back to the event.
    if (registration.status === "waitlisted") return event._id;
    if (await promoteFirstWaiting(tx, event._id)) return event._id;
    await tx.update(gymEvents).set({ registeredCount: Math.max(0, event.registeredCount - 1), updatedAt: new Date() }).where(eq(gymEvents._id, event._id));
    return event._id;
  });
  return (await readEvent(eventId, viewer)).registrations.find((row) => row.id === id.toLowerCase())!;
}
