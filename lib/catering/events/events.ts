import { and, eq, inArray, ne } from "drizzle-orm";
import { db } from "@/lib/pg/client";
import { ctrEventSessions, ctrEvents, ctrPackages, ctrSessionMenuLines, customers, locations, type CateringEventRow, type CateringEventType, type CateringSessionRow } from "@/lib/pg/schema";
import { withTransaction, type Tx } from "@/lib/pg/transaction";
import { ConflictError, NotFoundError, uniqueViolationConstraint, ValidationError } from "@/lib/api/errors";
import { audit } from "@/lib/audit";
import { newId } from "@/lib/ids";
import { nextDocumentNumber, prepareDocumentNumber } from "@/lib/numbering";
import { CATERING_KEYS, failIf, idOrNotFound, isTime, requireBranch, requireCatering, shopToday, textOrNull, wholeIn, type CateringActor } from "../catering-actor";
import { readCateringSettings } from "../catering-settings";
import { eventFor, lockEventInTx, type CateringEventView } from "./event-read";
import { EVENT_EDITABLE, eventProblems, guestsLocked, MAX_SESSIONS, packageQty, sessionGuests, sessionProblems, type EventInput, type SessionInput } from "./event-rules";
import { recordChangeInTx, setEventStatusInTx, touchEventInTx } from "./event-status";

/**
 * BT C1 Catering (D-805; 19-catering.md §২ rows 1–4, 8): events and their sessions. `catering.manage` makes and changes
 * them; the event's branch must be the person's.
 *
 * - **Numbers** are taken inside the transaction (`EVT-000001`); the caller's `clientRequestId` makes a retried create one
 *   event. Every change bumps `version` (a stale one is 409) and writes a line of the event's history.
 * - **Sessions** (holud, wedding, reception) each have their day, time, venue and guests. A new one cannot be in the past.
 *   A session's day changes through `moveSession` (event-lifecycle.ts: the cooking and the logistics are released).
 * - **Guests.** The guaranteed count is fixed `guestLockDays` before the session (Settings → Catering): a change after that
 *   needs a reason (in the history and the audit). A change re-counts the menu: a package bills at least its fewest
 *   guests, a chosen dish is cooked for the guests.
 * - **Served.** On or after its day a session is served with the guests counted; the last one served makes the event
 *   `served` (C2 closes it with the final bill).
 */

const NUMBER_KIND = "cateringEvent";
const NUMBER_PREFIX = "EVT-";
const REQUEST_KEY = "ctr_events_request_key";

const STATUS_WORDS: Record<string, string> = {
  served: "This event was served: it cannot change now",
  closed: "This event is closed",
  cancelled: "This event is cancelled",
};

/** An event whose sessions may still change (not served, closed or cancelled). */
export function requireEditable(row: Pick<CateringEventRow, "status">): void {
  if (!(EVENT_EDITABLE as readonly string[]).includes(row.status)) throw new ConflictError(STATUS_WORDS[row.status] ?? "This event cannot change now", { status: row.status });
}

function checkVersion(version: number | undefined | null, row: Pick<CateringEventRow, "version">): void {
  if (version === undefined || version === null) return;
  if (!wholeIn(version, 1, 2_000_000_000)) throw new ValidationError({ version: ["The event's version"] });
  if (version !== row.version) throw new ConflictError("This event was changed meanwhile: open it again", { version: row.version });
}

/**
 * Runs a change of one event in a transaction: the row locked, the person's branch and the `version` checked. The answer
 * is the event afterwards.
 */
export async function changeEvent(
  label: string,
  id: string,
  actor: CateringActor,
  version: number | undefined | null,
  work: (tx: Tx, row: CateringEventRow) => Promise<void>,
  keys: Parameters<typeof requireCatering>[1] = CATERING_KEYS.manage,
): Promise<CateringEventView> {
  requireCatering(actor, keys);
  const eventId = idOrNotFound(id);
  await withTransaction(label, async (tx) => {
    const row = await lockEventInTx(tx, eventId);
    requireBranch(actor, row.locationId);
    checkVersion(version, row);
    await work(tx, row);
  });
  return eventFor(eventId, actor);
}

/** The session and its event's id (404 when the person may not see it). */
export async function sessionOf(sessionId: string, executor: typeof db | Tx = db): Promise<CateringSessionRow> {
  const id = idOrNotFound(sessionId, "Session");
  const [row] = await executor.select().from(ctrEventSessions).where(eq(ctrEventSessions._id, id)).limit(1);
  if (!row) throw new NotFoundError("Session");
  return row;
}

async function byRequestKey(key: string): Promise<string | null> {
  const [row] = await db.select({ id: ctrEvents._id }).from(ctrEvents).where(eq(ctrEvents.clientRequestId, key)).limit(1);
  return row?.id ?? null;
}

const sessionValues = (input: SessionInput, eventId: string, sortOrder: number) => ({
  _id: newId(),
  eventId,
  name: textOrNull(input.name, 80)!,
  serveDate: input.serveDate,
  serveAt: input.serveAt,
  endsAt: input.endsAt || null,
  venue: textOrNull(input.venue, 160),
  address: textOrNull(input.address, 500),
  guestsExpected: input.guestsExpected,
  guestsGuaranteed: input.guestsGuaranteed ?? null,
  note: textOrNull(input.note, 1000),
  sortOrder,
});

/** Opens a booking with its sessions (an inquiry until it is quoted). A retried request answers the event it made. */
export async function createEvent(input: EventInput, actor: CateringActor): Promise<CateringEventView> {
  requireCatering(actor, CATERING_KEYS.manage);
  failIf(eventProblems(input));
  const locationId = input.locationId.toLowerCase();
  const customerId = input.customerId.toLowerCase();
  requireBranch(actor, locationId);
  if (input.clientRequestId) {
    const made = await byRequestKey(input.clientRequestId);
    if (made) return eventFor(made, actor);
  }
  const [location] = await db.select({ id: locations._id }).from(locations).where(eq(locations._id, locationId)).limit(1);
  if (!location) throw new ValidationError({ locationId: ["Branch not found"] });
  const [customer] = await db.select({ id: customers._id, name: customers.name, phone: customers.phone }).from(customers).where(eq(customers._id, customerId)).limit(1);
  if (!customer) throw new ValidationError({ customerId: ["Customer not found"] });
  const today = await shopToday();
  const sessions = input.sessions ?? [];
  const past = sessions.findIndex((session) => session.serveDate < today);
  if (past >= 0) throw new ValidationError({ [`sessions.${past}.serveDate`]: ["A session cannot be in the past"] });
  const eventId = newId();
  await prepareDocumentNumber({ kind: NUMBER_KIND, prefix: NUMBER_PREFIX, seedFrom: { column: ctrEvents.number } });
  try {
    await withTransaction("catering.event.create", async (tx) => {
      const number = await nextDocumentNumber({ kind: NUMBER_KIND, prefix: NUMBER_PREFIX, seedFrom: { column: ctrEvents.number }, tx });
      await tx.insert(ctrEvents).values({
        _id: eventId,
        number,
        customerId,
        locationId,
        contactName: textOrNull(input.contactName, 160) ?? customer.name,
        contactPhone: textOrNull(input.contactPhone, 40) ?? customer.phone ?? null,
        eventType: (input.eventType as CateringEventType | null | undefined) ?? "wedding",
        title: textOrNull(input.title, 160),
        note: textOrNull(input.note, 2000),
        clientRequestId: input.clientRequestId ?? null,
        createdBy: actor.operator.id || null,
      });
      await tx.insert(ctrEventSessions).values(sessions.map((session, index) => sessionValues(session, eventId, index)));
      await recordChangeInTx(tx, { eventId, kind: "created", detail: { sessions: sessions.length, guests: sessions.reduce((sum, session) => sum + sessionGuests({ guestsExpected: session.guestsExpected, guestsGuaranteed: session.guestsGuaranteed ?? null }), 0) } }, actor);
      await audit(actor.audit, { action: "CREATE", resource: "cateringEvent", resourceId: eventId, resourceName: number, changes: { after: { customerId, locationId, sessions: sessions.length }, summary: `Event ${number} created` } }, { tx });
    });
  } catch (error) {
    if (input.clientRequestId && uniqueViolationConstraint(error) === REQUEST_KEY) {
      const made = await byRequestKey(input.clientRequestId);
      if (made) return eventFor(made, actor);
    }
    throw error;
  }
  return eventFor(eventId, actor);
}

export interface EventPatch {
  version?: number | null;
  customerId?: string;
  locationId?: string;
  eventType?: string | null;
  title?: string | null;
  contactName?: string | null;
  contactPhone?: string | null;
  note?: string | null;
}

/** The booking's own facts. Its customer and branch change only while it is an inquiry (a quotation is theirs). */
export async function updateEvent(id: string, input: EventPatch, actor: CateringActor): Promise<CateringEventView> {
  failIf(eventProblems(input, { partial: true }));
  return changeEvent("catering.event.update", id, actor, input.version, async (tx, row) => {
    requireEditable(row);
    const patch: Partial<typeof ctrEvents.$inferInsert> = {};
    const before: Record<string, unknown> = {};
    const after: Record<string, unknown> = {};
    const set = <K extends keyof typeof ctrEvents.$inferInsert>(key: K, value: (typeof ctrEvents.$inferInsert)[K], old: unknown) => {
      if ((value ?? null) === (old ?? null)) return;
      patch[key] = value;
      before[key] = old ?? null;
      after[key] = value ?? null;
    };
    if (input.customerId !== undefined && input.customerId.toLowerCase() !== row.customerId) {
      if (row.status !== "inquiry" || row.quotationId) throw new ConflictError("The customer changes only before the event is quoted");
      const [customer] = await tx.select({ id: customers._id }).from(customers).where(eq(customers._id, input.customerId.toLowerCase())).limit(1);
      if (!customer) throw new ValidationError({ customerId: ["Customer not found"] });
      set("customerId", input.customerId.toLowerCase(), row.customerId);
    }
    if (input.locationId !== undefined && input.locationId.toLowerCase() !== row.locationId) {
      if (row.status !== "inquiry" || row.quotationId) throw new ConflictError("The branch changes only before the event is quoted");
      const locationId = input.locationId.toLowerCase();
      requireBranch(actor, locationId);
      const [location] = await tx.select({ id: locations._id }).from(locations).where(eq(locations._id, locationId)).limit(1);
      if (!location) throw new ValidationError({ locationId: ["Branch not found"] });
      set("locationId", locationId, row.locationId);
    }
    if (input.eventType !== undefined && input.eventType !== null) set("eventType", input.eventType as CateringEventType, row.eventType);
    if (input.title !== undefined) set("title", textOrNull(input.title, 160), row.title);
    if (input.contactName !== undefined) set("contactName", textOrNull(input.contactName, 160), row.contactName);
    if (input.contactPhone !== undefined) set("contactPhone", textOrNull(input.contactPhone, 40), row.contactPhone);
    if (input.note !== undefined) set("note", textOrNull(input.note, 2000), row.note);
    if (Object.keys(patch).length === 0) return;
    await touchEventInTx(tx, row._id, patch);
    await recordChangeInTx(tx, { eventId: row._id, kind: "updated", detail: { before, after } }, actor);
    await audit(actor.audit, { action: "UPDATE", resource: "cateringEvent", resourceId: row._id, resourceName: row.number, changes: { before, after, summary: `Event ${row.number} changed` } }, { tx });
  });
}

/** Adds a session (a day of the booking) with its guests; its menu comes after. */
export async function addSession(eventId: string, input: SessionInput & { version?: number | null }, actor: CateringActor): Promise<CateringEventView> {
  failIf(sessionProblems(input));
  const today = await shopToday();
  if (input.serveDate < today) throw new ValidationError({ serveDate: ["A session cannot be in the past"] });
  return changeEvent("catering.session.add", eventId, actor, input.version, async (tx, row) => {
    requireEditable(row);
    const existing = await tx.select({ id: ctrEventSessions._id, sortOrder: ctrEventSessions.sortOrder }).from(ctrEventSessions).where(and(eq(ctrEventSessions.eventId, row._id), ne(ctrEventSessions.status, "cancelled")));
    if (existing.length >= MAX_SESSIONS) throw new ValidationError({ sessions: [`At most ${MAX_SESSIONS} sessions`] });
    const values = sessionValues(input, row._id, Math.max(-1, ...existing.map((session) => session.sortOrder)) + 1);
    await tx.insert(ctrEventSessions).values(values);
    await touchEventInTx(tx, row._id);
    await recordChangeInTx(tx, { eventId: row._id, sessionId: values._id, kind: "session_added", detail: { name: values.name, serveDate: values.serveDate, guests: sessionGuests({ guestsExpected: values.guestsExpected, guestsGuaranteed: values.guestsGuaranteed }) } }, actor);
  });
}

/**
 * Re-counts a session's menu for its guests (in the caller's transaction): a package bills at least its fewest guests, a
 * chosen dish is cooked for the guests; an extra keeps its own quantity.
 */
export async function recountMenuInTx(tx: Tx, sessionId: string, guests: number): Promise<void> {
  const lines = await tx
    .select({ id: ctrSessionMenuLines._id, kind: ctrSessionMenuLines.kind, minGuests: ctrPackages.minGuests })
    .from(ctrSessionMenuLines)
    .leftJoin(ctrPackages, eq(ctrPackages._id, ctrSessionMenuLines.packageId))
    .where(and(eq(ctrSessionMenuLines.sessionId, sessionId), inArray(ctrSessionMenuLines.kind, ["package", "dish"])));
  const now = new Date();
  for (const line of lines) {
    const qty = line.kind === "package" ? packageQty(guests, line.minGuests ?? 1) : guests;
    await tx.update(ctrSessionMenuLines).set({ qty, updatedAt: now }).where(eq(ctrSessionMenuLines._id, line.id));
  }
}

export interface SessionPatch {
  version?: number | null;
  name?: string;
  serveAt?: string;
  endsAt?: string | null;
  venue?: string | null;
  address?: string | null;
  guestsExpected?: number;
  guestsGuaranteed?: number | null;
  note?: string | null;
  /** Needed when the guests change after the lock day. */
  reason?: string | null;
}

/** A planned session's time, place and guests (its day changes through `moveSession`). */
export async function updateSession(sessionId: string, input: SessionPatch, actor: CateringActor): Promise<CateringEventView> {
  failIf(sessionProblems(input, "", { partial: true }));
  const session = await sessionOf(sessionId);
  const settings = await readCateringSettings();
  const today = await shopToday();
  return changeEvent("catering.session.update", session.eventId, actor, input.version, async (tx, row) => {
    requireEditable(row);
    const [current] = await tx.select().from(ctrEventSessions).where(eq(ctrEventSessions._id, session._id)).limit(1).for("update");
    if (!current) throw new NotFoundError("Session");
    if (current.status !== "planned") throw new ConflictError(current.status === "served" ? "This session was served" : "This session is cancelled");
    const patch: Partial<typeof ctrEventSessions.$inferInsert> = {};
    const before: Record<string, unknown> = {};
    const after: Record<string, unknown> = {};
    const set = <K extends keyof typeof ctrEventSessions.$inferInsert>(key: K, value: (typeof ctrEventSessions.$inferInsert)[K], old: unknown) => {
      if ((value ?? null) === (old ?? null)) return;
      patch[key] = value;
      before[key] = old ?? null;
      after[key] = value ?? null;
    };
    if (input.name !== undefined) set("name", textOrNull(input.name, 80)!, current.name);
    if (input.serveAt !== undefined) set("serveAt", input.serveAt, current.serveAt.slice(0, input.serveAt.length));
    if (input.endsAt !== undefined) set("endsAt", input.endsAt && isTime(input.endsAt) ? input.endsAt : null, current.endsAt ? current.endsAt.slice(0, (input.endsAt ?? "").length || 5) : null);
    if (input.venue !== undefined) set("venue", textOrNull(input.venue, 160), current.venue);
    if (input.address !== undefined) set("address", textOrNull(input.address, 500), current.address);
    if (input.note !== undefined) set("note", textOrNull(input.note, 1000), current.note);
    const guestsBefore = sessionGuests({ guestsExpected: current.guestsExpected, guestsGuaranteed: current.guestsGuaranteed ?? null });
    if (input.guestsExpected !== undefined) set("guestsExpected", input.guestsExpected, current.guestsExpected);
    if (input.guestsGuaranteed !== undefined) set("guestsGuaranteed", input.guestsGuaranteed, current.guestsGuaranteed);
    if (Object.keys(patch).length === 0) return;
    const guestsAfter = sessionGuests({ guestsExpected: patch.guestsExpected ?? current.guestsExpected, guestsGuaranteed: patch.guestsGuaranteed !== undefined ? (patch.guestsGuaranteed ?? null) : (current.guestsGuaranteed ?? null) });
    const guestsChanged = "guestsExpected" in patch || "guestsGuaranteed" in patch;
    const reason = textOrNull(input.reason, 300);
    if (guestsChanged && guestsLocked(current.serveDate, today, settings.guestLockDays) && !reason) {
      throw new ValidationError({ reason: [`The guests were fixed ${settings.guestLockDays} days before the session: give the reason for the change`] });
    }
    await tx.update(ctrEventSessions).set({ ...patch, updatedAt: new Date() }).where(eq(ctrEventSessions._id, current._id));
    if (guestsAfter !== guestsBefore) await recountMenuInTx(tx, current._id, guestsAfter);
    await touchEventInTx(tx, row._id);
    await recordChangeInTx(tx, { eventId: row._id, sessionId: current._id, kind: guestsChanged ? "guests" : "session_updated", detail: { before, after }, reason }, actor);
    if (guestsChanged) {
      await audit(actor.audit, { action: "UPDATE", resource: "cateringEvent", resourceId: row._id, resourceName: row.number, changes: { before, after, summary: `Event ${row.number}: ${current.name} guests ${guestsBefore} → ${guestsAfter}${reason ? ` (${reason})` : ""}` } }, { tx });
    }
  });
}

/**
 * A session served, on or after its day, with the guests counted. The last open session served makes the event served
 * (C2's close makes the final bill from then).
 */
export async function markSessionServed(sessionId: string, input: { version?: number | null; guestsServed: number; note?: string | null }, actor: CateringActor): Promise<CateringEventView> {
  if (!wholeIn(input.guestsServed, 0, 100_000)) throw new ValidationError({ guestsServed: ["0 to 100,000 guests"] });
  const session = await sessionOf(sessionId);
  const today = await shopToday();
  return changeEvent("catering.session.served", session.eventId, actor, input.version, async (tx, row) => {
    if (row.status !== "confirmed" && row.status !== "in_production") throw new ConflictError("Only a confirmed event's session is served");
    const [current] = await tx.select().from(ctrEventSessions).where(eq(ctrEventSessions._id, session._id)).limit(1).for("update");
    if (!current) throw new NotFoundError("Session");
    if (current.status !== "planned") throw new ConflictError(current.status === "served" ? "This session was served" : "This session is cancelled");
    if (current.serveDate > today) throw new ConflictError("A session is served on its day or after");
    const now = new Date();
    await tx.update(ctrEventSessions).set({ status: "served", guestsServed: input.guestsServed, servedAt: now, note: input.note === undefined ? current.note : textOrNull(input.note, 1000), updatedAt: now }).where(eq(ctrEventSessions._id, current._id));
    await touchEventInTx(tx, row._id);
    await recordChangeInTx(tx, { eventId: row._id, sessionId: current._id, kind: "session_served", detail: { guestsServed: input.guestsServed, guests: sessionGuests({ guestsExpected: current.guestsExpected, guestsGuaranteed: current.guestsGuaranteed ?? null }) } }, actor);
    const [open] = await tx.select({ id: ctrEventSessions._id }).from(ctrEventSessions).where(and(eq(ctrEventSessions.eventId, row._id), eq(ctrEventSessions.status, "planned"))).limit(1);
    if (!open) await setEventStatusInTx(tx, row._id, "served", actor);
  });
}

