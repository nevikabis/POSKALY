import { and, asc, desc, eq, gte, ilike, inArray, lte, ne, or, sql, type SQL } from "drizzle-orm";
import { db } from "@/lib/pg/client";
import {
  ctrEventChanges,
  ctrEventSessions,
  ctrEventTerms,
  ctrEvents,
  ctrPackageSections,
  ctrPackages,
  ctrSessionMenuLines,
  customers,
  locations,
  productVariants,
  products,
  quotations,
  type CateringChangeKind,
  type CateringEventRow,
  type CateringEventStatus,
  type CateringEventType,
  type CateringMenuLineKind,
  type CateringSessionStatus,
  type CateringTermsLine,
} from "@/lib/pg/schema";
import type { Executor, Tx } from "@/lib/pg/transaction";
import { NotFoundError } from "@/lib/api/errors";
import { CATERING_READERS, idOrNotFound, requireBranch, requireCatering, shopToday, type CateringActor } from "../catering-actor";
import { readCateringSettings } from "../catering-settings";
import { capacityWarnings, guestsLocked, lineAmount, menuTotal, sessionGuests, type CapacityWarning } from "./event-rules";

/**
 * BT C1 Catering (D-805; §9.5): an event as every lane reads it: the booking, its sessions with their menus, the accepted
 * terms in force, its quotation, the latest changes and the calendar's warnings for its days. `readEvent` asks no
 * permission (the lanes' services ask theirs first); `eventFor` is the API's read (a reader of catering, the event's branch).
 */

export interface CateringMenuLineView {
  id: string;
  kind: CateringMenuLineKind;
  packageId: string | null;
  packageName: string | null;
  sectionId: string | null;
  sectionName: string | null;
  productId: string;
  productName: string;
  variantId: string | null;
  variantName: string | null;
  portionPerGuest: number;
  qty: number;
  unitPrice: number;
  amount: number;
  note: string | null;
  sortOrder: number;
}

export interface CateringSessionView {
  id: string;
  eventId: string;
  name: string;
  serveDate: string;
  serveAt: string;
  endsAt: string | null;
  venue: string | null;
  address: string | null;
  guestsExpected: number;
  guestsGuaranteed: number | null;
  guestsServed: number | null;
  /** The guests it counts now: guaranteed once given, expected before. */
  guests: number;
  status: CateringSessionStatus;
  vehicleId: string | null;
  driverStaffId: string | null;
  departAt: string | null;
  note: string | null;
  sortOrder: number;
  servedAt: string | null;
  cancelledAt: string | null;
  cancelReason: string | null;
  /** The guest count is past its lock day (a change needs a reason). */
  guestsLocked: boolean;
  menu: CateringMenuLineView[];
  total: number;
}

export interface CateringTermsView {
  id: string;
  quotationId: string;
  revision: number;
  acceptedAt: string;
  lines: CateringTermsLine[];
  terms: string | null;
  total: number;
  sessionTotals: Array<{ sessionId: string; total: number }>;
  instalments: Array<{ label: string; percent: number; due: string | null }>;
}

export interface CateringChangeView {
  id: string;
  sessionId: string | null;
  kind: CateringChangeKind;
  detail: Record<string, unknown>;
  reason: string | null;
  actorName: string | null;
  createdAt: string;
}

export interface CateringEventView {
  id: string;
  number: string;
  customerId: string;
  customerName: string;
  customerPhone: string | null;
  locationId: string;
  locationName: string;
  contactName: string | null;
  contactPhone: string | null;
  eventType: CateringEventType;
  title: string | null;
  status: CateringEventStatus;
  quotationId: string | null;
  quotation: { id: string; number: string; status: string; revision: number; total: number; validUntil: string } | null;
  termsId: string | null;
  terms: CateringTermsView | null;
  projectId: string | null;
  saleId: string | null;
  closeKey: string | null;
  contractTotal: number;
  /** The sessions' menus priced as they are now (the cancelled ones left out). */
  estimateTotal: number;
  /** The menus or guests changed since the accepted terms: a new quotation is due. */
  requoteDue: boolean;
  note: string | null;
  version: number;
  confirmedAt: string | null;
  confirmOverrideReason: string | null;
  cancelledAt: string | null;
  cancelReason: string | null;
  createdBy: string | null;
  createdAt: string;
  updatedAt: string;
  firstDay: string | null;
  lastDay: string | null;
  sessions: CateringSessionView[];
  changes: CateringChangeView[];
  /** Days of this event's sessions over the kitchen's daily capacity (every event's guests that day counted). */
  warnings: CapacityWarning[];
}

const iso = (value: Date | null | undefined): string | null => (value ? value.toISOString() : null);
const hhmm = (value: string | null | undefined): string | null => (value ? value.slice(0, 5) : null);

/** The event, its sessions and menus (§9.5). 404 when there is none. */
export async function readEvent(id: string, executor: Executor = db): Promise<CateringEventView> {
  const eventId = idOrNotFound(id);
  const [head] = await executor
    .select({ event: ctrEvents, customerName: customers.name, customerPhone: customers.phone, locationName: locations.name })
    .from(ctrEvents)
    .leftJoin(customers, eq(customers._id, ctrEvents.customerId))
    .leftJoin(locations, eq(locations._id, ctrEvents.locationId))
    .where(eq(ctrEvents._id, eventId))
    .limit(1);
  if (!head) throw new NotFoundError("Catering event");
  const event = head.event;
  const sessions = await executor.select().from(ctrEventSessions).where(eq(ctrEventSessions.eventId, eventId)).orderBy(asc(ctrEventSessions.serveDate), asc(ctrEventSessions.serveAt), asc(ctrEventSessions.sortOrder));
  const sessionIds = sessions.map((session) => session._id);
  const lines = sessionIds.length
    ? await executor
        .select({ line: ctrSessionMenuLines, productName: products.name, variantName: productVariants.name, packageName: ctrPackages.name, sectionName: ctrPackageSections.name })
        .from(ctrSessionMenuLines)
        .leftJoin(products, eq(products._id, ctrSessionMenuLines.productId))
        .leftJoin(productVariants, eq(productVariants._id, ctrSessionMenuLines.variantId))
        .leftJoin(ctrPackages, eq(ctrPackages._id, ctrSessionMenuLines.packageId))
        .leftJoin(ctrPackageSections, eq(ctrPackageSections._id, ctrSessionMenuLines.sectionId))
        .where(inArray(ctrSessionMenuLines.sessionId, sessionIds))
        .orderBy(asc(ctrSessionMenuLines.sortOrder))
    : [];
  const [terms] = event.termsId ? await executor.select().from(ctrEventTerms).where(eq(ctrEventTerms._id, event.termsId)).limit(1) : [];
  const [quotation] = event.quotationId
    ? await executor.select({ id: quotations._id, number: quotations.number, status: quotations.status, revision: quotations.revision, total: quotations.total, validUntil: quotations.validUntil }).from(quotations).where(eq(quotations._id, event.quotationId)).limit(1)
    : [];
  const changes = await executor.select().from(ctrEventChanges).where(eq(ctrEventChanges.eventId, eventId)).orderBy(desc(ctrEventChanges.createdAt)).limit(200);
  const settings = await readCateringSettings(executor);
  const today = await shopToday();

  const sessionViews: CateringSessionView[] = sessions.map((session) => {
    const menu = lines
      .filter((row) => row.line.sessionId === session._id)
      .map(({ line, productName, variantName, packageName, sectionName }) => ({
        id: line._id,
        kind: line.kind,
        packageId: line.packageId ?? null,
        packageName: packageName ?? null,
        sectionId: line.sectionId ?? null,
        sectionName: sectionName ?? null,
        productId: line.productId,
        productName: productName ?? "",
        variantId: line.variantId ?? null,
        variantName: variantName ?? null,
        portionPerGuest: Number(line.portionPerGuest),
        qty: Number(line.qty),
        unitPrice: Number(line.unitPrice),
        amount: lineAmount({ qty: Number(line.qty), unitPrice: Number(line.unitPrice) }),
        note: line.note ?? null,
        sortOrder: line.sortOrder,
      }));
    return {
      id: session._id,
      eventId,
      name: session.name,
      serveDate: session.serveDate,
      serveAt: hhmm(session.serveAt) ?? "",
      endsAt: hhmm(session.endsAt),
      venue: session.venue ?? null,
      address: session.address ?? null,
      guestsExpected: session.guestsExpected,
      guestsGuaranteed: session.guestsGuaranteed ?? null,
      guestsServed: session.guestsServed ?? null,
      guests: sessionGuests({ guestsExpected: session.guestsExpected, guestsGuaranteed: session.guestsGuaranteed ?? null }),
      status: session.status,
      vehicleId: session.vehicleId ?? null,
      driverStaffId: session.driverStaffId ?? null,
      departAt: iso(session.departAt),
      note: session.note ?? null,
      sortOrder: session.sortOrder,
      servedAt: iso(session.servedAt),
      cancelledAt: iso(session.cancelledAt),
      cancelReason: session.cancelReason ?? null,
      guestsLocked: session.status === "planned" && guestsLocked(session.serveDate, today, settings.guestLockDays),
      menu,
      total: menuTotal(menu),
    };
  });
  const live = sessionViews.filter((session) => session.status !== "cancelled");
  const estimateTotal = menuTotal(live.flatMap((session) => session.menu));
  const days = [...new Set(live.filter((session) => session.status === "planned").map((session) => session.serveDate))];
  const warnings = days.length && settings.dailyGuestCapacity ? capacityWarnings(await guestsByDay(days, executor), settings.dailyGuestCapacity) : [];
  const termsView: CateringTermsView | null = terms
    ? {
        id: terms._id,
        quotationId: terms.quotationId,
        revision: terms.revision,
        acceptedAt: terms.acceptedAt.toISOString(),
        lines: terms.lines,
        terms: terms.terms ?? null,
        total: Number(terms.total),
        sessionTotals: terms.sessionTotals,
        instalments: terms.instalments,
      }
    : null;
  return {
    id: event._id,
    number: event.number,
    customerId: event.customerId,
    customerName: head.customerName ?? "",
    customerPhone: head.customerPhone ?? null,
    locationId: event.locationId,
    locationName: head.locationName ?? "",
    contactName: event.contactName ?? null,
    contactPhone: event.contactPhone ?? null,
    eventType: event.eventType,
    title: event.title ?? null,
    status: event.status,
    quotationId: event.quotationId ?? null,
    quotation: quotation ? { id: quotation.id, number: quotation.number, status: quotation.status, revision: quotation.revision, total: Number(quotation.total), validUntil: quotation.validUntil } : null,
    termsId: event.termsId ?? null,
    terms: termsView,
    projectId: event.projectId ?? null,
    saleId: event.saleId ?? null,
    closeKey: event.closeKey ?? null,
    contractTotal: Number(event.contractTotal),
    estimateTotal,
    requoteDue: termsView !== null && event.status !== "closed" && event.status !== "cancelled" && Math.abs(estimateTotal - menuTotal(termsView.lines.map((line) => ({ kind: "extra" as const, qty: line.qty, unitPrice: line.unitPrice })))) > 0.009,
    note: event.note ?? null,
    version: event.version,
    confirmedAt: iso(event.confirmedAt),
    confirmOverrideReason: event.confirmOverrideReason ?? null,
    cancelledAt: iso(event.cancelledAt),
    cancelReason: event.cancelReason ?? null,
    createdBy: event.createdBy ?? null,
    createdAt: event.createdAt.toISOString(),
    updatedAt: event.updatedAt.toISOString(),
    firstDay: live[0]?.serveDate ?? null,
    lastDay: live.length ? live[live.length - 1]!.serveDate : null,
    sessions: sessionViews,
    changes: changes.map((change) => ({ id: change._id, sessionId: change.sessionId ?? null, kind: change.kind, detail: change.detail, reason: change.reason ?? null, actorName: change.actorName ?? null, createdAt: change.createdAt.toISOString() })),
    warnings,
  };
}

/** The event row locked for the caller's transaction (§9.5). 404 when there is none. */
export async function lockEventInTx(tx: Tx, id: string): Promise<CateringEventRow> {
  const eventId = idOrNotFound(id);
  const [row] = await tx.select().from(ctrEvents).where(eq(ctrEvents._id, eventId)).limit(1).for("update");
  if (!row) throw new NotFoundError("Catering event");
  return row;
}

/** The API's read: a reader of catering, at the event's branch. */
export async function eventFor(id: string, actor: CateringActor): Promise<CateringEventView> {
  requireCatering(actor, CATERING_READERS);
  const view = await readEvent(id);
  requireBranch(actor, view.locationId);
  return view;
}

/** Every planned session's guests on each of `days` (all events, all branches the shop has). */
export async function guestsByDay(days: readonly string[], executor: Executor = db): Promise<Map<string, number>> {
  if (days.length === 0) return new Map();
  const rows = await executor
    .select({ day: ctrEventSessions.serveDate, guests: sql<number>`coalesce(sum(coalesce(${ctrEventSessions.guestsGuaranteed}, ${ctrEventSessions.guestsExpected})), 0)::int` })
    .from(ctrEventSessions)
    .innerJoin(ctrEvents, eq(ctrEvents._id, ctrEventSessions.eventId))
    .where(and(inArray(ctrEventSessions.serveDate, [...days]), eq(ctrEventSessions.status, "planned"), ne(ctrEvents.status, "cancelled")))
    .groupBy(ctrEventSessions.serveDate);
  return new Map(rows.map((row) => [row.day, Number(row.guests)]));
}

export interface CateringEventSummary {
  id: string;
  number: string;
  title: string | null;
  eventType: CateringEventType;
  status: CateringEventStatus;
  customerId: string;
  customerName: string;
  customerPhone: string | null;
  locationId: string;
  locationName: string;
  contractTotal: number;
  firstDay: string | null;
  lastDay: string | null;
  sessions: number;
  guests: number;
  createdAt: string;
}

export interface EventListQuery {
  status?: CateringEventStatus | "open" | "any" | null;
  locationId?: string | null;
  customerId?: string | null;
  from?: string | null;
  to?: string | null;
  q?: string | null;
  limit?: number | null;
}

/** The events a person may see, the newest first (a day range: those with a session in it). */
export async function listEvents(query: EventListQuery, actor: CateringActor): Promise<CateringEventSummary[]> {
  requireCatering(actor, CATERING_READERS);
  const where: SQL[] = [];
  if (actor.scope.locationIds !== null) {
    if (actor.scope.locationIds.length === 0) return [];
    where.push(inArray(ctrEvents.locationId, [...actor.scope.locationIds]));
  }
  if (query.locationId) where.push(eq(ctrEvents.locationId, query.locationId.toLowerCase()));
  if (query.customerId) where.push(eq(ctrEvents.customerId, query.customerId.toLowerCase()));
  if (query.status === "open") where.push(inArray(ctrEvents.status, ["inquiry", "quoted", "confirmed", "in_production", "served"]));
  else if (query.status && query.status !== "any") where.push(eq(ctrEvents.status, query.status));
  const q = query.q?.trim();
  if (q) {
    const like = `%${q.replace(/[\\%_]/g, (char) => `\\${char}`)}%`;
    where.push(or(ilike(ctrEvents.number, like), ilike(ctrEvents.title, like), ilike(customers.name, like), ilike(customers.phone, like), ilike(ctrEvents.contactPhone, like))!);
  }
  if (query.from || query.to) {
    const inRange = and(
      sql`${ctrEventSessions.eventId} = ${ctrEvents._id}`,
      ne(ctrEventSessions.status, "cancelled"),
      query.from ? gte(ctrEventSessions.serveDate, query.from) : undefined,
      query.to ? lte(ctrEventSessions.serveDate, query.to) : undefined,
    );
    where.push(sql`exists (select 1 from ${ctrEventSessions} where ${inRange})`);
  }
  const limit = Math.min(Math.max(Math.trunc(Number(query.limit ?? 100)) || 100, 1), 500);
  const rows = await db
    .select({
      event: ctrEvents,
      customerName: customers.name,
      customerPhone: customers.phone,
      locationName: locations.name,
      firstDay: sql<string | null>`(select min(s.serve_date)::text from ctr_event_sessions s where s.event_id = ${ctrEvents._id} and s.status <> 'cancelled')`,
      lastDay: sql<string | null>`(select max(s.serve_date)::text from ctr_event_sessions s where s.event_id = ${ctrEvents._id} and s.status <> 'cancelled')`,
      sessions: sql<number>`(select count(*)::int from ctr_event_sessions s where s.event_id = ${ctrEvents._id} and s.status <> 'cancelled')`,
      guests: sql<number>`(select coalesce(sum(coalesce(s.guests_guaranteed, s.guests_expected)), 0)::int from ctr_event_sessions s where s.event_id = ${ctrEvents._id} and s.status <> 'cancelled')`,
    })
    .from(ctrEvents)
    .leftJoin(customers, eq(customers._id, ctrEvents.customerId))
    .leftJoin(locations, eq(locations._id, ctrEvents.locationId))
    .where(where.length ? and(...where) : undefined)
    .orderBy(desc(ctrEvents.createdAt))
    .limit(limit);
  return rows.map((row) => ({
    id: row.event._id,
    number: row.event.number,
    title: row.event.title ?? null,
    eventType: row.event.eventType,
    status: row.event.status,
    customerId: row.event.customerId,
    customerName: row.customerName ?? "",
    customerPhone: row.customerPhone ?? null,
    locationId: row.event.locationId,
    locationName: row.locationName ?? "",
    contractTotal: Number(row.event.contractTotal),
    firstDay: row.firstDay ?? null,
    lastDay: row.lastDay ?? null,
    sessions: Number(row.sessions),
    guests: Number(row.guests),
    createdAt: row.event.createdAt.toISOString(),
  }));
}

/** The event a quotation was made for, or null (the quotations' accept hook and convert refusal ask). */
export async function eventOfQuotation(quotationId: string, executor: Executor = db): Promise<CateringEventRow | null> {
  const [row] = await executor.select().from(ctrEvents).where(eq(ctrEvents.quotationId, quotationId)).limit(1);
  return row ?? null;
}
