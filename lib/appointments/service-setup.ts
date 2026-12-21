import { and, asc, eq, inArray, sql } from "drizzle-orm";
import { getDb } from "@/lib/pg/client";
import {
  appointmentItems,
  appointments,
  doctorProfiles,
  products,
  resources,
  serviceLevelPrices,
  serviceResources,
  serviceSettings,
  staffServiceLevels,
  staffSkills,
  employees,
  employeeLocations,
  type ResourceBlockJson,
  type ServiceDepositKind,
} from "@/lib/pg/schema";
import { sqlState, withTransaction, type Tx } from "@/lib/pg/transaction";
import { ConflictError, NotFoundError, ValidationError } from "@/lib/api/errors";
import { newId, isValidId } from "@/lib/ids";
import { assertAppointmentBranch, assertAppointmentsOnPlan, assertId, APPOINTMENT_KEYS, requireAppointmentKey, type AppointmentActor } from "./appointment-actor";
import { auditAppointment } from "./appointment-audit";
import { readAppointmentSettings } from "./appointment-config";

/**
 * CG3 W3-T3 (design/SV.md SV1 to SV3): the set-up appointments run on, all under `appointments.settings`:
 *
 * - SV1 a service's booking fields (`service_settings`, its prices by staff level, what it needs: `service_resources`);
 *   only a product of kind `service` is bookable.
 * - SV2 resources (rooms, chairs, equipment) with a capacity, and the times blocked on them.
 * - SV3 who can be booked: a level, bookable, bookable online, the services they do and their skills; working hours
 *   stay in HR shifts (`hr_shifts`, `employee_availability`).
 */

const BLOCK_REASON_MAX = 120;
const MAX_SKILLS_PER_SERVICE = 20;
const MAX_RESOURCE_ROWS = 20;

function mayConfigure(actor: AppointmentActor): void {
  requireAppointmentKey(actor, APPOINTMENT_KEYS.settings, "You cannot change how appointments are set up");
}

// ── SV1 ───────────────────────────────────────────────────────────────────────────────────────

export interface ServiceBookingInput {
  isBookable: boolean;
  durationMinutes: number;
  bufferBeforeMinutes: number;
  bufferAfterMinutes: number;
  capacity: number;
  colour?: string | null;
  skillsNeeded: string[];
  levelPricing: boolean;
  /** Price and length by staff level (the settings' level ids); only used with `levelPricing`. */
  levelPrices: Array<{ levelId: string; price: number; durationMinutes: number | null }>;
  bookableOnline: boolean;
  deposit: { kind: ServiceDepositKind; value: number | null };
  /** What it needs: one resource or one of a type, and how many. */
  resources: Array<{ resourceId?: string | null; resourceType?: string | null; quantity: number }>;
}

export interface ServiceBookingView extends Omit<ServiceBookingInput, "colour" | "resources"> {
  productId: string;
  productName: string;
  price: number;
  /** Always answered: null when none is set (the input may leave it out). */
  colour: string | null;
  /** What it needs, each field answered (null: not that way). */
  resources: Array<{ resourceId: string | null; resourceType: string | null; quantity: number }>;
}

const COLOUR = /^[#a-zA-Z0-9_-]{1,16}$/;

function bookingView(
  product: { id: string; name: string; price: number },
  row: typeof serviceSettings.$inferSelect | undefined,
  prices: Array<typeof serviceLevelPrices.$inferSelect>,
  needs: Array<typeof serviceResources.$inferSelect>,
): ServiceBookingView {
  return {
    productId: product.id,
    productName: product.name,
    price: product.price,
    isBookable: row?.isBookable ?? false,
    durationMinutes: row?.durationMinutes ?? 30,
    bufferBeforeMinutes: row?.bufferBeforeMinutes ?? 0,
    bufferAfterMinutes: row?.bufferAfterMinutes ?? 0,
    capacity: row?.capacity ?? 1,
    colour: row?.colour ?? null,
    skillsNeeded: row?.skillsNeeded ?? [],
    levelPricing: row?.levelPricing ?? false,
    levelPrices: prices.map((p) => ({ levelId: p.levelId, price: p.price, durationMinutes: p.durationMinutes ?? null })),
    // A service not set up yet is shown on the booking page once made bookable (as the starter services are).
    bookableOnline: row?.bookableOnline ?? true,
    deposit: { kind: row?.depositKind ?? "none", value: row?.depositValue ?? null },
    resources: needs.map((n) => ({ resourceId: n.resourceId ?? null, resourceType: n.resourceType ?? null, quantity: n.quantity })),
  };
}

export async function readServiceBooking(productId: string): Promise<ServiceBookingView | null> {
  const id = assertId(productId, "productId");
  const db = getDb();
  const [product] = await db.select({ id: products._id, name: products.name, price: products.price, kind: products.kind }).from(products).where(eq(products._id, id)).limit(1);
  if (!product || product.kind !== "service") return null;
  const [row] = await db.select().from(serviceSettings).where(eq(serviceSettings.productId, id)).limit(1);
  const prices = await db.select().from(serviceLevelPrices).where(eq(serviceLevelPrices.productId, id));
  const needs = await db.select().from(serviceResources).where(eq(serviceResources.productId, id)).orderBy(asc(serviceResources.createdAt));
  return bookingView(product, row, prices, needs);
}

export async function getServiceBooking(actor: AppointmentActor, productId: string): Promise<ServiceBookingView> {
  await assertAppointmentsOnPlan();
  requireAppointmentKey(actor, APPOINTMENT_KEYS.view, "You cannot see appointments");
  const view = await readServiceBooking(productId);
  if (!view) throw new NotFoundError("Service");
  return view;
}

/** Saves a service's booking fields, its level prices and what it needs, whole (SV1). */
export async function saveServiceBooking(actor: AppointmentActor, productId: string, input: ServiceBookingInput): Promise<ServiceBookingView> {
  await assertAppointmentsOnPlan();
  mayConfigure(actor);
  const id = assertId(productId, "productId");
  const db = getDb();
  const [product] = await db.select({ id: products._id, name: products.name, kind: products.kind }).from(products).where(eq(products._id, id)).limit(1);
  if (!product) throw new NotFoundError("Service");
  if (product.kind !== "service") throw new ValidationError({ productId: ["Only a service can be booked"] });
  if (!Number.isInteger(input.durationMinutes) || input.durationMinutes < 5 || input.durationMinutes > 480 || input.durationMinutes % 5 !== 0) throw new ValidationError({ durationMinutes: ["Duration must be at least 5 minutes, in steps of 5"] });
  for (const field of ["bufferBeforeMinutes", "bufferAfterMinutes"] as const) {
    if (!Number.isInteger(input[field]) || input[field] < 0 || input[field] > 240) throw new ValidationError({ [field]: ["Buffers are 0 to 240 minutes"] });
  }
  if (!Number.isInteger(input.capacity) || input.capacity < 1 || input.capacity > 200) throw new ValidationError({ capacity: ["Customers at once is 1 to 200"] });
  if (input.colour && !COLOUR.test(input.colour)) throw new ValidationError({ colour: ["Not a colour"] });
  const skills = [...new Set(input.skillsNeeded.map((s) => s.trim()).filter(Boolean))].slice(0, MAX_SKILLS_PER_SERVICE);
  const { kind, value } = input.deposit;
  if (kind === "none" ? value !== null && value !== undefined : !(typeof value === "number" && value > 0) || (kind === "percent" && value! > 100)) throw new ValidationError({ deposit: [kind === "percent" ? "A percent between 0 and 100" : "Give the deposit amount"] });
  const settings = await readAppointmentSettings();
  const levelIds = new Set(settings.levels.map((level) => level.id));
  const levelPrices = input.levelPricing ? input.levelPrices : [];
  for (const price of levelPrices) {
    if (!levelIds.has(price.levelId)) throw new ValidationError({ levelPrices: ["Choose a level from Staff and skills"] });
    if (!(price.price >= 0)) throw new ValidationError({ levelPrices: ["A price cannot be negative"] });
  }
  if (new Set(levelPrices.map((p) => p.levelId)).size !== levelPrices.length) throw new ValidationError({ levelPrices: ["A level has one price"] });
  if (input.resources.length > MAX_RESOURCE_ROWS) throw new ValidationError({ resources: [`At most ${MAX_RESOURCE_ROWS} resources`] });
  for (const need of input.resources) {
    if (Boolean(need.resourceId) === Boolean(need.resourceType)) throw new ValidationError({ resources: ["Choose a resource or a type"] });
    if (!Number.isInteger(need.quantity) || need.quantity < 1 || need.quantity > 20) throw new ValidationError({ resources: ["How many is 1 to 20"] });
    if (need.resourceId && !isValidId(need.resourceId)) throw new ValidationError({ resources: ["Not a resource"] });
  }
  const resourceIds = input.resources.flatMap((need) => (need.resourceId ? [need.resourceId] : []));
  if (resourceIds.length > 0) {
    const found = await db.select({ id: resources._id }).from(resources).where(inArray(resources._id, resourceIds));
    if (found.length !== new Set(resourceIds).size) throw new ValidationError({ resources: ["Choose a resource"] });
  }
  await withTransaction("appointments.service.save", async (tx) => {
    const values = {
      isBookable: input.isBookable,
      durationMinutes: input.durationMinutes,
      bufferBeforeMinutes: input.bufferBeforeMinutes,
      bufferAfterMinutes: input.bufferAfterMinutes,
      capacity: input.capacity,
      colour: input.colour ?? null,
      skillsNeeded: skills,
      levelPricing: input.levelPricing,
      bookableOnline: input.bookableOnline,
      depositKind: kind,
      depositValue: kind === "none" ? null : value,
    };
    await tx.insert(serviceSettings).values({ _id: newId(), productId: id, ...values }).onConflictDoUpdate({ target: [serviceSettings.productId], set: { ...values, updatedAt: sql`now()` } });
    await tx.delete(serviceLevelPrices).where(eq(serviceLevelPrices.productId, id));
    if (levelPrices.length > 0) await tx.insert(serviceLevelPrices).values(levelPrices.map((p) => ({ _id: newId(), productId: id, levelId: p.levelId, price: p.price, durationMinutes: p.durationMinutes })));
    await tx.delete(serviceResources).where(eq(serviceResources.productId, id));
    if (input.resources.length > 0) {
      await tx.insert(serviceResources).values(input.resources.map((n) => ({ _id: newId(), productId: id, resourceId: n.resourceId ?? null, resourceType: n.resourceId ? null : (n.resourceType ?? "").trim().slice(0, 40), quantity: n.quantity })));
    }
    await auditAppointment(actor, "UPDATE", { area: "service", id, name: product.name, metadata: { bookable: input.isBookable, online: input.bookableOnline, durationMinutes: input.durationMinutes } }, tx);
  });
  return (await readServiceBooking(id))!;
}

/** Every service product that is bookable, with its booking fields (the booking page and the drawer read it). */
export async function listBookableServices(options: { onlineOnly?: boolean } = {}): Promise<ServiceBookingView[]> {
  const db = getDb();
  const rows = await db
    .select({ product: { id: products._id, name: products.name, price: products.price }, settings: serviceSettings })
    .from(serviceSettings)
    .innerJoin(products, eq(products._id, serviceSettings.productId))
    .where(and(eq(serviceSettings.isBookable, true), eq(products.status, "active"), options.onlineOnly ? eq(serviceSettings.bookableOnline, true) : undefined))
    .orderBy(asc(products.name));
  if (rows.length === 0) return [];
  const ids = rows.map((row) => row.product.id);
  const prices = await db.select().from(serviceLevelPrices).where(inArray(serviceLevelPrices.productId, ids));
  const needs = await db.select().from(serviceResources).where(inArray(serviceResources.productId, ids));
  return rows.map((row) =>
    bookingView(
      row.product,
      row.settings,
      prices.filter((p) => p.productId === row.product.id),
      needs.filter((n) => n.productId === row.product.id),
    ),
  );
}

// ── SV2 ───────────────────────────────────────────────────────────────────────────────────────

export interface ResourceView {
  id: string;
  name: string;
  resourceType: string;
  locationId: string;
  capacity: number;
  colour: string | null;
  isBookable: boolean;
  blocks: ResourceBlockJson[];
  /** The services that need it by name (a type's too). */
  serviceIds: string[];
}

function resourceViewOf(row: typeof resources.$inferSelect, serviceIds: string[]): ResourceView {
  return { id: row._id, name: row.name, resourceType: row.resourceType, locationId: row.locationId, capacity: row.capacity, colour: row.colour ?? null, isBookable: row.isBookable, blocks: row.blocks ?? [], serviceIds };
}

export async function listResources(actor: AppointmentActor, query: { locationId?: string | null; resourceType?: string | null } = {}): Promise<ResourceView[]> {
  await assertAppointmentsOnPlan();
  requireAppointmentKey(actor, APPOINTMENT_KEYS.view, "You cannot see appointments");
  const db = getDb();
  const rows = await db
    .select()
    .from(resources)
    .where(and(query.locationId ? eq(resources.locationId, assertId(query.locationId, "locationId")) : undefined, query.resourceType ? eq(resources.resourceType, query.resourceType) : undefined))
    .orderBy(asc(resources.resourceType), asc(resources.name));
  const visible = rows.filter((row) => actor.scope.locationIds === null || actor.scope.locationIds.includes(row.locationId));
  if (visible.length === 0) return [];
  const needs = await db.select().from(serviceResources);
  return visible.map((row) =>
    resourceViewOf(
      row,
      needs.filter((n) => n.resourceId === row._id || (n.resourceId === null && n.resourceType === row.resourceType)).map((n) => n.productId),
    ),
  );
}

export interface ResourceInput {
  name: string;
  resourceType: string;
  locationId: string;
  capacity: number;
  colour?: string | null;
  isBookable: boolean;
  /** The services that need this very resource (replaces the list). */
  serviceIds?: string[];
}

function checkedResource(input: ResourceInput): { name: string; resourceType: string } {
  const name = input.name.trim();
  const resourceType = input.resourceType.trim();
  if (!name || name.length > 80) throw new ValidationError({ name: ["Name the resource (80 characters at most)"] });
  if (!resourceType || resourceType.length > 40) throw new ValidationError({ resourceType: ["Choose a type"] });
  if (!Number.isInteger(input.capacity) || input.capacity < 1 || input.capacity > 200) throw new ValidationError({ capacity: ["Capacity is 1 to 200"] });
  if (input.colour && !COLOUR.test(input.colour)) throw new ValidationError({ colour: ["Not a colour"] });
  return { name, resourceType };
}

async function replaceServiceLinks(tx: Tx, resourceId: string, serviceIds: readonly string[]): Promise<void> {
  const ids = [...new Set(serviceIds.map((id) => assertId(id, "serviceIds")))];
  await tx.delete(serviceResources).where(eq(serviceResources.resourceId, resourceId));
  if (ids.length > 0) await tx.insert(serviceResources).values(ids.map((productId) => ({ _id: newId(), productId, resourceId, resourceType: null, quantity: 1 })));
}

export async function createResource(actor: AppointmentActor, input: ResourceInput): Promise<ResourceView> {
  await assertAppointmentsOnPlan();
  mayConfigure(actor);
  const locationId = assertId(input.locationId, "locationId");
  assertAppointmentBranch(actor, locationId);
  const { name, resourceType } = checkedResource(input);
  const id = newId();
  try {
    await withTransaction("appointments.resource.create", async (tx) => {
      await tx.insert(resources).values({ _id: id, name, resourceType, locationId, capacity: input.capacity, colour: input.colour ?? null, isBookable: input.isBookable });
      if (input.serviceIds) await replaceServiceLinks(tx, id, input.serviceIds);
      await auditAppointment(actor, "CREATE", { area: "resource", id, name, metadata: { locationId, resourceType, capacity: input.capacity } }, tx);
    });
  } catch (error) {
    if (sqlState(error) === "23505") throw new ConflictError("A resource of this branch has that name");
    throw error;
  }
  return (await readResource(id))!;
}

export async function readResource(id: string): Promise<ResourceView | null> {
  const [row] = await getDb().select().from(resources).where(eq(resources._id, id)).limit(1);
  if (!row) return null;
  const needs = await getDb().select({ productId: serviceResources.productId }).from(serviceResources).where(eq(serviceResources.resourceId, id));
  return resourceViewOf(row, needs.map((n) => n.productId));
}

async function requireResource(actor: AppointmentActor, id: string): Promise<typeof resources.$inferSelect> {
  const [row] = await getDb().select().from(resources).where(eq(resources._id, assertId(id, "id"))).limit(1);
  if (!row) throw new NotFoundError("Resource");
  assertAppointmentBranch(actor, row.locationId);
  return row;
}

export async function updateResource(actor: AppointmentActor, id: string, input: Partial<Omit<ResourceInput, "locationId">>): Promise<ResourceView> {
  await assertAppointmentsOnPlan();
  mayConfigure(actor);
  const current = await requireResource(actor, id);
  const merged: ResourceInput = { name: input.name ?? current.name, resourceType: input.resourceType ?? current.resourceType, locationId: current.locationId, capacity: input.capacity ?? current.capacity, colour: input.colour === undefined ? current.colour : input.colour, isBookable: input.isBookable ?? current.isBookable };
  const { name, resourceType } = checkedResource(merged);
  await withTransaction("appointments.resource.update", async (tx) => {
    await tx.update(resources).set({ name, resourceType, capacity: merged.capacity, colour: merged.colour ?? null, isBookable: merged.isBookable }).where(eq(resources._id, current._id));
    if (input.serviceIds) await replaceServiceLinks(tx, current._id, input.serviceIds);
    await auditAppointment(actor, "UPDATE", { area: "resource", id: current._id, name, metadata: { capacity: merged.capacity, bookable: merged.isBookable } }, tx);
  });
  return (await readResource(current._id))!;
}

/** The future live appointments that use a resource (the "Turn off" warning's count, SV2). */
export async function futureUsesOfResource(resourceId: string, now: Date = new Date()): Promise<number> {
  const [row] = await getDb()
    .select({ count: sql<number>`count(distinct ${appointmentItems.appointmentId})`.mapWith(Number) })
    .from(appointmentItems)
    .innerJoin(appointments, eq(appointments._id, appointmentItems.appointmentId))
    .where(and(eq(appointmentItems.resourceId, resourceId), sql`${appointments.startsAt} > ${now.toISOString()}::timestamptz`, inArray(appointments.status, ["requested", "confirmed", "checked_in"])));
  return row?.count ?? 0;
}

/** Block a time on a resource (SV2): from and to are instants; a weekly block repeats on that weekday and hours. */
export async function blockResourceTime(actor: AppointmentActor, resourceId: string, input: { from: Date; to: Date; reason: string; repeat: "none" | "weekly" }): Promise<ResourceView> {
  await assertAppointmentsOnPlan();
  mayConfigure(actor);
  const resource = await requireResource(actor, resourceId);
  if (!(input.to.getTime() > input.from.getTime())) throw new ValidationError({ to: ["The end must be after the start"] });
  const reason = input.reason.trim().slice(0, BLOCK_REASON_MAX);
  if (!reason) throw new ValidationError({ reason: ["Give a reason"] });
  const block: ResourceBlockJson = { id: newId(), from: input.from.toISOString(), to: input.to.toISOString(), reason, repeat: input.repeat };
  await withTransaction("appointments.resource.block", async (tx) => {
    const [locked] = await tx.select({ blocks: resources.blocks }).from(resources).where(eq(resources._id, resource._id)).for("update").limit(1);
    const blocks = [...(locked?.blocks ?? []), block].slice(-200);
    await tx.update(resources).set({ blocks, guardVersion: sql`${resources.guardVersion} + 1` }).where(eq(resources._id, resource._id));
    await auditAppointment(actor, "UPDATE", { area: "resource", id: resource._id, name: resource.name, metadata: { event: "blocked", from: block.from, to: block.to, repeat: block.repeat } }, tx);
  });
  return (await readResource(resource._id))!;
}

export async function unblockResourceTime(actor: AppointmentActor, resourceId: string, blockId: string): Promise<ResourceView> {
  await assertAppointmentsOnPlan();
  mayConfigure(actor);
  const resource = await requireResource(actor, resourceId);
  await withTransaction("appointments.resource.unblock", async (tx) => {
    const [locked] = await tx.select({ blocks: resources.blocks }).from(resources).where(eq(resources._id, resource._id)).for("update").limit(1);
    const blocks = (locked?.blocks ?? []).filter((b) => b.id !== blockId);
    await tx.update(resources).set({ blocks }).where(eq(resources._id, resource._id));
    await auditAppointment(actor, "UPDATE", { area: "resource", id: resource._id, name: resource.name, metadata: { event: "unblocked", blockId } }, tx);
  });
  return (await readResource(resource._id))!;
}

// ── SV3 ───────────────────────────────────────────────────────────────────────────────────────

export interface StaffSetupView {
  employeeId: string;
  name: string;
  role: string | null;
  locationIds: string[];
  isBookable: boolean;
  bookableOnline: boolean;
  levelId: string | null;
  levelName: string | null;
  serviceIds: string[];
  skills: string[];
}

export async function listStaffSetup(actor: AppointmentActor, query: { locationId?: string | null } = {}): Promise<StaffSetupView[]> {
  await assertAppointmentsOnPlan();
  requireAppointmentKey(actor, APPOINTMENT_KEYS.view, "You cannot see appointments");
  const db = getDb();
  const settings = await readAppointmentSettings();
  const people = await db.select({ id: employees._id, name: employees.name, status: employees.status, home: employees.homeLocationId }).from(employees).where(eq(employees.status, "active")).orderBy(asc(employees.name));
  if (people.length === 0) return [];
  const ids = people.map((p) => p.id);
  const [levels, skills, places, doctors] = await Promise.all([
    db.select().from(staffServiceLevels).where(inArray(staffServiceLevels.employeeId, ids)),
    db.select().from(staffSkills).where(inArray(staffSkills.employeeId, ids)),
    db.select({ employeeId: employeeLocations.employeeId, locationId: employeeLocations.locationId }).from(employeeLocations).where(inArray(employeeLocations.employeeId, ids)),
    // CLN-A (D-941): a doctor's chamber branches are theirs too (an active profile), as the slot engine counts them.
    db.select({ employeeId: doctorProfiles.employeeId, chambers: doctorProfiles.chambers }).from(doctorProfiles).where(and(inArray(doctorProfiles.employeeId, ids), eq(doctorProfiles.isActive, true))),
  ]);
  const wanted = query.locationId ? assertId(query.locationId, "locationId") : null;
  return people
    .map((person): StaffSetupView => {
      const level = levels.find((l) => l.employeeId === person.id);
      const mine = skills.filter((s) => s.employeeId === person.id);
      return {
        employeeId: person.id,
        name: person.name,
        role: null,
        // HR's branches: the home branch first, then the others (employee_locations holds only the others).
        locationIds: [
          ...new Set([
            ...(person.home ? [person.home] : []),
            ...places.filter((p) => p.employeeId === person.id).map((p) => p.locationId),
            ...doctors.filter((d) => d.employeeId === person.id).flatMap((d) => d.chambers.map((sitting) => sitting.locationId)),
          ]),
        ],
        isBookable: level?.isBookable ?? false,
        bookableOnline: level?.bookableOnline ?? true,
        levelId: level?.levelId ?? null,
        levelName: settings.levels.find((l) => l.id === level?.levelId)?.name ?? null,
        serviceIds: mine.filter((s) => s.kind === "service" && s.productId).map((s) => s.productId!),
        skills: mine.filter((s) => s.kind === "skill" && s.skill).map((s) => s.skill!),
      };
    })
    .filter((view) => (wanted ? view.locationIds.includes(wanted) : view.locationIds.some((id) => actor.scope.locationIds === null || actor.scope.locationIds.includes(id)) || view.locationIds.length === 0));
}

export interface StaffSetupInput {
  isBookable?: boolean;
  bookableOnline?: boolean;
  levelId?: string | null;
  serviceIds?: string[];
  skills?: string[];
}

async function saveOneStaff(tx: Tx, employeeId: string, input: StaffSetupInput, levelIds: ReadonlySet<string>): Promise<void> {
  if (input.levelId && !levelIds.has(input.levelId)) throw new ValidationError({ levelId: ["Choose a level from Manage levels"] });
  const set: Partial<typeof staffServiceLevels.$inferInsert> = {};
  if (input.isBookable !== undefined) set.isBookable = input.isBookable;
  if (input.bookableOnline !== undefined) set.bookableOnline = input.bookableOnline;
  if (input.levelId !== undefined) set.levelId = input.levelId;
  await tx
    .insert(staffServiceLevels)
    .values({ _id: newId(), employeeId, isBookable: input.isBookable ?? false, bookableOnline: input.bookableOnline ?? true, levelId: input.levelId ?? null })
    .onConflictDoUpdate({ target: [staffServiceLevels.employeeId], set: { ...set, updatedAt: sql`now()` } });
  if (input.serviceIds) {
    await tx.delete(staffSkills).where(and(eq(staffSkills.employeeId, employeeId), eq(staffSkills.kind, "service")));
    const unique = [...new Set(input.serviceIds.map((id) => assertId(id, "serviceIds")))];
    if (unique.length > 0) await tx.insert(staffSkills).values(unique.map((productId) => ({ _id: newId(), employeeId, kind: "service" as const, productId, skill: null })));
  }
  if (input.skills) {
    await tx.delete(staffSkills).where(and(eq(staffSkills.employeeId, employeeId), eq(staffSkills.kind, "skill")));
    // One skill per name whatever its case, spelled as first typed ("Colour", then "colour": Colour).
    const firstSpelling = new Map<string, string>();
    for (const typed of input.skills.map((s) => s.trim()).filter(Boolean)) if (!firstSpelling.has(typed.toLowerCase())) firstSpelling.set(typed.toLowerCase(), typed.slice(0, 60));
    const names = [...firstSpelling.values()];
    if (names.length > 0) await tx.insert(staffSkills).values(names.map((skill) => ({ _id: newId(), employeeId, kind: "skill" as const, skill, productId: null })));
  }
}

/** Saves one person's appointment set-up (SV3 "Edit"). */
export async function saveStaffSetup(actor: AppointmentActor, employeeId: string, input: StaffSetupInput): Promise<StaffSetupView> {
  const [view] = await saveStaffMatrix(actor, [{ employeeId, ...input }]);
  return view!;
}

/** Saves several people at once (SV3 "Matrix": the sticky save bar). */
export async function saveStaffMatrix(actor: AppointmentActor, changes: Array<StaffSetupInput & { employeeId: string }>): Promise<StaffSetupView[]> {
  await assertAppointmentsOnPlan();
  mayConfigure(actor);
  if (changes.length === 0) return [];
  if (changes.length > 500) throw new ValidationError({ changes: ["At most 500 people at once"] });
  const ids = changes.map((c) => assertId(c.employeeId, "employeeId"));
  const found = await getDb().select({ id: employees._id }).from(employees).where(inArray(employees._id, ids));
  if (found.length !== new Set(ids).size) throw new NotFoundError("Employee");
  const settings = await readAppointmentSettings();
  const levelIds = new Set(settings.levels.map((level) => level.id));
  await withTransaction("appointments.staff.save", async (tx) => {
    for (const change of changes) {
      await saveOneStaff(tx, change.employeeId.toLowerCase(), change, levelIds);
      await auditAppointment(actor, "UPDATE", { area: "staff", id: change.employeeId.toLowerCase(), metadata: { bookable: change.isBookable, online: change.bookableOnline, services: change.serviceIds?.length, skills: change.skills?.length } }, tx);
    }
  });
  const all = await listStaffSetup(actor);
  return all.filter((view) => ids.includes(view.employeeId));
}

/** The skills named so far (SV1's "Skills needed" suggestions). */
export async function listSkillNames(): Promise<string[]> {
  const rows = await getDb().selectDistinct({ skill: staffSkills.skill }).from(staffSkills).where(eq(staffSkills.kind, "skill"));
  const fromServices = await getDb().select({ skills: serviceSettings.skillsNeeded }).from(serviceSettings);
  const names = new Set<string>(rows.flatMap((r) => (r.skill ? [r.skill] : [])));
  for (const row of fromServices) for (const skill of row.skills ?? []) names.add(skill);
  return [...names].sort((a, b) => a.localeCompare(b));
}
