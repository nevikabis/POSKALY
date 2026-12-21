import { and, asc, count, desc, eq, inArray, isNotNull, lt, ne, sql } from "drizzle-orm";
import { getDb } from "@/lib/pg/client";
import {
  customers,
  locations,
  queueCounters,
  queueServices,
  queueTickets,
  type QueueTicketSource,
  type QueueTicketStatus,
} from "@/lib/pg/schema";
import { withTransaction, type Executor } from "@/lib/pg/transaction";
import { assertLocationAccess, type LocationScope } from "@/lib/access/scope";
import { ApiError, ConflictError, NotFoundError, ValidationError } from "@/lib/api/errors";
import { resolveTimeZone } from "@/lib/dates/business-time";
import { channelOf, emitEvents } from "@/lib/port-shims/events";
import { isValidId } from "@/lib/ids";
import { getSettingsLean } from "@/lib/settings/settings-store";
import { readBranchHours } from "@/lib/port-shims/opening-hours";
import { normalizePhoneNumber } from "@/lib/sms/phone";
import { counterViewOf, readQueueSettings, type CounterView, type QueueSettingsView } from "./queue-setup";
import { calledTicketLapsed, estimateWaitMinutes, mayDo, newTicketToken, QUEUE_LIMITS, queueDay, ticketLabel, waitIsLong, type TicketAction } from "./queue-values";

/**
 * CG3 W4-T8 (OPS-D5 to OPS-D7): queue tickets, from the customer's tap to "served".
 *
 * - **Issue** (a kiosk, the phone page or a counter): a number per service and day, `A-042`. The service row is touched
 *   first, so two customers taking a number at once are numbered one after the other (the later one runs again).
 * - **Call** (`callNext`): the counter's current ticket is finished (served), then the oldest waiting ticket of the
 *   counter's services is taken with `FOR UPDATE SKIP LOCKED`: two counters calling together never get the same ticket
 *   (the loser takes the next one, or finds none). A recall repeats the call up to the branch's `maxRecalls`.
 * - **No-show, transfer, leave**: a transferred ticket keeps its number and takes the head of the other service's list.
 * - **The board** is told of a call by `queue.called` on each paired queue board's own `device:` channel.
 * - **Days**: a branch's numbers start again at its reset time; tickets still waiting from an earlier day are closed as
 *   "left" by `closeStaleTickets` (the nightly sweep) and never called.
 * - **An appointment's ticket** (CLN-B, D-942) follows its appointment: started is being seen, completed or billed is served,
 *   cancelled is left, a no-show is a no-show (`moveAppointmentTicket`, in the appointment's transaction), so the standing,
 *   the serial text and Call next count only patients still to be seen.
 * - **Who holds it** (CLN-B, D-942): the desk may name the patient (a customer, or a typed name) when giving a number; an
 *   appointment's ticket names its customer. The console shows the name; the public board shows numbers only.
 */

export const QUEUE_CALLED_EVENT = "queue.called" as const;

export interface TicketView {
  id: string;
  label: string;
  serviceId: string;
  serviceName: string;
  letter: string;
  status: QueueTicketStatus;
  source: QueueTicketSource;
  phoneEnding: string | null;
  issuedAt: string;
  calledAt: string | null;
  waitedMinutes: number;
  recalls: number;
  counterId: string | null;
  counterLabel: string | null;
  transferred: boolean;
  /** CLN-B (D-942): the patient the number was given to (the customer's name, or the name typed at the desk), or null. */
  customerName: string | null;
  customerId: string | null;
}

type TicketRow = typeof queueTickets.$inferSelect;
type ServiceRow = typeof queueServices.$inferSelect;

const minutesBetween = (from: Date, to: Date) => Math.max(0, Math.floor((to.getTime() - from.getTime()) / 60_000));

async function clockOf(settings: Pick<QueueSettingsView, "resetAt">, now: Date): Promise<{ day: string }> {
  const general = (await getSettingsLean()).general;
  return { day: queueDay(now, resolveTimeZone(general?.timezone), settings.resetAt) };
}

async function viewsOf(rows: readonly TicketRow[], now: Date, executor: Executor = getDb()): Promise<TicketView[]> {
  if (rows.length === 0) return [];
  const services = new Map((await executor.select().from(queueServices).where(inArray(queueServices._id, [...new Set(rows.map((row) => row.serviceId))]))).map((row) => [row._id, row]));
  const counterIds = [...new Set(rows.map((row) => row.counterId).filter((id): id is string => Boolean(id)))];
  const counters = new Map((counterIds.length ? await executor.select().from(queueCounters).where(inArray(queueCounters._id, counterIds)) : []).map((row) => [row._id, row]));
  const customerIds = [...new Set(rows.map((row) => row.customerId).filter((id): id is string => Boolean(id)))];
  const holders = new Map((customerIds.length ? await executor.select({ id: customers._id, name: customers.name }).from(customers).where(inArray(customers._id, customerIds)) : []).map((row) => [row.id, row.name]));
  return rows.map((row) => {
    const service = services.get(row.serviceId);
    const counter = row.counterId ? counters.get(row.counterId) : undefined;
    return {
      id: row._id,
      label: row.label,
      serviceId: row.serviceId,
      serviceName: service?.name ?? "",
      letter: service?.letter ?? "",
      status: row.status,
      source: row.source,
      phoneEnding: row.phone ? row.phone.slice(-4) : null,
      issuedAt: row.issuedAt.toISOString(),
      calledAt: row.calledAt ? row.calledAt.toISOString() : null,
      waitedMinutes: minutesBetween(row.issuedAt, row.calledAt ?? now),
      recalls: row.recalls,
      counterId: row.counterId,
      counterLabel: counter?.boardLabel ?? null,
      transferred: row.transferredFromServiceId !== null,
      customerName: (row.customerId ? holders.get(row.customerId) : null) || row.holderName || null,
      customerId: row.customerId ?? null,
    };
  });
}

// ── Public reads ─────────────────────────────────────────────────────────────

export interface IssueServiceView {
  id: string;
  letter: string;
  name: string;
  note: string | null;
  colour: string | null;
  status: "active" | "paused";
  waiting: number;
  estimateMinutes: number;
}

/** What the issue page offers a customer: each live service, how many wait and about how long (OPS-D5). */
export async function issueChoices(locationId: string, now: Date = new Date()): Promise<{ branchName: string; askPhone: boolean; services: IssueServiceView[] }> {
  if (!isValidId(locationId)) throw new NotFoundError("Branch");
  const id = locationId.toLowerCase();
  const [branch] = await getDb().select({ name: locations.name }).from(locations).where(eq(locations._id, id)).limit(1);
  if (!branch) throw new NotFoundError("Branch");
  const settings = await readQueueSettings(id);
  const { day } = await clockOf(settings, now);
  const services = await getDb().select().from(queueServices).where(and(eq(queueServices.locationId, id), ne(queueServices.status, "archived"))).orderBy(asc(queueServices.position), asc(queueServices.letter));
  const waiting = await getDb()
    .select({ serviceId: queueTickets.serviceId, total: count() })
    .from(queueTickets)
    .where(and(eq(queueTickets.locationId, id), eq(queueTickets.businessDate, day), eq(queueTickets.status, "waiting")))
    .groupBy(queueTickets.serviceId);
  const counters = await getDb().select().from(queueCounters).where(and(eq(queueCounters.locationId, id), eq(queueCounters.status, "open")));
  const waitingBy = new Map(waiting.map((row) => [row.serviceId, row.total]));
  return {
    branchName: branch.name,
    askPhone: settings.askPhone,
    services: services.map((service) => {
      const open = counters.filter((counter) => counter.serviceIds.length === 0 || counter.serviceIds.includes(service._id)).length;
      const ahead = waitingBy.get(service._id) ?? 0;
      return {
        id: service._id,
        letter: service.letter,
        name: service.name,
        note: service.note,
        colour: service.colour,
        status: service.status === "paused" ? "paused" : "active",
        waiting: ahead,
        estimateMinutes: estimateWaitMinutes(ahead, service.avgMinutes, open),
      };
    }),
  };
}

export interface PublicTicketView {
  token: string;
  label: string;
  serviceName: string;
  status: QueueTicketStatus;
  ahead: number;
  estimateMinutes: number;
  counterLabel: string | null;
  branchName: string;
}

async function aheadOf(row: TicketRow, executor: Executor = getDb()): Promise<number> {
  if (row.status !== "waiting") return 0;
  const [result] = await executor
    .select({ total: count() })
    .from(queueTickets)
    .where(and(eq(queueTickets.serviceId, row.serviceId), eq(queueTickets.businessDate, row.businessDate), eq(queueTickets.status, "waiting"), lt(queueTickets.queuedAt, row.queuedAt)));
  return result?.total ?? 0;
}

async function publicViewOf(row: TicketRow): Promise<PublicTicketView> {
  const [service] = await getDb().select().from(queueServices).where(eq(queueServices._id, row.serviceId)).limit(1);
  const [branch] = await getDb().select({ name: locations.name }).from(locations).where(eq(locations._id, row.locationId)).limit(1);
  const [counter] = row.counterId ? await getDb().select().from(queueCounters).where(eq(queueCounters._id, row.counterId)).limit(1) : [];
  const ahead = await aheadOf(row);
  const open = await getDb().select({ id: queueCounters._id }).from(queueCounters).where(and(eq(queueCounters.locationId, row.locationId), eq(queueCounters.status, "open")));
  return {
    token: row.publicToken,
    label: row.label,
    serviceName: service?.name ?? "",
    status: row.status,
    ahead,
    estimateMinutes: estimateWaitMinutes(ahead + (row.status === "waiting" ? 1 : 0), service?.avgMinutes ?? 5, open.length),
    counterLabel: row.status === "called" || row.status === "serving" ? (counter?.boardLabel ?? null) : null,
    branchName: branch?.name ?? "",
  };
}

const TOKEN_PATTERN = /^[A-Za-z0-9_-]{16,40}$/;

/** A customer's own ticket, by the secret in its link: where it stands now. */
export async function readPublicTicket(token: string): Promise<PublicTicketView> {
  if (!TOKEN_PATTERN.test(String(token))) throw new NotFoundError("Ticket");
  const [row] = await getDb().select().from(queueTickets).where(eq(queueTickets.publicToken, token)).limit(1);
  if (!row) throw new NotFoundError("Ticket");
  return publicViewOf(row);
}

/** "Leave the queue": a waiting ticket is closed as left (a called one is the counter's to close). */
export async function leaveTicket(token: string, now: Date = new Date()): Promise<PublicTicketView> {
  if (!TOKEN_PATTERN.test(String(token))) throw new NotFoundError("Ticket");
  const [row] = await getDb()
    .update(queueTickets)
    .set({ status: "left", closedAt: now, updatedAt: now })
    .where(and(eq(queueTickets.publicToken, token), eq(queueTickets.status, "waiting")))
    .returning();
  if (row) return publicViewOf(row);
  const [current] = await getDb().select().from(queueTickets).where(eq(queueTickets.publicToken, token)).limit(1);
  if (!current) throw new NotFoundError("Ticket");
  if (current.status === "left") return publicViewOf(current);
  throw new ConflictError("This ticket was already called");
}

// ── Issue ────────────────────────────────────────────────────────────────────

export interface IssuedTicket {
  token: string;
  ticket: PublicTicketView;
  /** What a kiosk prints (OPS-D8): the header, number, service, branch and footer. */
  print: { header: string; footer: string; label: string; serviceName: string; branchName: string; issuedAt: string; print: boolean };
  /** CLN-B (D-942): the patient the desk named, or null (never on the public side, which names nobody). */
  customerName?: string | null;
}

/** A phone number as a ticket keeps it (E.164), or null when none was given; a 400 for one that is not a number. */
export async function ticketPhoneOf(value: string | null | undefined, options: { lenient?: boolean } = {}): Promise<string | null> {
  if (!value || !String(value).trim()) return null;
  const general = (await getSettingsLean()).general as { defaultCountry?: unknown } | undefined;
  const normalized = normalizePhoneNumber(value, { defaultCountry: general?.defaultCountry });
  if (!normalized && !options.lenient) throw new ValidationError({ phone: ["That is not a phone number"] });
  return normalized || null;
}

/** BT T2 Clinic (D-755): the queue's day at a branch now (its reset time applied), read before a ticket's transaction. */
export async function queueDayAt(locationId: string, now: Date): Promise<string> {
  return (await clockOf(await readQueueSettings(locationId), now)).day;
}

/**
 * Takes the next number of a service on the queue's `day` in the caller's transaction (BT T2 Clinic, D-755: an
 * appointment's check-in issues a doctor's serial with it). Touching the service row serialises numbering: a second
 * customer waits, then runs again on a fresh snapshot; nothing else is read before it, so the lock is held briefly.
 */
export async function insertTicketIn(
  tx: Executor,
  input: { locationId: string; serviceId: string; day: string; phone: string | null; source: QueueTicketSource; appointmentId?: string | null; customerId?: string | null; holderName?: string | null },
  now: Date,
): Promise<{ row: TicketRow; service: ServiceRow }> {
  const day = input.day;
  const [service] = await tx.update(queueServices).set({ updatedAt: now }).where(and(eq(queueServices._id, input.serviceId), eq(queueServices.locationId, input.locationId))).returning();
  if (!service || service.status === "archived") throw new NotFoundError("Service");
  if (service.status === "paused") throw new ApiError("This service is not available now", 409, "QUEUE_SERVICE_PAUSED");
  const [last] = await tx.select({ seq: sql<number>`coalesce(max(${queueTickets.seq}), 0)`.mapWith(Number) }).from(queueTickets).where(and(eq(queueTickets.serviceId, service._id), eq(queueTickets.businessDate, day)));
  const seq = (last?.seq ?? 0) + 1;
  if (seq > QUEUE_LIMITS.maxSeq) throw new ConflictError("No more numbers today for this service");
  const [inserted] = await tx
    .insert(queueTickets)
    .values({
      locationId: input.locationId,
      serviceId: service._id,
      businessDate: day,
      seq,
      label: ticketLabel(service.letter, seq),
      source: input.source,
      phone: input.phone,
      publicToken: newTicketToken(),
      issuedAt: now,
      queuedAt: now,
      appointmentId: input.appointmentId ?? null,
      customerId: input.customerId ?? null,
      holderName: input.customerId ? null : (input.holderName ?? null),
    })
    .returning();
  return { row: inserted!, service };
}

/**
 * CLN-B (D-942): who the desk gives a number to: a customer (their phone is the ticket's when none was typed) or a typed
 * name; both optional. A customer id that is not one is a 400.
 */
export async function ticketHolderOf(input: { customerId?: string | null; name?: string | null }): Promise<{ customerId: string | null; holderName: string | null; phone: string | null }> {
  const name = typeof input.name === "string" && input.name.trim() ? input.name.trim().slice(0, 120) : null;
  if (!input.customerId) return { customerId: null, holderName: name, phone: null };
  if (!isValidId(input.customerId)) throw new ValidationError({ customerId: ["Choose a customer"] });
  const [customer] = await getDb().select({ id: customers._id, phone: customers.phone }).from(customers).where(eq(customers._id, input.customerId.toLowerCase())).limit(1);
  if (!customer) throw new ValidationError({ customerId: ["Choose a customer"] });
  return { customerId: customer.id, holderName: null, phone: customer.phone ?? null };
}

export async function issueTicket(input: { locationId: string; serviceId: string; phone?: string | null; source: QueueTicketSource; customerId?: string | null; name?: string | null }, now: Date = new Date()): Promise<IssuedTicket> {
  if (!isValidId(input.locationId) || !isValidId(input.serviceId)) throw new NotFoundError("Service");
  const locationId = input.locationId.toLowerCase();
  const settings = await readQueueSettings(locationId);
  const { day } = await clockOf(settings, now);
  const holder = await ticketHolderOf({ customerId: input.customerId, name: input.name });
  // A typed number wins; a picked customer's own phone otherwise (kept only when it reads as a number).
  const phone = (await ticketPhoneOf(input.phone)) ?? (await ticketPhoneOf(holder.phone, { lenient: true }));
  const { row, service } = await withTransaction("queue.ticket.issue", (tx) => insertTicketIn(tx, { locationId, serviceId: input.serviceId.toLowerCase(), day, phone, source: input.source, customerId: holder.customerId, holderName: holder.holderName }, now));
  // BT T2 Clinic (D-755): a doctor's serial texts the patient their number and the one being seen now.
  if (service.employeeId && row.phone) void textSerialIssued(row, service.name);
  const ticket = await publicViewOf(row);
  const [branch] = await getDb().select({ name: locations.name }).from(locations).where(eq(locations._id, locationId)).limit(1);
  return {
    token: row.publicToken,
    ticket,
    print: { header: settings.ticketHeader, footer: settings.ticketFooter, label: row.label, serviceName: ticket.serviceName, branchName: branch?.name ?? "", issuedAt: now.toISOString(), print: settings.printTickets },
    ...(holder.customerId || holder.holderName ? { customerName: (await viewsOf([row], now))[0]?.customerName ?? null } : {}),
  };
}

// ── Counters and calling ─────────────────────────────────────────────────────

async function counterIn(scope: LocationScope, counterId: string, executor: Executor = getDb()) {
  if (!isValidId(counterId)) throw new NotFoundError("Counter");
  const [counter] = await executor.select().from(queueCounters).where(eq(queueCounters._id, counterId.toLowerCase())).limit(1);
  if (!counter || counter.status === "archived") throw new NotFoundError("Counter");
  assertLocationAccess(scope, counter.locationId);
  return counter;
}

export async function setCounterOpen(scope: LocationScope, counterId: string, open: boolean, staffId: string | null, now: Date = new Date()): Promise<CounterView> {
  const counter = await counterIn(scope, counterId);
  const [row] = await getDb()
    .update(queueCounters)
    .set({ status: open ? "open" : "closed", staffId: open ? staffId : null, updatedAt: now })
    .where(eq(queueCounters._id, counter._id))
    .returning();
  return counterViewOf(row!);
}

/** The paired queue boards of a branch: displays whose "Shows" is the queue board. */
async function boardsAt(_tx: Executor, _locationId: string): Promise<string[]> {
  // BT port: Posify's queue board is a signed-in browser that polls (no paired display devices, no event push).
  return [];
}

async function announce(tx: Executor, ticket: TicketRow, counter: { boardLabel: string; name: string }, again: boolean): Promise<void> {
  const boards = await boardsAt(tx, ticket.locationId);
  await emitEvents(
    tx,
    boards.map((id) => ({ channel: channelOf("device", id), type: QUEUE_CALLED_EVENT, id: ticket._id, data: { label: ticket.label, counter: counter.boardLabel, again } })),
  );
}

export interface CallResult {
  /** The ticket now called; null when nobody is waiting for the counter's services. */
  called: TicketView | null;
  /** The ticket finished by this call. */
  served: TicketView | null;
}

/**
 * Call next at a counter: finish its current ticket, then take the oldest waiting ticket of its services. The take is
 * `FOR UPDATE SKIP LOCKED`, so two counters calling at once get two different tickets.
 */
export async function callNext(scope: LocationScope, counterId: string, staffId: string | null, now: Date = new Date()): Promise<CallResult> {
  const result = await withTransaction("queue.call", async (tx) => {
    const counter = await counterIn(scope, counterId, tx);
    if (counter.status !== "open") throw new ApiError("Open the counter first", 409, "QUEUE_COUNTER_CLOSED");
    const settings = await readQueueSettings(counter.locationId);
    const { day } = await clockOf(settings, now);
    const finished = await tx
      .update(queueTickets)
      .set({ status: "served", servedAt: now, closedAt: now, updatedAt: now })
      .where(and(eq(queueTickets.counterId, counter._id), inArray(queueTickets.status, ["called", "serving"])))
      .returning();
    const services = counter.serviceIds.length > 0 ? counter.serviceIds : (await tx.select({ id: queueServices._id }).from(queueServices).where(and(eq(queueServices.locationId, counter.locationId), ne(queueServices.status, "archived")))).map((row) => row.id);
    let called: TicketRow | null = null;
    if (services.length > 0) {
      const [candidate] = await tx
        .select({ id: queueTickets._id })
        .from(queueTickets)
        .where(and(eq(queueTickets.locationId, counter.locationId), eq(queueTickets.businessDate, day), eq(queueTickets.status, "waiting"), inArray(queueTickets.serviceId, services)))
        .orderBy(asc(queueTickets.queuedAt), asc(queueTickets._id))
        .limit(1)
        .for("update", { skipLocked: true });
      if (candidate) {
        const [taken] = await tx
          .update(queueTickets)
          .set({ status: "called", counterId: counter._id, calledBy: staffId, calledAt: now, recalls: 0, updatedAt: now })
          .where(and(eq(queueTickets._id, candidate.id), eq(queueTickets.status, "waiting")))
          .returning();
        called = taken ?? null;
      }
    }
    if (staffId && counter.staffId !== staffId) await tx.update(queueCounters).set({ staffId, updatedAt: now }).where(eq(queueCounters._id, counter._id));
    if (called) await announce(tx, called, counter, false);
    return { counter, finished, called, phone: called?.phone ?? null };
  });
  if (result.called && result.phone) void textCalled(result.called, result.counter.name);
  return { called: result.called ? (await viewsOf([result.called], now))[0]! : null, served: result.finished[0] ? (await viewsOf([result.finished[0]], now))[0]! : null };
}

async function ticketIn(scope: LocationScope, ticketId: string, executor: Executor = getDb()): Promise<TicketRow> {
  if (!isValidId(ticketId)) throw new NotFoundError("Ticket");
  const [row] = await executor.select().from(queueTickets).where(eq(queueTickets._id, ticketId.toLowerCase())).limit(1).for("update");
  if (!row) throw new NotFoundError("Ticket");
  assertLocationAccess(scope, row.locationId);
  return row;
}

function refuse(action: TicketAction, row: TicketRow): never {
  throw new ApiError(`A ticket that is ${row.status.replace("_", " ")} cannot be ${action.replace("_", "-")}`, 409, "QUEUE_TICKET_STATE");
}

/** Repeats the call at the counter that called it, up to the branch's limit. */
export async function recallTicket(scope: LocationScope, ticketId: string, now: Date = new Date()): Promise<TicketView> {
  const done = await withTransaction("queue.recall", async (tx) => {
    const row = await ticketIn(scope, ticketId, tx);
    if (!mayDo("recall", row.status) || !row.counterId) refuse("recall", row);
    const settings = await readQueueSettings(row.locationId);
    if (row.recalls >= settings.maxRecalls) throw new ApiError(`This ticket was already called again ${settings.maxRecalls} times`, 409, "QUEUE_RECALL_LIMIT");
    const [updated] = await tx.update(queueTickets).set({ recalls: row.recalls + 1, calledAt: now, updatedAt: now }).where(eq(queueTickets._id, row._id)).returning();
    const [counter] = await tx.select().from(queueCounters).where(eq(queueCounters._id, row.counterId)).limit(1);
    await announce(tx, updated!, counter ?? { boardLabel: "", name: "" }, true);
    return { updated: updated!, counter };
  });
  if (done.updated.phone) void textCalled(done.updated, done.counter?.name ?? "");
  return (await viewsOf([done.updated], now))[0]!;
}

export async function noShowTicket(scope: LocationScope, ticketId: string, now: Date = new Date()): Promise<TicketView> {
  const row = await withTransaction("queue.no-show", async (tx) => {
    const current = await ticketIn(scope, ticketId, tx);
    if (!mayDo("no_show", current.status)) refuse("no_show", current);
    const [updated] = await tx.update(queueTickets).set({ status: "no_show", closedAt: now, updatedAt: now }).where(eq(queueTickets._id, current._id)).returning();
    return updated!;
  });
  return (await viewsOf([row], now))[0]!;
}

/** Moves a ticket to another service of the branch: same number, head of that list, waiting again. */
export async function transferTicket(scope: LocationScope, ticketId: string, serviceId: string, now: Date = new Date()): Promise<TicketView> {
  if (!isValidId(serviceId)) throw new NotFoundError("Service");
  const row = await withTransaction("queue.transfer", async (tx) => {
    const current = await ticketIn(scope, ticketId, tx);
    if (!mayDo("transfer", current.status)) refuse("transfer", current);
    const [target] = await tx.select().from(queueServices).where(and(eq(queueServices._id, serviceId.toLowerCase()), eq(queueServices.locationId, current.locationId))).limit(1);
    if (!target || target.status === "archived") throw new NotFoundError("Service");
    if (target._id === current.serviceId) throw new ValidationError({ serviceId: ["Choose another service"] });
    const [head] = await tx
      .select({ first: sql<Date | null>`min(${queueTickets.queuedAt})` })
      .from(queueTickets)
      .where(and(eq(queueTickets.serviceId, target._id), eq(queueTickets.businessDate, current.businessDate), eq(queueTickets.status, "waiting")));
    const first = head?.first ? new Date(head.first) : null;
    const queuedAt = first ? new Date(first.getTime() - 1) : now;
    const [updated] = await tx
      .update(queueTickets)
      .set({ serviceId: target._id, status: "waiting", counterId: null, calledAt: null, recalls: 0, queuedAt, transferredFromServiceId: current.serviceId, updatedAt: now })
      .where(eq(queueTickets._id, current._id))
      .returning();
    return updated!;
  });
  return (await viewsOf([row], now))[0]!;
}

/** A called ticket nobody came for, past the branch's minutes: marked no-show (the sweep; a counter's own button is `noShowTicket`). */
export async function expireCalledTickets(locationId: string, now: Date = new Date()): Promise<number> {
  const settings = await readQueueSettings(locationId);
  const rows = await getDb().select().from(queueTickets).where(and(eq(queueTickets.locationId, locationId), eq(queueTickets.status, "called")));
  const lapsed = rows.filter((row) => row.calledAt && calledTicketLapsed(row.calledAt, settings.noShowMinutes, now));
  if (lapsed.length === 0) return 0;
  const done = await getDb()
    .update(queueTickets)
    .set({ status: "no_show", closedAt: now, updatedAt: now })
    .where(and(inArray(queueTickets._id, lapsed.map((row) => row._id)), eq(queueTickets.status, "called")))
    .returning({ id: queueTickets._id });
  return done.length;
}

/** Tickets of an earlier queue day still waiting or called: closed as left (the nightly sweep, per branch). */
export async function closeStaleTickets(locationId: string, now: Date = new Date()): Promise<number> {
  const settings = await readQueueSettings(locationId);
  const { day } = await clockOf(settings, now);
  const done = await getDb()
    .update(queueTickets)
    .set({ status: "left", closedAt: now, updatedAt: now })
    .where(and(eq(queueTickets.locationId, locationId), lt(queueTickets.businessDate, day), inArray(queueTickets.status, ["waiting", "called", "serving"])))
    .returning({ id: queueTickets._id });
  return done.length;
}

// ── The counter console and the board ────────────────────────────────────────

export interface ConsoleView {
  counter: CounterView;
  current: TicketView | null;
  byService: Array<{ serviceId: string; letter: string; name: string; waiting: number; longestWaitMinutes: number; long: boolean }>;
  next: TicketView[];
  stats: { servedToday: number; averageWaitMinutes: number };
}

export async function readConsole(scope: LocationScope, counterId: string, now: Date = new Date()): Promise<ConsoleView> {
  const counter = await counterIn(scope, counterId);
  const settings = await readQueueSettings(counter.locationId);
  const { day } = await clockOf(settings, now);
  const services = (await getDb().select().from(queueServices).where(and(eq(queueServices.locationId, counter.locationId), ne(queueServices.status, "archived")))).filter(
    (service) => counter.serviceIds.length === 0 || counter.serviceIds.includes(service._id),
  );
  const ids = services.map((service) => service._id);
  const waiting = ids.length
    ? await getDb()
        .select()
        .from(queueTickets)
        .where(and(eq(queueTickets.locationId, counter.locationId), eq(queueTickets.businessDate, day), eq(queueTickets.status, "waiting"), inArray(queueTickets.serviceId, ids)))
        .orderBy(asc(queueTickets.queuedAt), asc(queueTickets._id))
    : [];
  const [current] = await getDb().select().from(queueTickets).where(and(eq(queueTickets.counterId, counter._id), inArray(queueTickets.status, ["called", "serving"]))).orderBy(desc(queueTickets.calledAt)).limit(1);
  const [served] = await getDb()
    .select({ total: count(), wait: sql<number | null>`avg(extract(epoch from (${queueTickets.calledAt} - ${queueTickets.issuedAt})) / 60)`.mapWith((value) => (value === null ? null : Number(value))) })
    .from(queueTickets)
    .where(and(eq(queueTickets.locationId, counter.locationId), eq(queueTickets.businessDate, day), eq(queueTickets.status, "served")));
  return {
    counter: counterViewOf(counter),
    current: current ? (await viewsOf([current], now))[0]! : null,
    byService: services.map((service) => {
      const own = waiting.filter((ticket) => ticket.serviceId === service._id);
      const longest = own[0] ? minutesBetween(own[0].issuedAt, now) : 0;
      return { serviceId: service._id, letter: service.letter, name: service.name, waiting: own.length, longestWaitMinutes: longest, long: waitIsLong(longest, service.avgMinutes) };
    }),
    next: await viewsOf(waiting.slice(0, QUEUE_LIMITS.consoleNext), now),
    stats: { servedToday: served?.total ?? 0, averageWaitMinutes: Math.round(served?.wait ?? 0) },
  };
}

export interface BoardRead {
  branchName: string;
  nowServing: Array<{ label: string; counter: string; calledAt: string; again: boolean }>;
  next: string[];
  speakNumbers: boolean;
  voiceLanguage: string | null;
  /** True when no counter is open and nobody waits: the board shows "The queue is closed." */
  closed: boolean;
}

export async function readBoard(locationId: string, now: Date = new Date()): Promise<BoardRead> {
  const settings = await readQueueSettings(locationId);
  const { day } = await clockOf(settings, now);
  const [branch] = await getDb().select({ name: locations.name }).from(locations).where(eq(locations._id, locationId)).limit(1);
  const called = await getDb()
    .select()
    .from(queueTickets)
    .where(and(eq(queueTickets.locationId, locationId), eq(queueTickets.businessDate, day), inArray(queueTickets.status, ["called", "serving"])))
    .orderBy(desc(queueTickets.calledAt))
    .limit(QUEUE_LIMITS.boardNowServing);
  const waiting = await getDb()
    .select({ label: queueTickets.label })
    .from(queueTickets)
    .where(and(eq(queueTickets.locationId, locationId), eq(queueTickets.businessDate, day), eq(queueTickets.status, "waiting")))
    .orderBy(asc(queueTickets.queuedAt), asc(queueTickets._id))
    .limit(QUEUE_LIMITS.boardNext);
  const counters = new Map((await getDb().select().from(queueCounters).where(eq(queueCounters.locationId, locationId))).map((row) => [row._id, row]));
  const open = [...counters.values()].some((counter) => counter.status === "open");
  // CG3 W4-T7 (OPS-T7, W4-J2): outside the branch's opening hours the board reads closed once nobody waits (no hours set: counters and tickets only).
  const hours = await readBranchHours(locationId, { now });
  const closedByHours = hours.now ? !hours.now.open : false;
  return {
    branchName: branch?.name ?? "",
    nowServing: called.map((ticket) => ({ label: ticket.label, counter: counters.get(ticket.counterId ?? "")?.boardLabel ?? "", calledAt: (ticket.calledAt ?? ticket.issuedAt).toISOString(), again: ticket.recalls > 0 })),
    next: waiting.map((row) => row.label),
    speakNumbers: settings.speakNumbers,
    voiceLanguage: settings.voiceLanguage,
    closed: (!open || closedByHours) && waiting.length === 0 && called.length === 0,
  };
}

/** BT T2 Clinic (D-755): the number now being seen at a service today (the last one called), or null. */
export async function nowServingOf(serviceId: string, businessDate: string, executor: Executor = getDb()): Promise<string | null> {
  const [row] = await executor
    .select({ label: queueTickets.label })
    .from(queueTickets)
    // CLN-B (D-942): only a ticket that was called; one closed without a call (a no-show of a patient never called) is not "now serving".
    .where(and(eq(queueTickets.serviceId, serviceId), eq(queueTickets.businessDate, businessDate), inArray(queueTickets.status, ["called", "serving", "served", "no_show"]), isNotNull(queueTickets.calledAt)))
    .orderBy(desc(queueTickets.calledAt), desc(queueTickets.seq))
    .limit(1);
  return row?.label ?? null;
}

/** BT T2 Clinic (D-755): where a ticket stands for its patient: the number being seen now and how many wait before it. */
export async function ticketStanding(ticket: TicketRow, executor: Executor = getDb()): Promise<{ nowServing: string | null; ahead: number }> {
  const [nowServing, ahead] = await Promise.all([nowServingOf(ticket.serviceId, ticket.businessDate, executor), aheadOf(ticket, executor)]);
  return { nowServing, ahead };
}

/**
 * CLN-B (D-942): how an appointment's step moves its ticket. `start`: the patient is being seen (a waiting or called ticket
 * becomes serving, at the counter of its service when there is one); `done` (completed, or billed at the till): served;
 * `cancelled`: left; `no_show`: no-show. A ticket already closed is left as it is.
 */
export type AppointmentTicketStep = "start" | "done" | "cancelled" | "no_show";

/** Pure: the ticket's next status for an appointment's step, or null when the step leaves it as it is. */
export function appointmentTicketStatus(step: AppointmentTicketStep, status: QueueTicketStatus): QueueTicketStatus | null {
  if (status !== "waiting" && status !== "called" && status !== "serving") return null;
  if (step === "start") return status === "serving" ? null : "serving";
  if (step === "done") return "served";
  if (step === "cancelled") return "left";
  return status === "serving" ? null : "no_show";
}

/**
 * CLN-B (D-942): moves the ticket an appointment's check-in issued, in the appointment's own transaction (so the standing,
 * the serial text and Call next count only patients still to be seen). Answers the ticket as written, or null when the
 * appointment has none or it stays as it was.
 */
export async function moveAppointmentTicket(tx: Executor, appointmentId: string, step: AppointmentTicketStep, now: Date): Promise<TicketRow | null> {
  const [ticket] = await tx
    .select()
    .from(queueTickets)
    .where(and(eq(queueTickets.appointmentId, appointmentId), inArray(queueTickets.status, ["waiting", "called", "serving"])))
    .limit(1)
    .for("update");
  if (!ticket) return null;
  const to = appointmentTicketStatus(step, ticket.status);
  if (!to) return null;
  const set: Partial<typeof queueTickets.$inferInsert> = { status: to, updatedAt: now };
  if (to === "serving") {
    set.calledAt = ticket.calledAt ?? now;
    if (!ticket.counterId) {
      // The counter that serves the doctor's serial (an open one first): the console shows the patient as its current one.
      const counters = await tx.select({ id: queueCounters._id, status: queueCounters.status }).from(queueCounters).where(and(eq(queueCounters.locationId, ticket.locationId), ne(queueCounters.status, "archived"), sql`${ticket.serviceId} = any(${queueCounters.serviceIds})`));
      set.counterId = (counters.find((row) => row.status === "open") ?? counters[0])?.id ?? null;
    }
  } else if (to === "served") {
    set.calledAt = ticket.calledAt ?? now;
    set.servedAt = now;
    set.closedAt = now;
  } else {
    set.closedAt = now;
  }
  const [written] = await tx.update(queueTickets).set(set).where(eq(queueTickets._id, ticket._id)).returning();
  return written ?? null;
}

/** BT T2 Clinic (D-755): the text of a doctor's serial: the patient's number, the one being seen and how many wait before. */
export function serialIssuedText(input: { label: string; serviceName: string; store: string; nowServing: string | null; ahead: number }): string {
  const serving = input.nowServing ? `Now serving ${input.nowServing}` : "No one called yet";
  return `${input.label}: your serial for ${input.serviceName} at ${input.store}. ${serving}, ${input.ahead} ahead of you.`;
}

/** A text when a doctor's serial is issued (after commit; a failure is logged, never raised). */
export async function textSerialIssued(ticket: TicketRow, serviceName: string): Promise<void> {
  try {
    if (!ticket.phone) return;
    const { sendSms } = await import("@/lib/sms/sms");
    const settings = await getSettingsLean();
    const store = String(settings.general?.storeName || "").trim() || "the clinic";
    const { nowServing, ahead } = await ticketStanding(ticket);
    await sendSms({
      to: ticket.phone,
      body: serialIssuedText({ label: ticket.label, serviceName, store, nowServing, ahead }),
      category: "queue-issued",
      dedupeKey: `queue-issued:${ticket._id}`,
      maxAttempts: 2,
      settings,
    });
  } catch (error) {
    console.warn("A queue text could not be sent:", error instanceof Error ? error.message : error);
  }
}

/** A text when the ticket is called (after commit; a failure is logged, never raised). */
async function textCalled(ticket: TicketRow, counterName: string): Promise<void> {
  try {
    if (!ticket.phone) return;
    const { sendSms } = await import("@/lib/sms/sms");
    const settings = await getSettingsLean();
    const store = String(settings.general?.storeName || "").trim() || "the shop";
    await sendSms({
      to: ticket.phone,
      body: `${ticket.label}: it is your turn at ${store}. Please go to ${counterName || "the counter"}.`,
      category: "queue-called",
      dedupeKey: `queue-called:${ticket._id}:${ticket.recalls}`,
      maxAttempts: 2,
      settings,
    });
  } catch (error) {
    console.warn("A queue text could not be sent:", error instanceof Error ? error.message : error);
  }
}
