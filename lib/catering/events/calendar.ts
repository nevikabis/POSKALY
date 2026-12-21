import { and, asc, eq, gte, lte, ne, type SQL } from "drizzle-orm";
import { db } from "@/lib/pg/client";
import { ctrEventSessions, ctrEvents, customers, type CateringEventStatus, type CateringEventType, type CateringSessionStatus } from "@/lib/pg/schema";
import { ValidationError } from "@/lib/api/errors";
import { CATERING_READERS, daysBetween, isDay, requireCatering, type CateringActor } from "../catering-actor";
import { readCateringSettings } from "../catering-settings";
import { capacityWarnings, sessionGuests, type CapacityWarning } from "./event-rules";

/**
 * BT C1 Catering (D-805; §২ row 2): the calendar: every session in a range of days, with each day's guests and the days
 * over the kitchen's daily capacity (Settings → Catering `dailyGuestCapacity`): a warning, never a refusal. A person
 * restricted to some branches sees those branches' sessions; a day's guests (the capacity) count every branch's, as the
 * kitchen is one.
 */

export interface CalendarSession {
  sessionId: string;
  eventId: string;
  number: string;
  title: string | null;
  eventType: CateringEventType;
  eventStatus: CateringEventStatus;
  customerName: string;
  locationId: string;
  name: string;
  serveDate: string;
  serveAt: string;
  endsAt: string | null;
  venue: string | null;
  guests: number;
  status: CateringSessionStatus;
}

export interface CalendarDay {
  day: string;
  guests: number;
  sessions: number;
  over: boolean;
}

export interface CateringCalendar {
  from: string;
  to: string;
  capacity: number | null;
  days: CalendarDay[];
  sessions: CalendarSession[];
  warnings: CapacityWarning[];
}

const MAX_DAYS = 92;

export async function cateringCalendar(query: { from: string; to: string; locationId?: string | null; includeCancelled?: boolean }, actor: CateringActor): Promise<CateringCalendar> {
  requireCatering(actor, CATERING_READERS);
  if (!isDay(query.from) || !isDay(query.to) || query.to < query.from) throw new ValidationError({ from: ["Choose the days to show"] });
  if (daysBetween(query.from, query.to) > MAX_DAYS) throw new ValidationError({ to: [`At most ${MAX_DAYS} days at once`] });
  const settings = await readCateringSettings();
  const where: SQL[] = [gte(ctrEventSessions.serveDate, query.from), lte(ctrEventSessions.serveDate, query.to)];
  if (!query.includeCancelled) where.push(ne(ctrEventSessions.status, "cancelled"), ne(ctrEvents.status, "cancelled"));
  const rows = await db
    .select({ session: ctrEventSessions, event: ctrEvents, customerName: customers.name })
    .from(ctrEventSessions)
    .innerJoin(ctrEvents, eq(ctrEvents._id, ctrEventSessions.eventId))
    .leftJoin(customers, eq(customers._id, ctrEvents.customerId))
    .where(and(...where))
    .orderBy(asc(ctrEventSessions.serveDate), asc(ctrEventSessions.serveAt));
  // The kitchen's load: every planned session of a live event that day, whichever branch.
  const load = new Map<string, number>();
  const count = new Map<string, number>();
  for (const { session, event } of rows) {
    if (session.status !== "planned" || event.status === "cancelled") continue;
    const guests = sessionGuests({ guestsExpected: session.guestsExpected, guestsGuaranteed: session.guestsGuaranteed ?? null });
    load.set(session.serveDate, (load.get(session.serveDate) ?? 0) + guests);
    count.set(session.serveDate, (count.get(session.serveDate) ?? 0) + 1);
  }
  const scope = actor.scope.locationIds;
  const visible = rows.filter(({ event }) => (scope === null || scope.includes(event.locationId)) && (!query.locationId || event.locationId === query.locationId.toLowerCase()));
  const warnings = capacityWarnings(load, settings.dailyGuestCapacity);
  const over = new Set(warnings.map((warning) => warning.day));
  return {
    from: query.from,
    to: query.to,
    capacity: settings.dailyGuestCapacity,
    days: [...load.keys()].sort().map((day) => ({ day, guests: load.get(day) ?? 0, sessions: count.get(day) ?? 0, over: over.has(day) })),
    sessions: visible.map(({ session, event, customerName }) => ({
      sessionId: session._id,
      eventId: event._id,
      number: event.number,
      title: event.title ?? null,
      eventType: event.eventType,
      eventStatus: event.status,
      customerName: customerName ?? "",
      locationId: event.locationId,
      name: session.name,
      serveDate: session.serveDate,
      serveAt: session.serveAt.slice(0, 5),
      endsAt: session.endsAt ? session.endsAt.slice(0, 5) : null,
      venue: session.venue ?? null,
      guests: sessionGuests({ guestsExpected: session.guestsExpected, guestsGuaranteed: session.guestsGuaranteed ?? null }),
      status: session.status,
    })),
    warnings,
  };
}

