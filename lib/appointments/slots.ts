import { and, asc, eq, exists, gt, inArray, lt, ne, or, sql } from "drizzle-orm";
import { getDb } from "@/lib/pg/client";
import {
  APPOINTMENT_HOLDING_STATUSES,
  appointmentItems,
  appointments,
  doctorProfiles,
  employeeAvailability,
  employeeLocations,
  employees,
  hrShifts,
  products,
  resources,
  serviceLevelPrices,
  serviceResources,
  serviceSettings,
  staffServiceLevels,
  staffSkills,
  type ResourceRow,
  type ServiceDepositKind,
} from "@/lib/pg/schema";
import type { Executor } from "@/lib/pg/transaction";
import { addDays, businessDay, businessMinuteOfDay, dayEnd, dayStart } from "@/lib/dates/business-time";
import { instantAtMinute, weekDayOf } from "@/lib/hr/hr-time";
import { chamberWindows } from "@/lib/clinic/doctor-profiles";
import { branchOpeningWindows } from "@/lib/port-shims/opening-hours";
import { appointmentZone, readAppointmentSettings } from "./appointment-config";
import {
  blockIntervals,
  busyWindow,
  fitsCapacity,
  HOUR_MS,
  intersectIntervals,
  mergeIntervals,
  MINUTE_MS,
  personCanTake,
  slotStarts,
  subtractIntervals,
  timeOfDayOf,
  type BusyItem,
  type Interval,
} from "./appointment-rules";

/**
 * CG3 W3-T3 (G8.1, F1 step 1): the slot engine. `findSlots` = shifts and availability, less the booked items and their
 * buffers, resources by capacity and their blocked times, the branch's opening hours (W4-T7: `locations.opening_hours`; none set: all
 * day), inside the booking window of the settings. `checkPlan` is the same reading as a yes or no for one concrete plan
 * (who, when, which resource), which the create and move paths run inside their transaction after the guard rows are
 * raised (see ./appointment-store.ts).
 *
 * "Not working" for a person is: no published shift covering the time, a placed break, or an approved
 * "cannot work" window (`employee_availability`, kind `unavailable`) over it. A person who has never had a published shift at
 * the branch works its opening hours (D-797; with HR on too); once they have one, the published shifts are their time.
 */

/** What a service needs and how long it takes: the service's own fields, the person's level prices applied. */
export interface ServicePlan {
  productId: string;
  name: string;
  durationMinutes: number;
  bufferBeforeMinutes: number;
  bufferAfterMinutes: number;
  capacity: number;
  skillsNeeded: string[];
  bookableOnline: boolean;
  /** The service's own deposit rule (none: the shop's default applies). */
  deposit: { kind: ServiceDepositKind; value: number | null };
  needs: Array<{ resourceId: string | null; resourceType: string | null; quantity: number }>;
  levelPricing: boolean;
  levelPrices: Map<string, { price: number; durationMinutes: number | null }>;
}

export interface SlotQueryInput {
  locationId: string;
  productId: string;
  /** Local days, inclusive. */
  fromDay: string;
  toDay: string;
  employeeId?: string | null;
  /** A resource the person chose; else the engine picks. */
  resourceId?: string | null;
  /** Free times for the public page: only people bookable online and only online services. */
  online?: boolean;
  now?: Date;
  /** The minimum notice does not apply (an offer held for a waiting customer, staff looking). */
  ignoreNotice?: boolean;
  /** An appointment being moved: its own items do not count as busy. */
  exceptAppointmentId?: string | null;
  /**
   * Every service of the appointment, in order (the first is `productId`/`employeeId`). A start is offered
   * only when the services after the first fit back to back too, as the create path books them.
   */
  items?: ReadonlyArray<{ productId: string; employeeId?: string | null }> | null;
}

export interface Slot {
  startsAt: Date;
  endsAt: Date;
  employeeId: string;
  /** Everyone who could take it (the first is `employeeId`). */
  employeeIds: string[];
  resourceIds: string[];
  /** The service's length for this person, in minutes. */
  durationMinutes: number;
  price: number | null;
  timeOfDay: "morning" | "afternoon" | "evening";
}

export interface DaySlots {
  day: string;
  slots: Slot[];
  /** Staff only: the names of the people asked for who have no working time that day (no shift). */
  offDuty?: string[];
}

export async function readServicePlan(productId: string, executor: Executor = getDb()): Promise<ServicePlan | null> {
  const [row] = await executor.select().from(serviceSettings).where(eq(serviceSettings.productId, productId)).limit(1);
  if (!row || !row.isBookable) return null;
  const [product] = await executor.select({ name: products.name }).from(products).where(eq(products._id, productId)).limit(1);
  if (!product) return null;
  const needs = await executor.select().from(serviceResources).where(eq(serviceResources.productId, productId));
  const prices = await executor.select().from(serviceLevelPrices).where(eq(serviceLevelPrices.productId, productId));
  return {
    productId,
    name: product.name,
    durationMinutes: row.durationMinutes,
    bufferBeforeMinutes: row.bufferBeforeMinutes,
    bufferAfterMinutes: row.bufferAfterMinutes,
    capacity: row.capacity,
    skillsNeeded: row.skillsNeeded ?? [],
    bookableOnline: row.bookableOnline,
    deposit: { kind: row.depositKind, value: row.depositValue ?? null },
    needs: needs.map((n) => ({ resourceId: n.resourceId ?? null, resourceType: n.resourceType ?? null, quantity: n.quantity })),
    levelPricing: row.levelPricing,
    levelPrices: new Map(prices.map((p) => [p.levelId, { price: p.price, durationMinutes: p.durationMinutes ?? null }])),
  };
}

/** The length and price of a service for a person's level. */
export function serviceFor(plan: ServicePlan, levelId: string | null, listPrice: number): { durationMinutes: number; price: number } {
  const own = plan.levelPricing && levelId ? plan.levelPrices.get(levelId) : undefined;
  return { durationMinutes: own?.durationMinutes ?? plan.durationMinutes, price: own?.price ?? listPrice };
}

// ── People ────────────────────────────────────────────────────────────────────────────────────

export interface Bookable {
  employeeId: string;
  name: string;
  levelId: string | null;
}

/** The people who can be booked for a service at a branch: bookable, at the branch, doing the service and holding its skills. */
export async function bookablePeople(input: { locationId: string; plan: ServicePlan; online?: boolean; employeeId?: string | null }, executor: Executor = getDb()): Promise<Bookable[]> {
  const rows = await executor
    .select({ id: employees._id, name: employees.name, levelId: staffServiceLevels.levelId, online: staffServiceLevels.bookableOnline })
    .from(staffServiceLevels)
    .innerJoin(employees, eq(employees._id, staffServiceLevels.employeeId))
    .where(
      and(
        eq(staffServiceLevels.isBookable, true),
        eq(employees.status, "active"),
        // At the branch as HR says it: their home branch, or one of their other branches (employee_locations holds only those).
        // CLN-A (D-941): or a doctor's chamber branch (an active profile sitting there), whose hours workWindows counts.
        or(
          eq(employees.homeLocationId, input.locationId),
          exists(executor.select({ one: sql`1` }).from(employeeLocations).where(and(eq(employeeLocations.employeeId, employees._id), eq(employeeLocations.locationId, input.locationId)))),
          exists(
            executor
              .select({ one: sql`1` })
              .from(doctorProfiles)
              .where(and(eq(doctorProfiles.employeeId, employees._id), eq(doctorProfiles.isActive, true), sql`${doctorProfiles.chambers} @> ${JSON.stringify([{ locationId: input.locationId }])}::jsonb`)),
          ),
        ),
        input.employeeId ? eq(employees._id, input.employeeId) : undefined,
      ),
    )
    .orderBy(asc(employees.name));
  const wanted = rows.filter((row) => (input.online ? row.online : true));
  if (wanted.length === 0) return [];
  const skills = await executor.select().from(staffSkills).where(inArray(staffSkills.employeeId, wanted.map((r) => r.id)));
  const needed = input.plan.skillsNeeded.map((s) => s.toLowerCase());
  return wanted
    .filter((row) => {
      const mine = skills.filter((s) => s.employeeId === row.id);
      if (!mine.some((s) => s.kind === "service" && s.productId === input.plan.productId)) return false;
      const names = new Set(mine.filter((s) => s.kind === "skill" && s.skill).map((s) => s.skill!.toLowerCase()));
      return needed.every((skill) => names.has(skill));
    })
    .map((row) => ({ employeeId: row.id, name: row.name, levelId: row.levelId ?? null }));
}

/**
 * When a person works inside `range`: published shifts less approved "cannot work" windows. BT T2 Clinic (D-755): a
 * doctor's chamber hours at the branch (clinic/doctor-profiles.ts) count as working time beside the shifts.
 */
export async function workWindows(employeeId: string, locationId: string, range: Interval, zone: string, executor: Executor = getDb()): Promise<Interval[]> {
  const shifts = await executor
    .select({ startsAt: hrShifts.startsAt, endsAt: hrShifts.endsAt, breakStartsAt: hrShifts.breakStartsAt, breakMinutes: hrShifts.breakMinutes })
    .from(hrShifts)
    .where(and(eq(hrShifts.employeeId, employeeId), eq(hrShifts.locationId, locationId), eq(hrShifts.status, "published"), lt(hrShifts.startsAt, new Date(range.end)), gt(hrShifts.endsAt, new Date(range.start))));
  const chambers = await chamberWindows(employeeId, locationId, range, zone, executor);
  let base = mergeIntervals([...shifts.map((s) => ({ start: s.startsAt.getTime(), end: s.endsAt.getTime() })), ...chambers]);
  // D-797: a bookable person with no published shift at the branch at all works the branch's opening hours (09:00–21:00
  // when it has none set). With HR on too, so a shop that has not made its roster yet still books; once the
  // person has a published shift there, the published shifts stay the only working time.
  if (base.length === 0 && !(await hasRoster(employeeId, locationId, executor))) {
    base = (await branchOpenWindows(locationId, range, zone, executor)) ?? defaultWorkDay(range, zone);
  }
  // A placed break is not working time.
  const breaks: Interval[] = shifts.filter((s) => s.breakStartsAt && s.breakMinutes > 0).map((s) => ({ start: s.breakStartsAt!.getTime(), end: s.breakStartsAt!.getTime() + s.breakMinutes * MINUTE_MS }));
  if (breaks.length > 0) base = subtractIntervals(base, breaks);
  if (base.length === 0) return [];
  const rules = await executor
    .select()
    .from(employeeAvailability)
    .where(and(eq(employeeAvailability.employeeId, employeeId), eq(employeeAvailability.kind, "unavailable"), eq(employeeAvailability.status, "approved")));
  const blocked: Interval[] = [];
  const firstDay = businessDay(new Date(range.start), zone);
  const lastDay = businessDay(new Date(range.end - 1), zone);
  for (let day = firstDay, guard = 0; day <= lastDay && guard < 400; day = addDays(day, 1), guard += 1) {
    for (const rule of rules) {
      if (rule.fromDay && day < rule.fromDay) continue;
      if (rule.toDay && day > rule.toDay) continue;
      const applies = rule.day ? rule.day === day : rule.weekday === weekDayOf(day);
      if (!applies) continue;
      if (rule.fromMinute === null || rule.toMinute === null) blocked.push({ start: dayStart(day, zone).getTime(), end: dayEnd(day, zone).getTime() + 1 });
      else {
        const start = instantAtMinute(day, rule.fromMinute, zone).getTime();
        const end = rule.toMinute > rule.fromMinute ? instantAtMinute(day, rule.toMinute, zone).getTime() : instantAtMinute(addDays(day, 1), rule.toMinute, zone).getTime();
        blocked.push({ start, end });
      }
    }
  }
  return subtractIntervals(base, blocked);
}

/** D-797: the working day a shop without HR and without opening hours books in: 09:00 to 21:00, every day of `range`. */
export const DEFAULT_WORK_DAY = { fromMinute: 9 * 60, toMinute: 21 * 60 } as const;

async function hasRoster(employeeId: string, locationId: string, executor: Executor): Promise<boolean> {
  const [row] = await executor
    .select({ id: hrShifts._id })
    .from(hrShifts)
    .where(and(eq(hrShifts.employeeId, employeeId), eq(hrShifts.locationId, locationId), eq(hrShifts.status, "published")))
    .limit(1);
  return Boolean(row);
}

function defaultWorkDay(range: Interval, zone: string): Interval[] {
  const out: Interval[] = [];
  const lastDay = businessDay(new Date(range.end - 1), zone);
  for (let day = businessDay(new Date(range.start), zone), guard = 0; day <= lastDay && guard < 400; day = addDays(day, 1), guard += 1) {
    out.push({ start: instantAtMinute(day, DEFAULT_WORK_DAY.fromMinute, zone).getTime(), end: instantAtMinute(day, DEFAULT_WORK_DAY.toMinute, zone).getTime() });
  }
  return out;
}

/**
 * The branch's opening hours inside `range`, or null for "all day" (a branch with no hours set narrows nothing). CG3 W4-T7
 * (G18.4, OPS-T7): read from `locations.opening_hours` in the branch's own clock (`../locations/opening-hours-store.ts`).
 */
export async function branchOpenWindows(locationId: string, range: Interval, zone: string, executor: Executor = getDb()): Promise<Interval[] | null> {
  return branchOpeningWindows(locationId, range, zone, executor);
}

// ── Busy time ────────────────────────────────────────────────────────────────────────────────

export interface BusyRow extends BusyItem {
  employeeId: string | null;
  resourceId: string | null;
}

/** The live items that touch [from, to): their busy windows with who and which resource. */
export async function busyItemsIn(range: Interval, locationId: string | null, exceptAppointmentId: string | null, executor: Executor = getDb()): Promise<BusyRow[]> {
  const rows = await executor
    .select({
      appointmentId: appointmentItems.appointmentId,
      productId: appointmentItems.productId,
      employeeId: appointmentItems.employeeId,
      resourceId: appointmentItems.resourceId,
      startsAt: appointmentItems.startsAt,
      endsAt: appointmentItems.endsAt,
      busyFrom: appointmentItems.busyFrom,
      busyUntil: appointmentItems.busyUntil,
    })
    .from(appointmentItems)
    .innerJoin(appointments, eq(appointments._id, appointmentItems.appointmentId))
    .where(
      and(
        inArray(appointments.status, [...APPOINTMENT_HOLDING_STATUSES]),
        lt(appointmentItems.busyFrom, new Date(range.end)),
        gt(appointmentItems.busyUntil, new Date(range.start)),
        locationId ? eq(appointments.locationId, locationId) : undefined,
        exceptAppointmentId ? ne(appointments._id, exceptAppointmentId) : undefined,
      ),
    );
  return rows.map((row) => ({
    appointmentId: row.appointmentId,
    productId: row.productId,
    employeeId: row.employeeId ?? null,
    resourceId: row.resourceId ?? null,
    startsAt: row.startsAt.getTime(),
    endsAt: row.endsAt.getTime(),
    busyFrom: row.busyFrom.getTime(),
    busyUntil: row.busyUntil.getTime(),
  }));
}

/** Resources of the branch a service may use for one need (a named one, or any of a type), bookable ones only. */
export async function candidateResources(locationId: string, need: ServicePlan["needs"][number], executor: Executor = getDb()): Promise<ResourceRow[]> {
  const rows = await executor
    .select()
    .from(resources)
    .where(and(eq(resources.locationId, locationId), eq(resources.isBookable, true), need.resourceId ? eq(resources._id, need.resourceId) : eq(resources.resourceType, need.resourceType ?? "")))
    .orderBy(asc(resources.name));
  return rows;
}

/**
 * Picks the resources one service takes at [busyFrom, busyUntil): for each need, `quantity` distinct resources with room
 * (capacity less the uses overlapping, and not blocked). null when a need cannot be met.
 */
export function pickResources(
  needs: ServicePlan["needs"],
  candidates: ReadonlyArray<ResourceRow[]>,
  busy: readonly BusyRow[],
  window: Interval,
  zone: string,
  preferred: string | null = null,
): string[] | null {
  const chosen: string[] = [];
  for (let index = 0; index < needs.length; index += 1) {
    const need = needs[index]!;
    let found = 0;
    const pool = [...(candidates[index] ?? [])].sort((a, b) => Number(b._id === preferred) - Number(a._id === preferred));
    for (const resource of pool) {
      if (chosen.includes(resource._id)) continue;
      const uses: Interval[] = busy.filter((b) => b.resourceId === resource._id).map((b) => ({ start: b.busyFrom, end: b.busyUntil }));
      const blocks = blockIntervals(resource.blocks ?? [], window, zone);
      if (blocks.some((block) => block.start < window.end && block.end > window.start)) continue;
      if (!fitsCapacity(uses, window, resource.capacity)) continue;
      chosen.push(resource._id);
      found += 1;
      if (found >= need.quantity) break;
    }
    if (found < need.quantity) return null;
  }
  return chosen;
}

// ── findSlots ────────────────────────────────────────────────────────────────────────────────

export class SlotRangeError extends Error {}

/** The free times of a service, day by day (F1 step 1). Never more than 62 days at once. */
export async function findSlots(input: SlotQueryInput, executor: Executor = getDb()): Promise<{ zone: string; days: DaySlots[]; plan: ServicePlan | null }> {
  const zone = await appointmentZone(input.locationId);
  const plan = await readServicePlan(input.productId, executor);
  if (!plan || (input.online && !plan.bookableOnline)) return { zone, days: [], plan: null };
  const settings = await readAppointmentSettings();
  const now = input.now ?? new Date();
  const notBefore = now.getTime() + (input.ignoreNotice ? 0 : settings.minNoticeHours * HOUR_MS);
  const lastStart = now.getTime() + settings.maxAheadDays * 24 * HOUR_MS;
  const spanDays = Math.round((Date.parse(`${input.toDay}T00:00:00Z`) - Date.parse(`${input.fromDay}T00:00:00Z`)) / 86_400_000) + 1;
  if (!(spanDays >= 1) || spanDays > 62) throw new SlotRangeError("Ask for at most 62 days at once");
  const range: Interval = { start: dayStart(input.fromDay, zone).getTime(), end: dayEnd(input.toDay, zone).getTime() + 1 };
  const people = await bookablePeople({ locationId: input.locationId, plan, online: input.online ?? false, employeeId: input.employeeId ?? null }, executor);
  const [product] = await executor.select({ price: products.price }).from(products).where(eq(products._id, input.productId)).limit(1);
  const listPrice = product?.price ?? 0;
  if (people.length === 0) return { zone, days: emptyDays(input.fromDay, spanDays), plan };
  const open = await branchOpenWindows(input.locationId, range, zone, executor);
  const busy = await busyItemsIn({ start: range.start - 24 * HOUR_MS, end: range.end + 24 * HOUR_MS }, input.locationId, input.exceptAppointmentId ?? null, executor);
  const resourceCandidates = await Promise.all(
    plan.needs.map(async (need) => {
      const all = await candidateResources(input.locationId, need, executor);
      return input.resourceId && all.some((r) => r._id === input.resourceId) ? all.filter((r) => r._id === input.resourceId) : all;
    }),
  );
  if (plan.needs.some((_, i) => (resourceCandidates[i] ?? []).length === 0)) return { zone, days: emptyDays(input.fromDay, spanDays), plan };
  // The services after the first; one that no one can take here leaves no free time.
  const rest = await chainSteps(input, range, zone, open, executor);
  if (rest === null) return { zone, days: emptyDays(input.fromDay, spanDays), plan };
  const chainEnds = new Map<number, boolean>();
  const fitsChain = (end: number) => {
    if (rest.length === 0) return true;
    const known = chainEnds.get(end);
    if (known !== undefined) return known;
    const fits = chainFits(end, rest, busy, zone);
    chainEnds.set(end, fits);
    return fits;
  };
  const offDuty = new Map<string, string[]>();

  const starts = new Map<number, Slot>();
  for (const person of people) {
    const { durationMinutes, price } = serviceFor(plan, person.levelId, listPrice);
    const shifts = await workWindows(person.employeeId, input.locationId, range, zone, executor);
    const work = open ? intersectIntervals(shifts, open) : shifts;
    if (!input.online) {
      for (const { day } of emptyDays(input.fromDay, spanDays)) {
        const span: Interval = { start: dayStart(day, zone).getTime(), end: dayEnd(day, zone).getTime() + 1 };
        if (intersectIntervals(work, [span]).length === 0) (offDuty.get(day) ?? offDuty.set(day, []).get(day)!).push(person.name);
      }
    }
    const mine = busy.filter((b) => b.employeeId === person.employeeId);
    const classes = plan.capacity > 1 ? mine.filter((b) => b.productId === plan.productId) : [];
    // A class's own sessions with a seat left stay open to join; everything else of theirs is busy.
    const joinable = classes.filter((b) => personCanTake(mine, { productId: plan.productId, startsAt: b.startsAt, endsAt: b.endsAt, busyFrom: b.busyFrom, busyUntil: b.busyUntil, capacity: plan.capacity }) && b.endsAt - b.startsAt === durationMinutes * MINUTE_MS);
    const joinableKeys = new Set(joinable.map((b) => `${b.startsAt}:${b.endsAt}`));
    const blockers: Interval[] = mine.filter((b) => !(joinableKeys.has(`${b.startsAt}:${b.endsAt}`) && b.productId === plan.productId)).map((b) => ({ start: b.busyFrom, end: b.busyUntil }));
    const free = subtractIntervals(work, blockers);
    const day0 = dayStart(input.fromDay, zone).getTime();
    const candidates = slotStarts({ free, lengthMinutes: durationMinutes, bufferBeforeMinutes: plan.bufferBeforeMinutes, bufferAfterMinutes: plan.bufferAfterMinutes, stepMinutes: settings.stepMinutes, origin: day0, notBefore, notAfter: lastStart });
    for (const start of joinable.map((b) => b.startsAt)) if (start >= notBefore && start <= lastStart && !candidates.includes(start)) candidates.push(start);
    for (const start of candidates) {
      const end = start + durationMinutes * MINUTE_MS;
      const window = busyWindow(new Date(start), new Date(end), plan.bufferBeforeMinutes, plan.bufferAfterMinutes);
      const w: Interval = { start: window.busyFrom.getTime(), end: window.busyUntil.getTime() };
      const picked = plan.needs.length === 0 ? [] : pickResources(plan.needs, resourceCandidates, busy, w, zone, input.resourceId ?? null);
      if (!picked) continue;
      if (!fitsChain(end)) continue;
      const existing = starts.get(start);
      if (existing) existing.employeeIds.push(person.employeeId);
      else
        starts.set(start, {
          startsAt: new Date(start),
          endsAt: new Date(end),
          employeeId: person.employeeId,
          employeeIds: [person.employeeId],
          resourceIds: picked,
          durationMinutes,
          price,
          timeOfDay: timeOfDayOf(businessMinuteOfDay(new Date(start), zone)),
        });
    }
  }
  const byDay = new Map<string, Slot[]>();
  for (const slot of [...starts.values()].sort((a, b) => a.startsAt.getTime() - b.startsAt.getTime())) {
    const day = businessDay(slot.startsAt, zone);
    (byDay.get(day) ?? byDay.set(day, []).get(day)!).push(slot);
  }
  return {
    zone,
    days: emptyDays(input.fromDay, spanDays).map((d) => ({ day: d.day, slots: byDay.get(d.day) ?? [], ...(input.online ? {} : { offDuty: offDuty.get(d.day) ?? [] }) })),
    plan,
  };
}

/** One later service of a multi-service booking, read once for the whole range. */
export interface ChainStep {
  plan: ServicePlan;
  people: Array<{ employeeId: string; durationMinutes: number; work: Interval[] }>;
  resourceCandidates: ResourceRow[][];
}

/** The services after the first, each with who can take it and when they work; null when one cannot be booked here. */
async function chainSteps(input: SlotQueryInput, range: Interval, zone: string, open: Interval[] | null, executor: Executor): Promise<ChainStep[] | null> {
  const steps: ChainStep[] = [];
  for (const item of (input.items ?? []).slice(1)) {
    const plan = await readServicePlan(item.productId, executor);
    if (!plan || (input.online && !plan.bookableOnline)) return null;
    const people = await bookablePeople({ locationId: input.locationId, plan, online: input.online ?? false, employeeId: item.employeeId ?? null }, executor);
    if (people.length === 0) return null;
    const resourceCandidates = await Promise.all(plan.needs.map((need) => candidateResources(input.locationId, need, executor)));
    if (plan.needs.some((_, i) => (resourceCandidates[i] ?? []).length === 0)) return null;
    const withWork: ChainStep["people"] = [];
    for (const person of people) {
      const shifts = await workWindows(person.employeeId, input.locationId, { start: range.start, end: range.end + 24 * HOUR_MS }, zone, executor);
      withWork.push({ employeeId: person.employeeId, durationMinutes: serviceFor(plan, person.levelId, 0).durationMinutes, work: open ? intersectIntervals(shifts, open) : shifts });
    }
    steps.push({ plan, people: withWork, resourceCandidates });
  }
  return steps;
}

/**
 * Whether the later services fit back to back from `from`: for each, someone who works the whole of it, has no other
 * appointment over it with its buffers, and the resources it needs have room (the checks `checkPlanItem` runs on create).
 */
export function chainFits(from: number, steps: readonly ChainStep[], busy: readonly BusyRow[], zone: string): boolean {
  let cursor = from;
  for (const step of steps) {
    let next: number | null = null;
    for (const person of step.people) {
      const end = cursor + person.durationMinutes * MINUTE_MS;
      const covered = intersectIntervals(person.work, [{ start: cursor, end }]).reduce((sum, i) => sum + (i.end - i.start), 0);
      if (covered < end - cursor) continue;
      const window = busyWindow(new Date(cursor), new Date(end), step.plan.bufferBeforeMinutes, step.plan.bufferAfterMinutes);
      const w: Interval = { start: window.busyFrom.getTime(), end: window.busyUntil.getTime() };
      const mine = busy.filter((b) => b.employeeId === person.employeeId);
      if (!personCanTake(mine, { productId: step.plan.productId, startsAt: cursor, endsAt: end, busyFrom: w.start, busyUntil: w.end, capacity: step.plan.capacity })) continue;
      if (step.plan.needs.length > 0 && !pickResources(step.plan.needs, step.resourceCandidates, busy, w, zone)) continue;
      next = end;
      break;
    }
    if (next === null) return false;
    cursor = next;
  }
  return true;
}

function emptyDays(fromDay: string, count: number): DaySlots[] {
  return Array.from({ length: count }, (_, i) => ({ day: addDays(fromDay, i), slots: [] }));
}

/** The next day with a free time after `fromDay`, within `ahead` days (SV7 "Next free"). */
export async function nextFreeSlot(input: Omit<SlotQueryInput, "toDay"> & { ahead?: number }, executor: Executor = getDb()): Promise<Slot | null> {
  const ahead = Math.min(input.ahead ?? 60, 60);
  const result = await findSlots({ ...input, toDay: addDays(input.fromDay, ahead) }, executor);
  for (const day of result.days) if (day.slots[0]) return day.slots[0];
  return null;
}

// ── checkPlan (inside the write's transaction) ─────────────────────────────────────────────────

export interface PlanItem {
  productId: string;
  employeeId: string | null;
  resourceIds: string[];
  startsAt: Date;
  endsAt: Date;
  busyFrom: Date;
  busyUntil: Date;
  capacity: number;
  needs: ServicePlan["needs"];
}

export interface PlanProblem {
  code: "NOT_WORKING" | "PERSON_BUSY" | "RESOURCE_FULL" | "RESOURCE_BLOCKED" | "NO_RESOURCE";
  message: string;
  details?: Record<string, unknown>;
}

/** Why a concrete plan cannot be booked, or null when it can. Reads the rows in the caller's transaction (the guard rows are raised first). */
export async function checkPlanItem(
  item: PlanItem,
  context: { locationId: string; zone: string; exceptAppointmentId?: string | null; names: ReadonlyMap<string, string>; resourceNames: ReadonlyMap<string, string>; time: (date: Date) => string },
  executor: Executor,
): Promise<PlanProblem | null> {
  const window: Interval = { start: item.busyFrom.getTime(), end: item.busyUntil.getTime() };
  const busy = await busyItemsIn({ start: window.start, end: window.end }, null, context.exceptAppointmentId ?? null, executor);
  if (item.employeeId) {
    const span = { start: item.startsAt.getTime(), end: item.endsAt.getTime() };
    const shifts = await workWindows(item.employeeId, context.locationId, span, context.zone, executor);
    const open = await branchOpenWindows(context.locationId, span, context.zone, executor);
    const work = open ? intersectIntervals(shifts, open) : shifts;
    const covered = intersectIntervals(work, [span]);
    const coveredMs = covered.reduce((sum, i) => sum + (i.end - i.start), 0);
    if (coveredMs < item.endsAt.getTime() - item.startsAt.getTime()) {
      const name = context.names.get(item.employeeId) ?? "This person";
      return { code: "NOT_WORKING", message: `${name} is not working at ${context.time(item.startsAt)}`, details: { employeeId: item.employeeId } };
    }
    const mine = busy.filter((b) => b.employeeId === item.employeeId);
    if (!personCanTake(mine, { productId: item.productId, startsAt: item.startsAt.getTime(), endsAt: item.endsAt.getTime(), busyFrom: window.start, busyUntil: window.end, capacity: item.capacity })) {
      const name = context.names.get(item.employeeId) ?? "This person";
      // The time named is the other appointment's, not the one being booked or moved.
      const clash = mine.filter((b) => b.busyFrom < window.end && b.busyUntil > window.start).sort((a, b) => a.startsAt - b.startsAt)[0];
      const at = clash ? new Date(clash.startsAt) : item.startsAt;
      return { code: "PERSON_BUSY", message: `${name} has an appointment at ${context.time(at)}`, details: { employeeId: item.employeeId, ...(clash ? { appointmentId: clash.appointmentId } : {}) } };
    }
  }
  for (const resourceId of item.resourceIds) {
    const [resource] = await executor.select().from(resources).where(eq(resources._id, resourceId)).limit(1);
    if (!resource || !resource.isBookable || resource.locationId !== context.locationId) return { code: "NO_RESOURCE", message: "That resource cannot be booked", details: { resourceId } };
    const name = context.resourceNames.get(resourceId) ?? resource.name;
    if (blockIntervals(resource.blocks ?? [], window, context.zone).some((block) => block.start < window.end && block.end > window.start)) return { code: "RESOURCE_BLOCKED", message: `${name} is blocked at ${context.time(item.startsAt)}`, details: { resourceId } };
    const uses: Interval[] = busy.filter((b) => b.resourceId === resourceId).map((b) => ({ start: b.busyFrom, end: b.busyUntil }));
    if (!fitsCapacity(uses, window, resource.capacity)) return { code: "RESOURCE_FULL", message: `${name} is full at ${context.time(item.startsAt)}`, details: { resourceId } };
  }
  return null;
}
