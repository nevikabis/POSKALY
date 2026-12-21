import { and, asc, eq, ne, sql } from "drizzle-orm";
import { getDb } from "@/lib/pg/client";
import {
  locations,
  queueBranchSettings,
  queueCounters,
  queueServices,
  type QueueCounterStatus,
  type QueueServiceStatus,
} from "@/lib/pg/schema";
import { withTransaction, type Executor } from "@/lib/pg/transaction";
import { assertLocationAccess, type LocationScope } from "@/lib/access/scope";
import { ConflictError, NotFoundError, ValidationError } from "@/lib/api/errors";
import { audit, type AuditContext } from "@/lib/audit";
import { isValidId } from "@/lib/ids";
import { isClockTime, QUEUE_LIMITS } from "./queue-values";

/**
 * CG3 W4-T8 (OPS-D4): a branch's queue set-up: its settings, services (a letter each) and counters. `queue.manage`
 * and the plan feature `queue_tickets` (the contracts' gate); the branch must be in the member's scope. Services and
 * counters are archived, never deleted (their tickets keep pointing at them).
 */

export interface QueueSettingsView {
  locationId: string;
  resetAt: string;
  askPhone: boolean;
  printTickets: boolean;
  printerId: string | null;
  ticketHeader: string;
  ticketFooter: string;
  speakNumbers: boolean;
  voiceLanguage: string | null;
  noShowMinutes: number;
  maxRecalls: number;
}

export interface ServiceView {
  id: string;
  locationId: string;
  letter: string;
  name: string;
  avgMinutes: number;
  colour: string | null;
  note: string | null;
  status: QueueServiceStatus;
  position: number;
}

export interface CounterView {
  id: string;
  locationId: string;
  name: string;
  boardLabel: string;
  serviceIds: string[];
  status: QueueCounterStatus;
  staffId: string | null;
}

const DEFAULT_SETTINGS = (locationId: string): QueueSettingsView => ({
  locationId,
  resetAt: "00:00",
  askPhone: false,
  printTickets: false,
  printerId: null,
  ticketHeader: "",
  ticketFooter: "",
  speakNumbers: true,
  voiceLanguage: null,
  noShowMinutes: 3,
  maxRecalls: 2,
});

const settingsViewOf = (row: typeof queueBranchSettings.$inferSelect): QueueSettingsView => ({
  locationId: row.locationId,
  resetAt: row.resetAt,
  askPhone: row.askPhone,
  printTickets: row.printTickets,
  printerId: row.printerId,
  ticketHeader: row.ticketHeader ?? "",
  ticketFooter: row.ticketFooter ?? "",
  speakNumbers: row.speakNumbers,
  voiceLanguage: row.voiceLanguage,
  noShowMinutes: row.noShowMinutes,
  maxRecalls: row.maxRecalls,
});

export const serviceViewOf = (row: typeof queueServices.$inferSelect): ServiceView => ({
  id: row._id,
  locationId: row.locationId,
  letter: row.letter,
  name: row.name,
  avgMinutes: row.avgMinutes,
  colour: row.colour,
  note: row.note,
  status: row.status,
  position: row.position,
});

export const counterViewOf = (row: typeof queueCounters.$inferSelect): CounterView => ({
  id: row._id,
  locationId: row.locationId,
  name: row.name,
  boardLabel: row.boardLabel,
  serviceIds: row.serviceIds,
  status: row.status,
  staffId: row.staffId,
});

async function branchOf(scope: LocationScope, locationId: string): Promise<string> {
  if (!isValidId(locationId)) throw new NotFoundError("Branch");
  const id = locationId.toLowerCase();
  assertLocationAccess(scope, id);
  const [row] = await getDb().select({ id: locations._id }).from(locations).where(eq(locations._id, id)).limit(1);
  if (!row) throw new NotFoundError("Branch");
  return id;
}

export async function readQueueSettings(locationId: string): Promise<QueueSettingsView> {
  const [row] = await getDb().select().from(queueBranchSettings).where(eq(queueBranchSettings.locationId, locationId)).limit(1);
  return row ? settingsViewOf(row) : DEFAULT_SETTINGS(locationId);
}

export async function readQueueSetup(scope: LocationScope, locationId: string): Promise<{ settings: QueueSettingsView; services: ServiceView[]; counters: CounterView[] }> {
  const id = await branchOf(scope, locationId);
  const [settings, services, counters] = await Promise.all([
    readQueueSettings(id),
    getDb().select().from(queueServices).where(and(eq(queueServices.locationId, id), ne(queueServices.status, "archived"))).orderBy(asc(queueServices.position), asc(queueServices.letter)),
    getDb().select().from(queueCounters).where(and(eq(queueCounters.locationId, id), ne(queueCounters.status, "archived"))).orderBy(asc(queueCounters.boardLabel), asc(queueCounters._id)),
  ]);
  return { settings, services: services.map(serviceViewOf), counters: counters.map(counterViewOf) };
}

export type QueueSettingsInput = Partial<Omit<QueueSettingsView, "locationId">>;

export async function updateQueueSettings(scope: LocationScope, locationId: string, input: QueueSettingsInput, context: AuditContext): Promise<QueueSettingsView> {
  const id = await branchOf(scope, locationId);
  if (input.resetAt !== undefined && !isClockTime(input.resetAt)) throw new ValidationError({ resetAt: ["A time as HH:MM"] });
  if (input.noShowMinutes !== undefined && !(Number.isInteger(input.noShowMinutes) && input.noShowMinutes >= 1 && input.noShowMinutes <= 120)) throw new ValidationError({ noShowMinutes: ["From 1 to 120 minutes"] });
  if (input.maxRecalls !== undefined && !(Number.isInteger(input.maxRecalls) && input.maxRecalls >= 0 && input.maxRecalls <= 10)) throw new ValidationError({ maxRecalls: ["From 0 to 10"] });
  if (input.printerId && !isValidId(input.printerId)) throw new ValidationError({ printerId: ["Not a printer"] });
  const next = { ...(await readQueueSettings(id)), ...Object.fromEntries(Object.entries(input).filter(([, value]) => value !== undefined)) } as QueueSettingsView;
  const values = {
    resetAt: next.resetAt,
    askPhone: next.askPhone,
    printTickets: next.printTickets,
    printerId: next.printerId,
    ticketHeader: next.ticketHeader.trim() || null,
    ticketFooter: next.ticketFooter.trim() || null,
    speakNumbers: next.speakNumbers,
    voiceLanguage: next.voiceLanguage,
    noShowMinutes: next.noShowMinutes,
    maxRecalls: next.maxRecalls,
    updatedAt: new Date(),
  };
  await getDb()
    .insert(queueBranchSettings)
    .values({ locationId: id, ...values })
    .onConflictDoUpdate({ target: [queueBranchSettings.locationId], set: values });
  await audit(context, { action: "UPDATE", resource: "settings", resourceId: id, resourceName: "Queue", changes: { summary: "Changed the queue settings of a branch" } });
  return readQueueSettings(id);
}

export interface ServiceInput {
  letter?: string;
  name?: string;
  avgMinutes?: number;
  colour?: string | null;
  note?: string | null;
  status?: QueueServiceStatus;
}

function checkedService(input: ServiceInput, partial: boolean): Partial<typeof queueServices.$inferInsert> {
  const out: Partial<typeof queueServices.$inferInsert> = {};
  if (input.letter !== undefined || !partial) {
    const letter = String(input.letter ?? "").trim().toUpperCase();
    if (!/^[A-Z]$/.test(letter)) throw new ValidationError({ letter: ["One letter, A to Z"] });
    out.letter = letter;
  }
  if (input.name !== undefined || !partial) {
    const name = String(input.name ?? "").trim();
    if (!name || name.length > 80) throw new ValidationError({ name: ["A name of up to 80 characters"] });
    out.name = name;
  }
  if (input.avgMinutes !== undefined) {
    if (!(Number.isInteger(input.avgMinutes) && input.avgMinutes >= 1 && input.avgMinutes <= 240)) throw new ValidationError({ avgMinutes: ["From 1 to 240 minutes"] });
    out.avgMinutes = input.avgMinutes;
  }
  if (input.colour !== undefined) out.colour = input.colour ? String(input.colour).slice(0, 16) : null;
  if (input.note !== undefined) out.note = input.note ? String(input.note).trim().slice(0, 160) : null;
  if (input.status !== undefined) out.status = input.status;
  return out;
}

/** 23505 on the letter's unique index: "Letter B is used by Accounts". */
async function letterTaken(tx: Executor, locationId: string, letter: string, exceptId: string | null) {
  const rows = await tx
    .select({ id: queueServices._id, name: queueServices.name })
    .from(queueServices)
    .where(and(eq(queueServices.locationId, locationId), eq(queueServices.letter, letter), ne(queueServices.status, "archived")));
  return rows.find((row) => row.id !== exceptId) ?? null;
}

export async function createService(scope: LocationScope, locationId: string, input: ServiceInput, context: AuditContext): Promise<ServiceView> {
  const id = await branchOf(scope, locationId);
  const values = checkedService(input, false);
  const row = await withTransaction("queue.service.create", async (tx) => {
    const live = await tx.select({ total: sql<number>`count(*)`.mapWith(Number) }).from(queueServices).where(and(eq(queueServices.locationId, id), ne(queueServices.status, "archived")));
    if ((live[0]?.total ?? 0) >= QUEUE_LIMITS.maxServices) throw new ConflictError("A branch can have 26 services");
    const taken = await letterTaken(tx, id, values.letter!, null);
    if (taken) throw new ConflictError(`Letter ${values.letter} is used by ${taken.name}`);
    const [last] = await tx.select({ position: sql<number>`coalesce(max(${queueServices.position}), -1)`.mapWith(Number) }).from(queueServices).where(eq(queueServices.locationId, id));
    const [inserted] = await tx
      .insert(queueServices)
      .values({ ...values, locationId: id, name: values.name!, letter: values.letter!, position: (last?.position ?? -1) + 1 })
      .returning();
    return inserted!;
  });
  await audit(context, { action: "CREATE", resource: "settings", resourceId: row._id, resourceName: "Queue service", changes: { summary: `Added the queue service ${row.letter} ${row.name}` } });
  return serviceViewOf(row);
}

export async function updateService(scope: LocationScope, serviceId: string, input: ServiceInput, context: AuditContext): Promise<ServiceView> {
  if (!isValidId(serviceId)) throw new NotFoundError("Service");
  const values = checkedService(input, true);
  const row = await withTransaction("queue.service.update", async (tx) => {
    const [current] = await tx.select().from(queueServices).where(eq(queueServices._id, serviceId.toLowerCase())).limit(1);
    if (!current) throw new NotFoundError("Service");
    assertLocationAccess(scope, current.locationId);
    const letter = values.letter ?? current.letter;
    const status = values.status ?? current.status;
    if (status !== "archived" && (values.letter !== undefined || current.status === "archived")) {
      const taken = await letterTaken(tx, current.locationId, letter, current._id);
      if (taken) throw new ConflictError(`Letter ${letter} is used by ${taken.name}`);
    }
    const [updated] = await tx.update(queueServices).set({ ...values, updatedAt: new Date() }).where(eq(queueServices._id, current._id)).returning();
    return updated!;
  });
  await audit(context, { action: "UPDATE", resource: "settings", resourceId: row._id, resourceName: "Queue service", changes: { summary: `Changed the queue service ${row.letter} ${row.name}` } });
  return serviceViewOf(row);
}

export interface CounterInput {
  name?: string;
  boardLabel?: string;
  serviceIds?: readonly string[];
  status?: QueueCounterStatus;
}

export async function createCounter(scope: LocationScope, locationId: string, input: CounterInput, context: AuditContext): Promise<CounterView> {
  const id = await branchOf(scope, locationId);
  const name = String(input.name ?? "").trim();
  const boardLabel = String(input.boardLabel ?? "").trim();
  if (!name || name.length > 80) throw new ValidationError({ name: ["A name of up to 80 characters"] });
  if (!boardLabel || boardLabel.length > 8) throw new ValidationError({ boardLabel: ["A short label of up to 8 characters"] });
  const serviceIds = await ownServices(id, input.serviceIds ?? []);
  const row = await withTransaction("queue.counter.create", async (tx) => {
    const live = await tx.select({ total: sql<number>`count(*)`.mapWith(Number) }).from(queueCounters).where(and(eq(queueCounters.locationId, id), ne(queueCounters.status, "archived")));
    if ((live[0]?.total ?? 0) >= QUEUE_LIMITS.maxCounters) throw new ConflictError("A branch can have 40 counters");
    const [inserted] = await tx.insert(queueCounters).values({ locationId: id, name, boardLabel, serviceIds, status: "closed" }).returning();
    return inserted!;
  });
  await audit(context, { action: "CREATE", resource: "settings", resourceId: row._id, resourceName: "Queue counter", changes: { summary: `Added the counter ${row.name}` } });
  return counterViewOf(row);
}

export async function updateCounter(scope: LocationScope, counterId: string, input: CounterInput, context: AuditContext): Promise<CounterView> {
  if (!isValidId(counterId)) throw new NotFoundError("Counter");
  const [current] = await getDb().select().from(queueCounters).where(eq(queueCounters._id, counterId.toLowerCase())).limit(1);
  if (!current) throw new NotFoundError("Counter");
  assertLocationAccess(scope, current.locationId);
  const set: Partial<typeof queueCounters.$inferInsert> = {};
  if (input.name !== undefined) {
    const name = input.name.trim();
    if (!name || name.length > 80) throw new ValidationError({ name: ["A name of up to 80 characters"] });
    set.name = name;
  }
  if (input.boardLabel !== undefined) {
    const label = input.boardLabel.trim();
    if (!label || label.length > 8) throw new ValidationError({ boardLabel: ["A short label of up to 8 characters"] });
    set.boardLabel = label;
  }
  if (input.serviceIds !== undefined) set.serviceIds = await ownServices(current.locationId, input.serviceIds);
  if (input.status !== undefined) set.status = input.status;
  const [row] = await getDb().update(queueCounters).set({ ...set, ...(input.status === "archived" ? { staffId: null } : {}), updatedAt: new Date() }).where(eq(queueCounters._id, current._id)).returning();
  await audit(context, { action: "UPDATE", resource: "settings", resourceId: row!._id, resourceName: "Queue counter", changes: { summary: `Changed the counter ${row!.name}` } });
  return counterViewOf(row!);
}

/** The services a counter serves must be the branch's own, live ones. */
async function ownServices(locationId: string, ids: readonly string[]): Promise<string[]> {
  const wanted = [...new Set(ids.map((id) => String(id).toLowerCase()))];
  if (wanted.some((id) => !isValidId(id))) throw new ValidationError({ serviceIds: ["Not a service"] });
  if (wanted.length === 0) return [];
  const rows = await getDb().select({ id: queueServices._id }).from(queueServices).where(and(eq(queueServices.locationId, locationId), ne(queueServices.status, "archived")));
  const known = new Set(rows.map((row) => row.id));
  if (wanted.some((id) => !known.has(id))) throw new ValidationError({ serviceIds: ["A service of another branch"] });
  return wanted;
}
