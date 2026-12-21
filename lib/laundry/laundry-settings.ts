import { and, asc, eq, ne, sql } from "drizzle-orm";
import { getDb } from "@/lib/pg/client";
import { LAUNDRY_CODE_SEND_TIMES, laundryRoutes, laundrySettings, type LaundryCodeSendTime, type LaundryDepartment, type LaundryRowStatus } from "@/lib/pg/schema";
import { withTransaction, type Executor } from "@/lib/pg/transaction";
import { ConflictError, isUniqueViolation, NotFoundError, ValidationError } from "../api/errors";
import { audit } from "../audit";
import type { JobActor } from "../service-jobs/job-actor";
import { clean, failIf, idOrNotFound, moneyOrNull, problemsBag, requireKey } from "./laundry-access";
import { checkStages, DEFAULT_ROUTES } from "./garments/garment-rules";

/**
 * BT L Laundry (D-780): the shop's laundry settings (`laundry_settings`, one row; none saved: the defaults below) and its
 * service routes (`laundry_routes`). A laundry's own settings, so they live beside its features and not in Posify's settings
 * document. The routes a laundry starts with (garment-rules.ts DEFAULT_ROUTES) are written on the first read that finds
 * none, once per shop (the name's unique index makes a race write them once).
 *
 * BT L2 (D-783): + a pickup's and a drop-off's charge, the free-over amount (no charge once the job's garments reach it;
 * null: always) and the charge line's text (delivery/delivery-charges.ts keeps the line in step).
 */
export interface LaundrySettingsView {
  minimumOrder: number;
  minimumLabel: string;
  qcRequired: boolean;
  pickupCharge: number;
  deliveryCharge: number;
  freeDeliveryOver: number | null;
  deliveryLabel: string;
  /** BT L3 (D-787): when the door code is sent (at booking, or when the rider leaves). */
  codeSendAt: LaundryCodeSendTime;
  /** BT L3 (D-787): the rider's cash warning: past this amount, or held longer than this many hours (null: none). */
  riderCashLimit: number | null;
  riderCashHours: number | null;
}

export const LAUNDRY_DEFAULTS: Readonly<LaundrySettingsView> = Object.freeze({
  minimumOrder: 0,
  minimumLabel: "Minimum order",
  qcRequired: true,
  pickupCharge: 0,
  deliveryCharge: 0,
  freeDeliveryOver: null,
  deliveryLabel: "Pickup and delivery",
  codeSendAt: "booking",
  riderCashLimit: null,
  riderCashHours: null,
});

export async function readLaundrySettings(executor: Executor = getDb()): Promise<LaundrySettingsView> {
  const [row] = await executor.select().from(laundrySettings).limit(1);
  if (!row) return { ...LAUNDRY_DEFAULTS };
  return {
    minimumOrder: Number(row.minimumOrder),
    minimumLabel: row.minimumLabel,
    qcRequired: row.qcRequired,
    pickupCharge: Number(row.pickupCharge),
    deliveryCharge: Number(row.deliveryCharge),
    freeDeliveryOver: row.freeDeliveryOver === null ? null : Number(row.freeDeliveryOver),
    deliveryLabel: row.deliveryLabel,
    codeSendAt: row.codeSendAt,
    riderCashLimit: row.riderCashLimit === null ? null : Number(row.riderCashLimit),
    riderCashHours: row.riderCashHours ?? null,
  };
}

export async function saveLaundrySettings(input: Partial<LaundrySettingsView>, actor: JobActor): Promise<LaundrySettingsView> {
  requireKey(actor, "jobs.manage", "Changing the laundry settings needs access to the service counter's settings");
  const { problems, add } = problemsBag();
  const minimum = input.minimumOrder === undefined ? undefined : moneyOrNull(input.minimumOrder);
  if (input.minimumOrder !== undefined && minimum === null) add("minimumOrder", "An amount of at least 0");
  const label = input.minimumLabel === undefined ? undefined : clean(input.minimumLabel).slice(0, 120);
  if (label !== undefined && !label) add("minimumLabel", "Name the top-up line");
  if (input.qcRequired !== undefined && typeof input.qcRequired !== "boolean") add("qcRequired", "On or off");
  const pickup = input.pickupCharge === undefined ? undefined : moneyOrNull(input.pickupCharge);
  if (input.pickupCharge !== undefined && pickup === null) add("pickupCharge", "An amount of at least 0");
  const delivery = input.deliveryCharge === undefined ? undefined : moneyOrNull(input.deliveryCharge);
  if (input.deliveryCharge !== undefined && delivery === null) add("deliveryCharge", "An amount of at least 0");
  const freeOver = input.freeDeliveryOver === undefined || input.freeDeliveryOver === null ? input.freeDeliveryOver : moneyOrNull(input.freeDeliveryOver);
  if (input.freeDeliveryOver !== undefined && input.freeDeliveryOver !== null && freeOver === null) add("freeDeliveryOver", "An amount of at least 0, or empty");
  const deliveryLabel = input.deliveryLabel === undefined ? undefined : clean(input.deliveryLabel).slice(0, 120);
  if (deliveryLabel !== undefined && !deliveryLabel) add("deliveryLabel", "Name the charge line");
  if (input.codeSendAt !== undefined && !(LAUNDRY_CODE_SEND_TIMES as readonly string[]).includes(input.codeSendAt)) add("codeSendAt", "At booking, or when the rider leaves");
  const cashLimit = input.riderCashLimit === undefined || input.riderCashLimit === null ? input.riderCashLimit : moneyOrNull(input.riderCashLimit);
  if (input.riderCashLimit !== undefined && input.riderCashLimit !== null && cashLimit === null) add("riderCashLimit", "An amount of at least 0, or empty");
  const cashHours = input.riderCashHours === undefined || input.riderCashHours === null ? input.riderCashHours : Number(input.riderCashHours);
  if (cashHours !== undefined && cashHours !== null && (!Number.isInteger(cashHours) || cashHours < 1 || cashHours > 720)) add("riderCashHours", "Whole hours from 1 to 720, or empty");
  failIf(problems);
  const before = await readLaundrySettings();
  const next: LaundrySettingsView = {
    minimumOrder: minimum ?? before.minimumOrder,
    minimumLabel: label ?? before.minimumLabel,
    qcRequired: input.qcRequired ?? before.qcRequired,
    pickupCharge: pickup ?? before.pickupCharge,
    deliveryCharge: delivery ?? before.deliveryCharge,
    freeDeliveryOver: freeOver === undefined ? before.freeDeliveryOver : freeOver,
    deliveryLabel: deliveryLabel ?? before.deliveryLabel,
    codeSendAt: input.codeSendAt ?? before.codeSendAt,
    riderCashLimit: cashLimit === undefined ? before.riderCashLimit : cashLimit,
    riderCashHours: cashHours === undefined ? before.riderCashHours : cashHours,
  };
  const values = { ...next, updatedAt: new Date() };
  await getDb().insert(laundrySettings).values({ ...values, _id: "laundry-settings" }).onConflictDoUpdate({ target: [laundrySettings._id], set: values });
  await audit(actor.audit, { action: "UPDATE", resource: "laundrySettings", resourceName: "Laundry settings", changes: { before: { ...before }, after: { ...next } } });
  return readLaundrySettings();
}

// ── Routes ─────────────────────────────────────────────────────────────────────

export interface LaundryRouteView {
  id: string;
  name: string;
  stages: LaundryDepartment[];
  status: LaundryRowStatus;
}

const routeView = (row: typeof laundryRoutes.$inferSelect): LaundryRouteView => ({ id: row._id, name: row.name, stages: [...row.stages], status: row.status });

/** The shop's routes; the starting four are written when it has none. */
/**
 * Writes the starting routes when the shop has none, through the caller's executor: inside a transaction (the intake's
 * REPEATABLE READ) a write on another connection would land after the snapshot and stay unseen (BT Wave 2 merge).
 */
async function ensureDefaultRoutes(executor: Executor): Promise<void> {
  const [any] = await executor.select({ id: laundryRoutes._id }).from(laundryRoutes).limit(1);
  if (any) return;
  await executor
    .insert(laundryRoutes)
    .values(DEFAULT_ROUTES.map((route) => ({ name: route.name, stages: [...route.stages] })))
    .onConflictDoNothing();
}

export async function listRoutes(options: { includeArchived?: boolean } = {}): Promise<LaundryRouteView[]> {
  const db = getDb();
  await ensureDefaultRoutes(db);
  const rows = await db.select().from(laundryRoutes).orderBy(asc(laundryRoutes.name));
  return rows.filter((row) => options.includeArchived || row.status === "active").map(routeView);
}

/** The active route named `service` (any case), or null. */
export async function routeForService(service: string, executor: Executor = getDb()): Promise<LaundryRouteView | null> {
  await ensureDefaultRoutes(executor);
  const [row] = await executor
    .select()
    .from(laundryRoutes)
    .where(and(eq(laundryRoutes.status, "active"), sql`lower(${laundryRoutes.name}) = lower(${service})`))
    .limit(1);
  return row ? routeView(row) : null;
}

export async function saveRoute(id: string | null, input: { name: string; stages: unknown }, actor: JobActor): Promise<LaundryRouteView> {
  requireKey(actor, "jobs.manage", "Changing the routes needs access to the service counter's settings");
  const { problems, add } = problemsBag();
  const name = clean(input.name).slice(0, 80);
  if (!name) add("name", "Name the service");
  const checked = checkStages(input.stages);
  if ("problem" in checked) add("stages", checked.problem);
  failIf(problems);
  const stages = (checked as { stages: LaundryDepartment[] }).stages;
  try {
    const saved = await withTransaction("laundry.route.save", async (tx) => {
      if (id) {
        const routeId = idOrNotFound(id, "Route");
        const [row] = await tx.update(laundryRoutes).set({ name, stages, updatedAt: new Date() }).where(eq(laundryRoutes._id, routeId)).returning();
        if (!row) throw new NotFoundError("Route");
        return row;
      }
      const [row] = await tx.insert(laundryRoutes).values({ name, stages }).returning();
      return row!;
    });
    await audit(actor.audit, { action: id ? "UPDATE" : "CREATE", resource: "laundryRoute", resourceId: saved._id, resourceName: saved.name, changes: { after: { name, stages } } as never });
    return routeView(saved);
  } catch (error) {
    if (isUniqueViolation(error)) throw new ValidationError({ name: ["A route with this name exists"] });
    throw error;
  }
}

export async function setRouteStatus(id: string, status: LaundryRowStatus, actor: JobActor): Promise<LaundryRouteView> {
  requireKey(actor, "jobs.manage", "Changing the routes needs access to the service counter's settings");
  if (status !== "active" && status !== "archived") throw new ValidationError({ status: ["Active or archived"] });
  const routeId = idOrNotFound(id, "Route");
  const db = getDb();
  const [current] = await db.select().from(laundryRoutes).where(eq(laundryRoutes._id, routeId)).limit(1);
  if (!current) throw new NotFoundError("Route");
  if (status === "active") {
    const [clash] = await db
      .select({ id: laundryRoutes._id })
      .from(laundryRoutes)
      .where(and(eq(laundryRoutes.status, "active"), ne(laundryRoutes._id, routeId), sql`lower(${laundryRoutes.name}) = lower(${current.name})`))
      .limit(1);
    if (clash) throw new ConflictError("Another active route has this name");
  }
  const [row] = await db.update(laundryRoutes).set({ status, updatedAt: new Date() }).where(eq(laundryRoutes._id, routeId)).returning();
  return routeView(row!);
}
