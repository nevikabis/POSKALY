import { and, asc, desc, eq, gt, gte, inArray, lt, or, sql, type SQL } from "drizzle-orm";
import { getDb } from "@/lib/pg/client";
import {
  APPOINTMENT_HOLDING_STATUSES,
  MAX_SERIES_LENGTH,
  appointmentItems,
  appointmentRecurrences,
  appointments,
  customers,
  products,
  type AppointmentRow,
  type AppointmentSource,
  type AppointmentStatus,
  type RecurrenceFrequency,
  type VisitKind,
} from "@/lib/pg/schema";
import { withTransaction, type Tx } from "@/lib/pg/transaction";
import { AuthorizationError, ConflictError, NotFoundError, ValidationError } from "@/lib/api/errors";
import { escapeLike } from "@/lib/catalog/db-helpers";
import type { ConsultationFees } from "@/lib/clinic/consultation-fee";
import { decideFor } from "@/lib/clinic/consultation-pricing";
import { consultationFeesOf } from "@/lib/clinic/doctor-profiles";
import { issueDoctorSerial, textDoctorSerial, type DoctorSerialIssued } from "@/lib/clinic/doctor-serial";
import { moveAppointmentTicket } from "@/lib/queue/queue-tickets";
import { upsertCustomer, findCustomerForSale } from "@/lib/customers/customers";
import { newId, isValidId } from "@/lib/ids";
import { hasPermission } from "@/lib/access/permissions";
import {
  APPOINTMENT_KEYS,
  assertAppointmentBranch,
  assertAppointmentsOnPlan,
  assertId,
  employeeNames,
  employeeOfUser,
  mayManageAppointments,
  maySeeAllAppointments,
  requireAppointmentKey,
  staffIdOrNull,
  type AppointmentActor,
} from "./appointment-actor";
import { auditAppointment } from "./appointment-audit";
import { appointmentZone, readAppointmentSettings } from "./appointment-config";
import { applyPolicyToDeposit, cancelDepositLink, createDepositLink, depositsPossible, refundRemainingDeposit, type DepositLink } from "./appointment-deposits";
import { chargeAppointmentFee } from "./appointment-fees";
import { queueAppointmentMessage } from "./appointment-queue";
import {
  busyWindow,
  cancellationDecision,
  depositAmountOf,
  HOUR_MS,
  MINUTE_MS,
  noShowDecision,
  seriesStarts,
  type PolicyDecision,
} from "./appointment-rules";
import {
  emitAppointmentEvent,
  guardTimes,
  lockAppointment,
  newManageToken,
  prepareAppointmentNumbers,
  readAppointment,
  readAppointments,
  takeAppointmentNumber,
  violatesIndex,
  type AppointmentView,
} from "./appointment-store";
import { appointmentText, formatTime } from "./appointment-text";
import { notifyFreedTime } from "./freed-hook";
import { assertNotHeld, markOfferBooked, offerByToken } from "./waitlist";
import { bookablePeople, busyItemsIn, candidateResources, checkPlanItem, pickResources, readServicePlan, serviceFor, type Bookable, type PlanItem, type PlanProblem, type ServicePlan } from "./slots";

/**
 * CG3 W3-T3 (G8.1, G8.2, G8.5; design/SV.md flows F1, F3, F4, F6, F7): the one writer of `appointments` and
 * `appointment_items`. Every write is one transaction at REPEATABLE READ with retry (`withTransaction`): it first raises the
 * guard rows of the people and resources it touches (./appointment-store.ts `guardTimes`), then checks the plan
 * (./slots.ts `checkPlanItem`: working hours, the person's other appointments and buffers, the resource's capacity and
 * blocked times) and writes; the number (A-1042) is taken inside it; the event (`appointment.created|updated|cancelled`) and
 * the customer's message (a job) are queued in it; the deposit's pay link is made after it committed.
 *
 * Who: `appointments.book` creates, moves, cancels, checks in and starts; `appointments.manage` also acts on other
 * people's appointments and marks a no-show. A person with `book` alone works their own column: an appointment none of whose
 * items is theirs is not found.
 */

const REQUEST_KEY = /^[A-Za-z0-9:_.-]{8,64}$/;
const MAX_ITEMS = 8;
const NOTE_MAX = 1000;
const PAST_GRACE_HOURS = 24;
const LIVE: AppointmentStatus[] = [...APPOINTMENT_HOLDING_STATUSES];

export interface ItemInput {
  productId: string;
  /** None: anyone available (the first who is free). */
  employeeId?: string | null;
  /** None: automatic when the service needs one. */
  resourceId?: string | null;
  /** BT T2 Clinic (D-755): a report-only visit of a doctor's consultation (the report fee, within its days). */
  visitKind?: "report" | null;
}

export interface RepeatInput {
  frequency: RecurrenceFrequency;
  /** Ends after this many appointments (at most 52), or on a day. */
  count?: number | null;
  until?: string | null;
  /** Some dates are not free: book the rest (else the whole series is refused naming them). */
  bookRest?: boolean;
}

export interface CreateAppointmentInput {
  locationId: string;
  customerId?: string | null;
  newCustomer?: { name: string; phone?: string | null; email?: string | null } | null;
  items: ItemInput[];
  startsAt: Date | string;
  note?: string | null;
  staffNote?: string | null;
  repeat?: RepeatInput | null;
  /** Staff: send a deposit link now (the amount: the policy's unless given). */
  sendDepositLink?: boolean;
  depositAmount?: number | null;
  source?: AppointmentSource;
  /** A waiting-list offer's token: books the time held for the customer (the notice rule does not apply, the hold is theirs). */
  offerToken?: string | null;
  idempotencyKey: string;
}

export interface SkippedDate {
  startsAt: Date;
  reason: string;
}

export interface CreateAppointmentResult {
  appointments: AppointmentView[];
  skipped: SkippedDate[];
  depositLink: DepositLink | null;
  /** Why the deposit link could not be made (PayMate off, …); the appointment stands with its deposit due. */
  depositError: string | null;
  replayed: boolean;
}

// ── Who sees what ───────────────────────────────────────────────────────────────────────────────

/**
 * CLN-A (D-941): `see` is what the person may read (every appointment of their branches with a read-all key,
 * appointment-actor.ts), `act` what they may change (every one only with `appointments.manage`); otherwise their own column.
 */
type Reach = "see" | "act";

const reachesAll = (actor: AppointmentActor, reach: Reach) => (reach === "see" ? maySeeAllAppointments(actor) : mayManageAppointments(actor));

async function ownEmployee(actor: AppointmentActor, reach: Reach): Promise<string | null> {
  return actor.kind === "member" && !reachesAll(actor, reach) ? employeeOfUser(actor.userId) : null;
}

function mayTouch(actor: AppointmentActor, view: AppointmentView, own: string | null, reach: Reach): boolean {
  if (actor.kind !== "member") return true;
  if (!reachesAll(actor, reach) && !view.items.some((item) => item.employeeId === own && own !== null)) return false;
  return actor.scope.locationIds === null || actor.scope.locationIds.includes(view.locationId);
}

/** One appointment the person may see, else 404. */
export async function getAppointment(actor: AppointmentActor, id: string): Promise<AppointmentView> {
  await assertAppointmentsOnPlan();
  requireAppointmentKey(actor, APPOINTMENT_KEYS.view, "You cannot see appointments");
  const view = await readAppointment(assertId(id, "id"));
  if (!view || !mayTouch(actor, view, await ownEmployee(actor, "see"), "see")) throw new NotFoundError("Appointment");
  return view;
}

/**
 * One appointment the person may change: 404 when they may not even see it; CLN-A (D-941): 403 when they see it (a read-all
 * key) but it is another person's column and they do not manage appointments.
 */
async function requireWritable(actor: AppointmentActor, id: string): Promise<AppointmentView> {
  await assertAppointmentsOnPlan();
  requireAppointmentKey(actor, APPOINTMENT_KEYS.book, "You cannot change appointments");
  const view = await readAppointment(assertId(id, "id"));
  if (!view) throw new NotFoundError("Appointment");
  if (mayTouch(actor, view, await ownEmployee(actor, "act"), "act")) return view;
  if (!mayTouch(actor, view, await ownEmployee(actor, "see"), "see")) throw new NotFoundError("Appointment");
  const refusal = new AuthorizationError("This is another person's appointment: only they or someone who manages appointments can change it");
  refusal.details = { permissions: [APPOINTMENT_KEYS.manage] };
  throw refusal;
}

/** The appointment the person may change (the till's completion, appointment-sale.ts), as `requireWritable` decides. */
export const getWritableAppointment = requireWritable;

/**
 * Clinic port fixes (posmic CLN-A's "Left"): whether the person may act on an appointment they can see: a booking key, and their
 * own column unless they manage appointments. The drawer hides Check in, Start, Complete and the rest otherwise.
 */
export async function mayActOnAppointment(actor: AppointmentActor, view: AppointmentView): Promise<boolean> {
  if (actor.kind === "member" && !hasPermission(actor.permissions, APPOINTMENT_KEYS.book)) return false;
  return mayTouch(actor, view, await ownEmployee(actor, "act"), "act");
}

// ── Planning ────────────────────────────────────────────────────────────────────────────────────

interface ItemSetup {
  input: ItemInput;
  plan: ServicePlan;
  listPrice: number;
  people: Bookable[];
  resourceCandidates: Awaited<ReturnType<typeof candidateResources>>[];
  /** BT T2 Clinic (D-755): the consultation fees of the people who price this service (clinic/doctor-profiles.ts). */
  fees: Map<string, ConsultationFees>;
}

interface PlannedItem extends PlanItem {
  name: string;
  levelId: string | null;
  price: number;
  visitKind: VisitKind | null;
  followUpOf: string | null;
}

interface PlanContext {
  locationId: string;
  zone: string;
  online: boolean;
  names: Map<string, string>;
  resourceNames: Map<string, string>;
  exceptAppointmentId?: string | null;
  /** BT T2 Clinic (D-755): whose visit it is (a doctor's consultation is priced by the patient's last visit). */
  customerId?: string | null;
}

async function setupItems(locationId: string, items: readonly ItemInput[], online: boolean): Promise<ItemSetup[]> {
  const out: ItemSetup[] = [];
  for (const input of items) {
    const productId = assertId(input.productId, "productId");
    const plan = await readServicePlan(productId);
    if (!plan) throw new ValidationError({ items: ["That service cannot be booked"] });
    if (online && !plan.bookableOnline) throw new ValidationError({ items: [`${plan.name} cannot be booked online`] });
    const employeeId = input.employeeId ? assertId(input.employeeId, "employeeId") : null;
    const people = await bookablePeople({ locationId, plan, online, employeeId });
    if (people.length === 0) throw new ValidationError({ items: [employeeId ? `That person does not do ${plan.name} here` : `No one can be booked for ${plan.name} here yet`] });
    const [product] = await getDb().select({ price: products.price }).from(products).where(eq(products._id, productId)).limit(1);
    const resourceCandidates = await Promise.all(
      plan.needs.map(async (need) => {
        const all = await candidateResources(locationId, need);
        return input.resourceId && all.some((r) => r._id === input.resourceId) ? all.filter((r) => r._id === input.resourceId) : all;
      }),
    );
    const fees = await consultationFeesOf(people.map((person) => person.employeeId), productId);
    if (input.visitKind === "report" && fees.size === 0) throw new ValidationError({ visitKind: ["This doctor has no report fee"] });
    out.push({ input: { ...input, productId, employeeId, visitKind: input.visitKind === "report" ? "report" : null }, plan, listPrice: product?.price ?? 0, people, resourceCandidates, fees });
  }
  return out;
}

/** Plans one occurrence: each service back to back from `startsAt`, the first person free for each. A problem names why not. */
async function planOccurrence(tx: Tx, setups: readonly ItemSetup[], startsAt: Date, context: PlanContext): Promise<{ items: PlannedItem[] } | { problem: PlanProblem }> {
  const planned: PlannedItem[] = [];
  let cursor = startsAt;
  let firstProblem: PlanProblem | null = null;
  for (const setup of setups) {
    let chosen: PlannedItem | null = null;
    for (const person of setup.people) {
      const { durationMinutes, price: listed } = serviceFor(setup.plan, person.levelId, setup.listPrice);
      // BT T2 Clinic (D-755): a doctor who prices this consultation charges by the patient's last visit with them.
      const fees = setup.fees.get(person.employeeId);
      const decision = fees && context.customerId ? await decideFor(fees, { customerId: context.customerId, employeeId: person.employeeId, productId: setup.plan.productId, startsAt: cursor, zone: context.zone, asked: setup.input.visitKind ?? null }, tx) : null;
      const price = decision ? decision.fee : listed;
      const endsAt = new Date(cursor.getTime() + durationMinutes * MINUTE_MS);
      const { busyFrom, busyUntil } = busyWindow(cursor, endsAt, setup.plan.bufferBeforeMinutes, setup.plan.bufferAfterMinutes);
      let resourceIds: string[] = [];
      if (setup.plan.needs.length > 0) {
        const busy = await busyItemsIn({ start: busyFrom.getTime(), end: busyUntil.getTime() }, null, context.exceptAppointmentId ?? null, tx);
        const picked = pickResources(setup.plan.needs, setup.resourceCandidates, busy, { start: busyFrom.getTime(), end: busyUntil.getTime() }, context.zone, setup.input.resourceId ?? null);
        if (!picked) {
          firstProblem ??= { code: "RESOURCE_FULL", message: appointmentText("refusalResourceFull", { name: setup.plan.needs[0]?.resourceType ?? "A room", time: formatTime(cursor, context.zone) }) };
          continue;
        }
        resourceIds = picked;
      } else if (setup.input.resourceId) {
        resourceIds = [setup.input.resourceId];
      }
      const item: PlannedItem = {
        productId: setup.plan.productId,
        name: setup.plan.name,
        levelId: person.levelId,
        price,
        visitKind: decision?.kind ?? null,
        followUpOf: decision?.followUpOf ?? null,
        employeeId: person.employeeId,
        resourceIds,
        startsAt: cursor,
        endsAt,
        busyFrom,
        busyUntil,
        capacity: setup.plan.capacity,
        needs: setup.plan.needs,
      };
      const problem = await checkPlanItem(item, { locationId: context.locationId, zone: context.zone, exceptAppointmentId: context.exceptAppointmentId ?? null, names: context.names, resourceNames: context.resourceNames, time: (date) => formatTime(date, context.zone) }, tx);
      if (problem) {
        firstProblem ??= problem;
        continue;
      }
      chosen = item;
      break;
    }
    if (!chosen) return { problem: firstProblem ?? { code: "PERSON_BUSY", message: appointmentText("taken") } };
    // Two services of one appointment at once for the same person would overlap in the next check, so the next starts after this one.
    planned.push(chosen);
    cursor = chosen.endsAt;
  }
  return { items: planned };
}

function startsAtOf(value: Date | string, now: Date, online: boolean, settings: { minNoticeHours: number; maxAheadDays: number }): Date {
  const at = value instanceof Date ? new Date(value.getTime()) : new Date(value);
  if (Number.isNaN(at.getTime())) throw new ValidationError({ startsAt: ["Choose the date and time"] });
  if (online) {
    if (at.getTime() < now.getTime() + settings.minNoticeHours * HOUR_MS) throw new ValidationError({ startsAt: [`Book at least ${settings.minNoticeHours} hours ahead`] });
    if (at.getTime() > now.getTime() + settings.maxAheadDays * 24 * HOUR_MS) throw new ValidationError({ startsAt: [`Book up to ${settings.maxAheadDays} days ahead`] });
  } else if (at.getTime() < now.getTime() - PAST_GRACE_HOURS * HOUR_MS) {
    throw new ValidationError({ startsAt: ["That time has passed"] });
  }
  return at;
}

function takenError(problem: PlanProblem): ConflictError {
  return new ConflictError(problem.message, { problem: { code: problem.code, ...(problem.details ?? {}) } });
}

// ── Create (F1, F2, F6) ─────────────────────────────────────────────────────────────────────────

async function resolveCustomer(actor: AppointmentActor, input: CreateAppointmentInput): Promise<string> {
  if (input.customerId) {
    const id = assertId(input.customerId, "customerId");
    if (!(await findCustomerForSale(id))) throw new ValidationError({ customerId: ["Customer not found"] });
    return id;
  }
  const fresh = input.newCustomer;
  if (!fresh || !fresh.name?.trim()) throw new ValidationError({ customerId: ["Choose the customer, or give a name and a phone"] });
  const { customer } = await upsertCustomer(
    { name: fresh.name, ...(fresh.phone ? { phone: fresh.phone } : {}), ...(fresh.email ? { email: fresh.email } : {}), locationId: input.locationId },
    { id: actor.userId ?? "system", name: actor.name, scope: actor.scope },
    { source: "backoffice" },
  );
  return customer.id;
}

export async function createAppointment(actor: AppointmentActor, input: CreateAppointmentInput, options: { now?: Date } = {}): Promise<CreateAppointmentResult> {
  await assertAppointmentsOnPlan();
  requireAppointmentKey(actor, APPOINTMENT_KEYS.book, "You cannot book appointments");
  const now = options.now ?? new Date();
  const source: AppointmentSource = input.source ?? "staff";
  const online = actor.kind !== "member" || source !== "staff";
  const locationId = assertId(input.locationId, "locationId");
  assertAppointmentBranch(actor, locationId);
  const key = String(input.idempotencyKey ?? "").trim();
  if (!REQUEST_KEY.test(key)) throw new ValidationError({ idempotencyKey: ["A request key of 8 to 64 letters, digits or : _ . -"] });
  const replay = await replayOf(key);
  if (replay) return { appointments: replay, skipped: [], depositLink: null, depositError: null, replayed: true };
  if (input.items.length < 1 || input.items.length > MAX_ITEMS) throw new ValidationError({ items: [`Choose 1 to ${MAX_ITEMS} services`] });
  if (input.note && input.note.length > NOTE_MAX) throw new ValidationError({ note: [`At most ${NOTE_MAX} characters`] });
  const offer = input.offerToken ? await offerByToken(input.offerToken, now) : null;
  if (input.offerToken && !offer) throw new ValidationError({ offerToken: ["This offer has expired"] });
  const settings = await readAppointmentSettings();
  if (source === "booking_page" && !settings.bookingPages[locationId]?.enabled) throw new ConflictError("This branch is not taking appointments online");
  const startsAt = startsAtOf(input.startsAt, now, online && !offer, settings);
  const customerId = offer ? offer.customerId : await resolveCustomer(actor, input);
  const zone = await appointmentZone(locationId);
  const setups = await setupItems(locationId, input.items, online);
  const repeat = input.repeat ?? null;
  const starts = repeat ? seriesStarts({ anchor: startsAt, zone, frequency: repeat.frequency, count: repeat.count ?? null, until: repeat.until ?? null, max: MAX_SERIES_LENGTH }) : [startsAt];
  if (repeat && starts.length < 2) throw new ValidationError({ repeat: ["A series has at least two appointments"] });
  const names = await employeeNames(setups.flatMap((s) => s.people.map((p) => p.employeeId)));
  const resourceNames = new Map(setups.flatMap((s) => s.resourceCandidates.flat().map((r) => [r._id, r.name] as const)));
  const depositOn = !repeat && (online ? await depositsPossible() : Boolean(input.sendDepositLink));
  await prepareAppointmentNumbers();
  const createdBy = await staffIdOrNull(actor.userId);
  const fallbackRule = { kind: settings.defaultDepositKind, value: settings.defaultDepositValue };

  let created: AppointmentRow[] = [];
  let skipped: SkippedDate[] = [];
  try {
    await withTransaction("appointments.create", async (tx) => {
      created = [];
      skipped = [];
      const people = setups.flatMap((s) => s.people.map((p) => p.employeeId));
      const things = setups.flatMap((s) => s.resourceCandidates.flat().map((r) => r._id));
      await guardTimes(tx, { employeeIds: people, resourceIds: things });
      const context: PlanContext = { locationId, zone, online, names, resourceNames, customerId };
      let recurrenceId: string | null = null;
      if (repeat) {
        recurrenceId = newId();
        await tx.insert(appointmentRecurrences).values({
          _id: recurrenceId,
          locationId,
          customerId,
          frequency: repeat.frequency,
          endsAfter: repeat.until ? null : (repeat.count ?? starts.length),
          endsOn: repeat.until ?? null,
          anchorStartsAt: startsAt,
          items: setups.map((s) => ({ productId: s.plan.productId, employeeId: s.input.employeeId ?? null, resourceId: s.input.resourceId ?? null })),
          createdBy,
        });
      }
      for (const [index, start] of starts.entries()) {
        const outcome = await planOccurrence(tx, setups, start, context);
        if ("problem" in outcome) {
          if (!repeat) throw takenError(outcome.problem);
          skipped.push({ startsAt: start, reason: outcome.problem.message });
          continue;
        }
        if (skipped.length > 0 && !repeat?.bookRest) continue;
        const items = outcome.items;
        if (online) await assertNotHeld(items.map((item) => ({ start: item.busyFrom.getTime(), end: item.busyUntil.getTime() })), input.offerToken ?? null, locationId, now);
        const total = items.reduce((sum, item) => sum + item.price, 0);
        const deposit = depositOn ? (input.depositAmount ?? items.reduce((sum, item, i) => sum + depositAmountOf(setups[i]!.plan.deposit, fallbackRule, item.price), 0)) : 0;
        if (!online && input.sendDepositLink && !(deposit > 0)) throw new ValidationError({ depositAmount: ["This service has no deposit set: give the amount"] });
        const status: AppointmentStatus = online && deposit > 0 ? "requested" : "confirmed";
        const id = newId();
        const number = await takeAppointmentNumber(tx);
        const [row] = await tx
          .insert(appointments)
          .values({
            _id: id,
            number,
            locationId,
            customerId,
            status,
            source,
            startsAt: items[0]!.startsAt,
            endsAt: items[items.length - 1]!.endsAt,
            total,
            note: input.note?.trim() || null,
            staffNote: input.staffNote?.trim() || null,
            recurrenceId,
            recurrenceIndex: recurrenceId ? index + 1 : null,
            depositStatus: deposit > 0 ? "due" : null,
            depositAmount: deposit > 0 ? deposit : null,
            holdExpiresAt: online && deposit > 0 ? new Date(now.getTime() + settings.unpaidDepositReleaseMinutes * MINUTE_MS) : null,
            confirmedAt: status === "confirmed" ? now : null,
            requestKey: index === 0 ? key : null,
            publicToken: newManageToken(),
            createdBy,
          })
          .returning();
        await tx.insert(appointmentItems).values(
          items.map((item, position) => ({
            _id: newId(),
            appointmentId: id,
            position,
            productId: item.productId,
            name: item.name,
            employeeId: item.employeeId,
            resourceId: item.resourceIds[0] ?? null,
            levelId: item.levelId,
            startsAt: item.startsAt,
            endsAt: item.endsAt,
            busyFrom: item.busyFrom,
            busyUntil: item.busyUntil,
            price: item.price,
            capacity: item.capacity,
            visitKind: item.visitKind,
            followUpOf: item.followUpOf,
          })),
        );
        // A service that needs more than one resource keeps the others on extra rows of the same window: the first is on the item, the rest are held as items without a person.
        for (const [position, item] of items.entries()) {
          for (const extra of item.resourceIds.slice(1)) {
            await tx.insert(appointmentItems).values({ _id: newId(), appointmentId: id, position: items.length + position, productId: item.productId, name: item.name, employeeId: null, resourceId: extra, levelId: null, startsAt: item.startsAt, endsAt: item.endsAt, busyFrom: item.busyFrom, busyUntil: item.busyUntil, price: 0, capacity: 1 });
          }
        }
        created.push(row!);
        await emitAppointmentEvent(tx, "appointment.created", row!, now);
        await auditAppointment(actor, "CREATE", { area: "appointment", id, name: number, metadata: { locationId, customerId, startsAt: row!.startsAt.toISOString(), source, items: items.length, series: recurrenceId ? index + 1 : undefined } }, tx);
        if (status === "confirmed") await queueAppointmentMessage(tx, id, "confirmation");
        else await queueAppointmentMessage(tx, id, "held", { until: row!.holdExpiresAt!.toISOString(), amount: deposit });
      }
      if (skipped.length > 0 && !repeat?.bookRest) {
        created = [];
        const list = skipped.map((s) => formatTime(s.startsAt, zone)).join(", ");
        throw new ConflictError(`${skipped.length} of ${starts.length} dates are not free`, { skipped: skipped.map((s) => ({ startsAt: s.startsAt.toISOString(), reason: s.reason })), list });
      }
      if (created.length === 0) throw new ConflictError("None of the dates is free", { skipped: skipped.map((s) => ({ startsAt: s.startsAt.toISOString(), reason: s.reason })) });
    });
  } catch (error) {
    if (violatesIndex(error, "appointments_request_key")) {
      const again = await replayOf(key);
      if (again) return { appointments: again, skipped: [], depositLink: null, depositError: null, replayed: true };
    }
    throw error;
  }

  if (offer && created[0]) await markOfferBooked(input.offerToken!, created[0]._id, now);
  let depositLink: DepositLink | null = null;
  let depositError: string | null = null;
  const first = created[0];
  if (first && first.depositStatus === "due") {
    try {
      depositLink = await createDepositLink(first._id, { expiresInMinutes: online ? settings.unpaidDepositReleaseMinutes : null, now });
    } catch (error) {
      depositError = error instanceof Error ? error.message : String(error);
    }
  }
  return { appointments: await readAppointments(created.map((row) => row._id)), skipped, depositLink, depositError, replayed: false };
}

async function replayOf(key: string): Promise<AppointmentView[] | null> {
  const [first] = await getDb().select().from(appointments).where(eq(appointments.requestKey, key)).limit(1);
  if (!first) return null;
  const ids = first.recurrenceId
    ? (await getDb().select({ id: appointments._id }).from(appointments).where(eq(appointments.recurrenceId, first.recurrenceId)).orderBy(asc(appointments.recurrenceIndex))).map((row) => row.id)
    : [first._id];
  return readAppointments(ids);
}

// ── Move (F1, F3) ───────────────────────────────────────────────────────────────────────────────

export interface RescheduleInput {
  startsAt: Date | string;
  /** Another person for every service of the appointment. */
  employeeId?: string | null;
  /** `following`: this and the later ones of the series move by the same time. */
  scope?: "this" | "following";
  notify?: boolean;
  expectedVersion?: number | null;
}

async function moveOne(tx: Tx, actor: AppointmentActor, row: AppointmentRow, deltaMs: number, employeeId: string | null | undefined, notify: boolean, now: Date, zone: string, names: Map<string, string>, resourceNames: Map<string, string>): Promise<{ row: AppointmentRow; freed: { startsAt: Date; endsAt: Date; items: Array<{ productId: string; employeeId: string | null; startsAt: Date; endsAt: Date }> } }> {
  const items = await tx.select().from(appointmentItems).where(eq(appointmentItems.appointmentId, row._id)).orderBy(asc(appointmentItems.position));
  const old = items.map((item) => ({ productId: item.productId, employeeId: item.employeeId ?? null, startsAt: item.startsAt, endsAt: item.endsAt }));
  const personFor = (item: (typeof items)[number]) => (employeeId === undefined || item.employeeId === null ? (item.employeeId ?? null) : employeeId);
  await guardTimes(tx, { employeeIds: items.flatMap((i) => [i.employeeId, personFor(i)]), resourceIds: items.map((i) => i.resourceId) });
  const moved: Array<{ id: string; startsAt: Date; endsAt: Date; busyFrom: Date; busyUntil: Date; employeeId: string | null }> = [];
  for (const item of items) {
    const startsAt = new Date(item.startsAt.getTime() + deltaMs);
    const endsAt = new Date(item.endsAt.getTime() + deltaMs);
    const busyFrom = new Date(item.busyFrom.getTime() + deltaMs);
    const busyUntil = new Date(item.busyUntil.getTime() + deltaMs);
    const person = personFor(item);
    if (person && person !== item.employeeId) {
      const plan = await readServicePlan(item.productId, tx);
      const ok = plan ? await bookablePeople({ locationId: row.locationId, plan, employeeId: person }, tx) : [];
      if (ok.length === 0) throw new ValidationError({ employeeId: [`That person does not do ${item.name} here`] });
      names.set(person, ok[0]!.name);
    }
    const problem = await checkPlanItem(
      { productId: item.productId, employeeId: person, resourceIds: item.resourceId ? [item.resourceId] : [], startsAt, endsAt, busyFrom, busyUntil, capacity: item.capacity, needs: [] },
      { locationId: row.locationId, zone, exceptAppointmentId: row._id, names, resourceNames, time: (date) => formatTime(date, zone) },
      tx,
    );
    if (problem) throw takenError(problem);
    moved.push({ id: item._id, startsAt, endsAt, busyFrom, busyUntil, employeeId: person });
  }
  for (const move of moved) await tx.update(appointmentItems).set({ startsAt: move.startsAt, endsAt: move.endsAt, busyFrom: move.busyFrom, busyUntil: move.busyUntil, employeeId: move.employeeId }).where(eq(appointmentItems._id, move.id));
  const startsAt = new Date(row.startsAt.getTime() + deltaMs);
  const endsAt = new Date(row.endsAt.getTime() + deltaMs);
  const [changed] = await tx
    .update(appointments)
    .set({
      startsAt,
      endsAt,
      version: row.version + 1,
      updatedAt: now,
      // A later time makes the reminders due again; an earlier one keeps what was sent.
      ...(deltaMs > 0 ? { reminder24SentAt: null, reminder2SentAt: null } : {}),
    })
    .where(and(eq(appointments._id, row._id), eq(appointments.version, row.version)))
    .returning();
  if (!changed) throw new ConflictError("This appointment was changed by someone else. Reload it and try again.");
  await emitAppointmentEvent(tx, "appointment.updated", changed, now);
  await auditAppointment(actor, "UPDATE", { area: "appointment", id: row._id, name: row.number, changes: { before: { startsAt: row.startsAt.toISOString() }, after: { startsAt: startsAt.toISOString() }, fields: ["startsAt"] } }, tx);
  if (notify) await queueAppointmentMessage(tx, row._id, "moved", { startsAt: startsAt.toISOString() });
  return { row: changed, freed: { startsAt: row.startsAt, endsAt: row.endsAt, items: old } };
}

/** Moves an appointment (or this and the following ones of its series) to another time, checked like a booking (F1, F3). */
export async function rescheduleAppointment(actor: AppointmentActor, id: string, input: RescheduleInput, options: { now?: Date } = {}): Promise<AppointmentView[]> {
  const view = await requireWritable(actor, id);
  const now = options.now ?? new Date();
  if (view.status !== "requested" && view.status !== "confirmed") throw new ConflictError(`An appointment that is ${view.status.replace("_", " ")} cannot be moved`, { status: view.status });
  if (input.expectedVersion !== undefined && input.expectedVersion !== null && input.expectedVersion !== view.version) throw new ConflictError("This appointment was changed by someone else. Reload it and try again.");
  const settings = await readAppointmentSettings();
  const target = startsAtOf(input.startsAt, now, actor.kind !== "member", settings);
  const delta = target.getTime() - view.startsAt.getTime();
  if (delta === 0 && input.employeeId === undefined) return [view];
  const zone = await appointmentZone(view.locationId);
  const notify = input.notify ?? true;
  const ids = [view.id];
  if (input.scope === "following" && view.recurrenceId) {
    const later = await getDb().select({ id: appointments._id }).from(appointments).where(and(eq(appointments.recurrenceId, view.recurrenceId), gt(appointments.recurrenceIndex, view.recurrenceIndex ?? 0), inArray(appointments.status, ["requested", "confirmed"]))).orderBy(asc(appointments.recurrenceIndex));
    ids.push(...later.map((row) => row.id));
  }
  const names = new Map<string, string>();
  const resourceNames = new Map<string, string>();
  for (const [employeeId, name] of await employeeNames(view.items.flatMap((i) => (i.employeeId ? [i.employeeId] : [])))) names.set(employeeId, name);
  for (const item of view.items) if (item.resourceId && item.resourceName) resourceNames.set(item.resourceId, item.resourceName);
  const freed: Array<{ _id: string; locationId: string; startsAt: Date; endsAt: Date; items: Array<{ productId: string; employeeId: string | null; startsAt: Date; endsAt: Date }> }> = [];
  await withTransaction("appointments.reschedule", async (tx) => {
    freed.length = 0;
    for (const one of ids) {
      const row = await lockAppointment(tx, one);
      if (!row || (row.status !== "requested" && row.status !== "confirmed")) throw new ConflictError("This appointment can no longer be moved");
      const result = await moveOne(tx, actor, row, delta, input.employeeId, notify, now, zone, names, resourceNames);
      freed.push({ _id: row._id, locationId: row.locationId, ...result.freed });
    }
  });
  for (const gone of freed) await notifyFreedTime(gone, now);
  return readAppointments(ids);
}

// ── Notes and the life of an appointment ────────────────────────────────────────────────────────

export async function updateAppointmentNotes(actor: AppointmentActor, id: string, input: { note?: string | null; staffNote?: string | null }): Promise<AppointmentView> {
  const view = await requireWritable(actor, id);
  for (const [field, value] of Object.entries(input)) if (value && value.length > NOTE_MAX) throw new ValidationError({ [field]: [`At most ${NOTE_MAX} characters`] });
  await withTransaction("appointments.notes", async (tx) => {
    await tx
      .update(appointments)
      .set({ ...(input.note !== undefined ? { note: input.note?.trim() || null } : {}), ...(input.staffNote !== undefined ? { staffNote: input.staffNote?.trim() || null } : {}), version: view.version + 1 })
      .where(and(eq(appointments._id, view.id), eq(appointments.version, view.version)));
    await auditAppointment(actor, "UPDATE", { area: "appointment", id: view.id, name: view.number, changes: { fields: Object.keys(input) } }, tx);
  });
  return (await readAppointment(view.id))!;
}

type Step = "confirm" | "check_in" | "start";

const STEPS: Record<Step, { from: AppointmentStatus[]; to: AppointmentStatus; stamp: "confirmedAt" | "checkedInAt" | "startedAt"; words: string }> = {
  confirm: { from: ["requested"], to: "confirmed", stamp: "confirmedAt", words: "confirmed" },
  check_in: { from: ["requested", "confirmed"], to: "checked_in", stamp: "checkedInAt", words: "checked in" },
  start: { from: ["confirmed", "checked_in"], to: "in_progress", stamp: "startedAt", words: "started" },
};

async function step(actor: AppointmentActor, id: string, which: Step, options: { now?: Date } = {}): Promise<AppointmentView> {
  const view = await requireWritable(actor, id);
  const now = options.now ?? new Date();
  const rule = STEPS[which];
  let serial: DoctorSerialIssued | null = null;
  await withTransaction(`appointments.${which}`, async (tx) => {
    serial = null;
    const [row] = await tx
      .update(appointments)
      .set({ status: rule.to, [rule.stamp]: now, holdExpiresAt: null, version: sql`${appointments.version} + 1`, updatedAt: now })
      .where(and(eq(appointments._id, view.id), inArray(appointments.status, rule.from)))
      .returning();
    if (!row) {
      const [current] = await tx.select({ status: appointments.status }).from(appointments).where(eq(appointments._id, view.id)).limit(1);
      throw new ConflictError(`This appointment is ${current?.status.replace("_", " ") ?? "gone"}: it cannot be ${rule.words}`, { status: current?.status });
    }
    await emitAppointmentEvent(tx, "appointment.updated", row, now);
    await auditAppointment(actor, "STATUS_CHANGE", { area: "appointment", id: row._id, name: row.number, changes: { before: { status: view.status }, after: { status: rule.to } } }, tx);
    if (which === "confirm") await queueAppointmentMessage(tx, row._id, "confirmation");
    // BT T2 Clinic (D-755): one check-in, one token of the doctor's own serial (clinic/doctor-serial.ts).
    if (which === "check_in") serial = await issueDoctorSerial(tx, row, now);
    // CLN-B (D-942): a started visit is being seen: its serial ticket leaves the waiting list.
    if (which === "start") await moveAppointmentTicket(tx, row._id, "start", now);
  });
  const issued = serial as DoctorSerialIssued | null;
  if (issued?.hasPhone) void textDoctorSerial(issued);
  return (await readAppointment(view.id))!;
}

export const confirmAppointment = (actor: AppointmentActor, id: string, options: { now?: Date } = {}) => step(actor, id, "confirm", options);
export const checkInAppointment = (actor: AppointmentActor, id: string, options: { now?: Date } = {}) => step(actor, id, "check_in", options);
export const startAppointment = (actor: AppointmentActor, id: string, options: { now?: Date } = {}) => step(actor, id, "start", options);

// ── Cancel and no-show (F4) ─────────────────────────────────────────────────────────────────────

export interface CancelInput {
  reason?: string | null;
  /** The shop cancelled (closed, ill): never the customer's cost, whatever the time. */
  byShop?: boolean;
  tellCustomer?: boolean;
  /** `following`: this and the later ones of the series. */
  scope?: "this" | "following";
  /** The customer cancelled from their own link. */
  byCustomer?: boolean;
}

/**
 * What the policy would do if this appointment were cancelled now (the confirm dialog names it, SV7). P3B (D-670): `charge` is
 * what the fee asks beyond the deposit kept, put on the customer's account (before the tax a custom line takes where prices
 * exclude it).
 */
export async function previewCancellation(actor: AppointmentActor, id: string, options: { now?: Date; byShop?: boolean } = {}): Promise<PolicyDecision & { deposit: number; charge: number }> {
  const view = await getAppointment(actor, id);
  const settings = await readAppointmentSettings();
  const deposit = view.deposit?.status === "paid" ? view.deposit.amount : 0;
  const decision = options.byShop ? ({ outcome: "free", keep: 0, refund: deposit, fee: 0 } as PolicyDecision) : cancellationDecision({ startsAt: view.startsAt, now: options.now ?? new Date(), freeCancelHours: settings.freeCancelHours, lateCancel: settings.lateCancel, noShow: settings.noShow, deposit });
  return { ...decision, deposit, charge: Math.max(0, Math.round((decision.fee - decision.keep) * 100) / 100) };
}

async function closeOne(tx: Tx, actor: AppointmentActor, row: AppointmentRow, to: "cancelled" | "no_show", decision: PolicyDecision, input: CancelInput, now: Date): Promise<AppointmentRow> {
  const depositPart = await applyPolicyToDeposit(tx, row, decision, { userId: actor.userId, name: actor.name }, now);
  const [closed] = await tx
    .update(appointments)
    .set({
      status: to,
      ...(to === "cancelled" ? { cancelledAt: now, cancelledBy: actor.userId, cancelledByCustomer: input.byCustomer === true, cancelReason: input.reason?.trim().slice(0, 200) || null } : { noShowAt: now }),
      policyOutcome: decision.outcome,
      holdExpiresAt: null,
      ...depositPart,
      version: row.version + 1,
      updatedAt: now,
    })
    .where(and(eq(appointments._id, row._id), eq(appointments.version, row.version), inArray(appointments.status, LIVE)))
    .returning();
  if (!closed) throw new ConflictError("This appointment was changed by someone else. Reload it and try again.");
  await emitAppointmentEvent(tx, to === "cancelled" ? "appointment.cancelled" : "appointment.updated", closed, now);
  // CLN-B (D-942): the serial ticket of a cancelled or missed visit stops counting as someone still to be seen.
  await moveAppointmentTicket(tx, row._id, to === "cancelled" ? "cancelled" : "no_show", now);
  await auditAppointment(
    actor,
    "STATUS_CHANGE",
    { area: "appointment", id: row._id, name: row.number, changes: { before: { status: row.status }, after: { status: to } }, metadata: { outcome: decision.outcome, kept: decision.keep, refund: decision.refund, fee: decision.fee, byCustomer: input.byCustomer === true, reason: input.reason ?? undefined } },
    tx,
  );
  if (input.tellCustomer !== false && to === "cancelled") await queueAppointmentMessage(tx, row._id, "cancelled");
  return closed;
}

/** Cancels an appointment (or this and the following ones): the policy decides at that moment what happens to the deposit (F4). */
export async function cancelAppointment(actor: AppointmentActor, id: string, input: CancelInput = {}, options: { now?: Date } = {}): Promise<AppointmentView[]> {
  const view = await requireWritable(actor, id);
  const now = options.now ?? new Date();
  if (!LIVE.includes(view.status) || view.status === "in_progress") throw new ConflictError(`This appointment is already ${view.status.replace("_", " ")}`, { status: view.status });
  if (input.byCustomer && view.status === "checked_in") throw new ConflictError("This appointment is already checked in");
  const settings = await readAppointmentSettings();
  const ids = [view.id];
  if (input.scope === "following" && view.recurrenceId) {
    const later = await getDb().select({ id: appointments._id }).from(appointments).where(and(eq(appointments.recurrenceId, view.recurrenceId), gt(appointments.recurrenceIndex, view.recurrenceIndex ?? 0), inArray(appointments.status, ["requested", "confirmed"]))).orderBy(asc(appointments.recurrenceIndex));
    ids.push(...later.map((row) => row.id));
  }
  const closed: AppointmentRow[] = [];
  const freed: Array<{ _id: string; locationId: string; startsAt: Date; endsAt: Date; items: Array<{ productId: string; employeeId: string | null; startsAt: Date; endsAt: Date }> }> = [];
  await withTransaction("appointments.cancel", async (tx) => {
    closed.length = 0;
    freed.length = 0;
    for (const one of ids) {
      const row = await lockAppointment(tx, one);
      if (!row || !LIVE.includes(row.status)) continue;
      const deposit = row.depositStatus === "paid" && row.depositAmount !== null ? row.depositAmount : 0;
      const decision = input.byShop
        ? ({ outcome: "free", keep: 0, refund: deposit, fee: 0 } as PolicyDecision)
        : cancellationDecision({ startsAt: row.startsAt, now, freeCancelHours: settings.freeCancelHours, lateCancel: settings.lateCancel, noShow: settings.noShow, deposit });
      const items = await tx.select().from(appointmentItems).where(eq(appointmentItems.appointmentId, row._id));
      closed.push(await closeOne(tx, actor, row, "cancelled", decision, input, now));
      freed.push({ _id: row._id, locationId: row.locationId, startsAt: row.startsAt, endsAt: row.endsAt, items: items.map((i) => ({ productId: i.productId, employeeId: i.employeeId ?? null, startsAt: i.startsAt, endsAt: i.endsAt })) });
    }
  });
  for (const row of closed) {
    await cancelDepositLink({ depositRequestId: row.depositRequestId, depositStatus: view.id === row._id ? (view.deposit?.status ?? null) : "due" });
    await refundRemainingDeposit(row._id, { now });
    // P3B (D-670): the fee beyond the deposit kept goes on the customer's account (the sweep charges it if this fails).
    await chargeAppointmentFee(row._id, { now });
  }
  for (const gone of freed) await notifyFreedTime(gone, now);
  return readAppointments(ids);
}

/** Marks a no-show after the appointment's start (`appointments.manage`); the policy's no-show rule applies to the deposit (F4). */
export async function markNoShow(actor: AppointmentActor, id: string, options: { now?: Date } = {}): Promise<AppointmentView> {
  requireAppointmentKey(actor, APPOINTMENT_KEYS.manage, "You cannot mark a no-show");
  const view = await requireWritable(actor, id);
  const now = options.now ?? new Date();
  if (view.status !== "confirmed" && view.status !== "requested" && view.status !== "checked_in") throw new ConflictError(`This appointment is already ${view.status.replace("_", " ")}`, { status: view.status });
  if (now.getTime() < view.startsAt.getTime()) throw new ConflictError("A no-show is marked after the appointment's start");
  const settings = await readAppointmentSettings();
  await withTransaction("appointments.no-show", async (tx) => {
    const row = await lockAppointment(tx, view.id);
    if (!row || !LIVE.includes(row.status)) throw new ConflictError("This appointment can no longer be marked");
    const deposit = row.depositStatus === "paid" && row.depositAmount !== null ? row.depositAmount : 0;
    await closeOne(tx, actor, row, "no_show", noShowDecision({ noShow: settings.noShow, deposit }), {}, now);
  });
  const after = (await readAppointment(view.id))!;
  await cancelDepositLink({ depositRequestId: after.deposit?.requestId ?? null, depositStatus: view.deposit?.status ?? null });
  await refundRemainingDeposit(view.id, { now });
  // P3B (D-670): the no-show fee beyond the deposit kept goes on the customer's account (the sweep charges it if this fails).
  await chargeAppointmentFee(view.id, { now });
  return (await readAppointment(view.id))!;
}

// ── Lists (SV6, SV8) ────────────────────────────────────────────────────────────────────────────

export interface AppointmentListQuery {
  locationId?: string | null;
  from?: Date | null;
  to?: Date | null;
  statuses?: AppointmentStatus[] | null;
  employeeId?: string | null;
  customerId?: string | null;
  q?: string | null;
  source?: AppointmentSource | null;
  deposit?: "due" | "paid" | "kept" | "refunded" | null;
  order?: "asc" | "desc";
  limit?: number;
  cursor?: string | null;
}

function cursorOf(row: { startsAt: Date; _id: string }): string {
  return Buffer.from(`${row.startsAt.toISOString()}|${row._id}`).toString("base64url");
}

function parseCursor(cursor: string): { at: Date; id: string } | null {
  const [iso, id] = Buffer.from(cursor, "base64url").toString("utf8").split("|");
  const at = new Date(iso ?? "");
  return iso && id && isValidId(id) && !Number.isNaN(at.getTime()) ? { at, id } : null;
}

export async function listAppointments(actor: AppointmentActor, query: AppointmentListQuery = {}): Promise<{ items: AppointmentView[]; nextCursor: string | null; total: number }> {
  await assertAppointmentsOnPlan();
  requireAppointmentKey(actor, APPOINTMENT_KEYS.view, "You cannot see appointments");
  // CLN-A (D-941): a read-all key (a clinic's nurse, doctor or lab) lists every appointment of the person's branches.
  const own = await ownEmployee(actor, "see");
  const mine = actor.kind === "member" && !maySeeAllAppointments(actor);
  if (mine && !own) return { items: [], nextCursor: null, total: 0 };
  const limit = Math.min(Math.max(query.limit ?? 50, 1), 200);
  const order = query.order ?? "asc";
  const where: SQL[] = [];
  if (actor.scope.locationIds !== null) where.push(inArray(appointments.locationId, [...actor.scope.locationIds]));
  if (query.locationId) where.push(eq(appointments.locationId, assertId(query.locationId, "locationId")));
  if (query.from) where.push(gte(appointments.startsAt, query.from));
  if (query.to) where.push(lt(appointments.startsAt, query.to));
  if (query.statuses?.length) where.push(inArray(appointments.status, query.statuses));
  if (query.customerId) where.push(eq(appointments.customerId, assertId(query.customerId, "customerId")));
  if (query.source) where.push(eq(appointments.source, query.source));
  if (query.deposit) where.push(eq(appointments.depositStatus, query.deposit));
  const person = mine ? own : query.employeeId ? assertId(query.employeeId, "employeeId") : null;
  if (person) where.push(sql`exists (select 1 from ${appointmentItems} ai where ai.appointment_id = ${appointments._id} and ai.employee_id = ${person})`);
  const text = query.q?.trim();
  if (text) {
    const like = `%${escapeLike(text)}%`;
    where.push(or(sql`${appointments.number} ilike ${like}`, sql`exists (select 1 from ${customers} c where c.id = ${appointments.customerId} and (c.name ilike ${like} or c.phone ilike ${like}))`)!);
  }
  const base = and(...where);
  const parsed = query.cursor ? parseCursor(query.cursor) : null;
  const page = parsed
    ? and(base, order === "asc" ? or(gt(appointments.startsAt, parsed.at), and(eq(appointments.startsAt, parsed.at), gt(appointments._id, parsed.id))) : or(lt(appointments.startsAt, parsed.at), and(eq(appointments.startsAt, parsed.at), lt(appointments._id, parsed.id))))
    : base;
  const rows = await getDb()
    .select({ id: appointments._id, startsAt: appointments.startsAt })
    .from(appointments)
    .where(page)
    .orderBy(order === "asc" ? asc(appointments.startsAt) : desc(appointments.startsAt), order === "asc" ? asc(appointments._id) : desc(appointments._id))
    .limit(limit + 1);
  const [{ total } = { total: 0 }] = await getDb().select({ total: sql<number>`count(*)`.mapWith(Number) }).from(appointments).where(base);
  const more = rows.length > limit;
  const slice = rows.slice(0, limit);
  const items = await readAppointments(slice.map((row) => row.id));
  const last = slice[slice.length - 1];
  return { items, nextCursor: more && last ? cursorOf({ startsAt: last.startsAt, _id: last.id }) : null, total };
}

export interface CalendarView {
  appointments: AppointmentView[];
  /** The key figure of SV6: how many and what they are expected to bring (cancelled and no-shows left out). */
  count: number;
  expected: number;
}

/** A branch's appointments in a range of at most 8 days, for the calendar (SV6); a person without `manage` sees their own column. */
export async function calendarOf(actor: AppointmentActor, query: { locationId: string; from: Date; to: Date; employeeId?: string | null }): Promise<CalendarView> {
  if (query.to.getTime() - query.from.getTime() > 8 * 24 * HOUR_MS) throw new ValidationError({ to: ["The calendar shows at most 8 days"] });
  const { items } = await listAppointments(actor, { locationId: query.locationId, from: query.from, to: query.to, employeeId: query.employeeId ?? null, limit: 200 });
  const live = items.filter((item) => item.status !== "cancelled" && item.status !== "no_show");
  return { appointments: items, count: live.length, expected: live.reduce((sum, item) => sum + item.total, 0) };
}

