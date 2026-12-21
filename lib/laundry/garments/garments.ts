import { and, asc, eq, inArray, sql } from "drizzle-orm";
import { getDb } from "@/lib/pg/client";
import {
  customers,
  jobLines,
  laundryCustomerAddresses,
  laundryCustomerProfiles,
  laundryGarments,
  laundryJobProfiles,
  laundryPackages,
  LAUNDRY_FINISHES,
  LAUNDRY_STARCH_LEVELS,
  products,
  serviceJobs,
  type LaundryDepartment,
  type LaundryFinish,
  type LaundryGarmentStatus,
  type LaundryPreferencesJson,
  type LaundryQcState,
  type LaundryStarch,
} from "@/lib/pg/schema";
import { withTransaction, type Executor, type Tx } from "@/lib/pg/transaction";
import { roundQuantity } from "@/lib/till-core/money";
import { canAccessLocation } from "../../access/scope";
import { ConflictError, NotFoundError, ValidationError } from "../../api/errors";
import { audit } from "../../audit";
import { nextDocumentNumber, prepareDocumentNumber } from "../../numbering";
import type { JobActor } from "../../service-jobs/job-actor";
import { recordJobEvent } from "../../service-jobs/job-events";
import { money4, totalsOf } from "../../service-jobs/job-rules";
import { lockJob } from "../../service-jobs/job-store";
import { assertJobOpen, clean, failIf, idOrNotFound, idOrNull, moneyOrNull, problemsBag, requireKey, textOrNull } from "../laundry-access";
import { readLaundrySettings, routeForService } from "../laundry-settings";
import { rateFor, readPackage } from "../customers/laundry-customers";
import { syncDeliveryLineInTx } from "../delivery/delivery-charges";
import { activeGarmentTags, retireGarmentTagsInTx, tagGarments } from "../tags/garment-tags";
import { insertMarks, marksOf, type GarmentMarkView, type MarkInput } from "./garment-marks";
import { minimumTopUp } from "./garment-rules";

/**
 * BT L Laundry (D-780, 11-laundry.md "Garment list ও identification", "Minimum order, packages ও customer preference"):
 * each physical garment of a job. A garment belongs to a job line, so the job's one sale at hand over bills it: intake either
 * names an existing line ("Shirt × 3") or gives the garment's price, and a labour line is made for it ("Shirt · Wash and
 * iron"), priced from the customer's package rate card when no price is given. Each garment is numbered (`G-…`, the
 * business's numbering, inside the intake's transaction: Wave 2 prints it on the tag) and carries its owner, kind, colour,
 * brand, fabric, the service and that service's route (copied: laundry-settings.ts), and the stains and damage seen at
 * intake (garment-marks.ts).
 *
 * The job's laundry profile (`laundry_job_profiles`) is made on the first intake from the customer's (package, address,
 * starch, fold or hanger) and holds the minimum order the job is held to (the package's, else the shop's); while the
 * garments' lines are below it a labour line tops the job up (`minimumLabel`), kept in step on every intake, void and line
 * change made here. Every write locks the job (job-store.ts `lockJob`), leaves a history row and an Activity-log entry.
 *
 * BT L2 (D-783): a garment may be weighed at intake (`weight_kg`, a batch's load adds them up); each garment taken in gets
 * its printed tag after the intake commits (tags/garment-tags.ts: the code is its number), a voided garment's tag is retired
 * in the void's transaction, and the view carries the active tag's code. The job's pickup and delivery charge line
 * (delivery/delivery-charges.ts) is kept in step first, then the minimum tops up the garments alone.
 */

export const GARMENT_NUMBER_KIND = "laundry-garment";
export const GARMENT_NUMBER_PREFIX = "G-";

export interface GarmentView {
  id: string;
  number: string;
  jobId: string;
  jobNumber: string;
  jobLineId: string | null;
  customerId: string;
  customerName: string;
  locationId: string;
  kind: string;
  colour: string | null;
  brand: string | null;
  fabric: string | null;
  service: string;
  stages: LaundryDepartment[];
  stageIndex: number;
  department: LaundryDepartment | null;
  status: LaundryGarmentStatus;
  qcState: LaundryQcState;
  rewashCount: number;
  bleedRisk: boolean;
  note: string | null;
  deliveredAt: Date | null;
  marks: GarmentMarkView[];
  /** BT L2 (D-783): its weight in kg when weighed. */
  weightKg: number | null;
  /** BT L2 (D-783): the code of its active tag (null: none, or tags are off). */
  tagCode: string | null;
  createdAt: Date;
  updatedAt: Date;
}

type GarmentRow = typeof laundryGarments.$inferSelect;

export async function garmentViews(rows: readonly GarmentRow[], executor: Executor = getDb()): Promise<GarmentView[]> {
  if (rows.length === 0) return [];
  const jobIds = [...new Set(rows.map((row) => row.jobId))];
  const customerIds = [...new Set(rows.map((row) => row.customerId))];
  const [jobs, people, marks, tagsByGarment] = await Promise.all([
    executor.select({ id: serviceJobs._id, number: serviceJobs.number }).from(serviceJobs).where(inArray(serviceJobs._id, jobIds)),
    executor.select({ id: customers._id, name: customers.name }).from(customers).where(inArray(customers._id, customerIds)),
    marksOf(rows.map((row) => row._id), executor),
    activeGarmentTags(rows.map((row) => row._id), executor),
  ]);
  const jobNumber = new Map(jobs.map((job) => [job.id, job.number]));
  const customerName = new Map(people.map((person) => [person.id, person.name]));
  return rows.map((row) => ({
    id: row._id,
    number: row.number,
    jobId: row.jobId,
    jobNumber: jobNumber.get(row.jobId) ?? "",
    jobLineId: row.jobLineId ?? null,
    customerId: row.customerId,
    customerName: customerName.get(row.customerId) ?? "",
    locationId: row.locationId,
    kind: row.kind,
    colour: row.colour ?? null,
    brand: row.brand ?? null,
    fabric: row.fabric ?? null,
    service: row.service,
    stages: [...row.stages],
    stageIndex: row.stageIndex,
    department: row.department ?? null,
    status: row.status,
    qcState: row.qcState,
    rewashCount: row.rewashCount,
    bleedRisk: row.bleedRisk,
    note: row.note ?? null,
    deliveredAt: row.deliveredAt ?? null,
    marks: marks.get(row._id) ?? [],
    weightKg: row.weightKg === null || row.weightKg === undefined ? null : Number(row.weightKg),
    tagCode: tagsByGarment.get(row._id)?.code ?? null,
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
  }));
}

/** One garment, locked, in the actor's branches (else not found). */
export async function lockGarment(tx: Tx, id: string, actor: JobActor): Promise<GarmentRow> {
  const [row] = await tx.select().from(laundryGarments).where(eq(laundryGarments._id, idOrNotFound(id, "Garment"))).for("update").limit(1);
  if (!row || !canAccessLocation(actor.scope, row.locationId)) throw new NotFoundError("Garment");
  return row;
}

// ── The job's laundry profile and its minimum ──────────────────────────────────

export interface LaundryJobProfileView {
  jobId: string;
  packageId: string | null;
  packageName: string | null;
  addressId: string | null;
  address: string | null;
  preferences: LaundryPreferencesJson | null;
  minimumOrder: number;
  minimumTopUp: number;
  /** BT L2 (D-783): the job's pickup and delivery charge line now (0: none). */
  deliveryCharge: number;
}

export interface JobProfileInput {
  packageId?: string | null;
  addressId?: string | null;
  starch?: LaundryStarch | null;
  finish?: LaundryFinish | null;
  note?: string | null;
}

/** The job's profile, made from the customer's on first use (inside the caller's transaction, the job locked). */
export async function ensureJobProfile(tx: Tx, job: typeof serviceJobs.$inferSelect): Promise<typeof laundryJobProfiles.$inferSelect> {
  const [existing] = await tx.select().from(laundryJobProfiles).where(eq(laundryJobProfiles.jobId, job._id)).limit(1);
  if (existing) return existing;
  const [profile] = await tx.select().from(laundryCustomerProfiles).where(eq(laundryCustomerProfiles.customerId, job.customerId)).limit(1);
  let minimum = (await readLaundrySettings(tx)).minimumOrder;
  let packageId: string | null = null;
  if (profile?.packageId) {
    const [pack] = await tx.select().from(laundryPackages).where(eq(laundryPackages._id, profile.packageId)).limit(1);
    if (pack && pack.status === "active") {
      packageId = pack._id;
      if (pack.minimumOrder !== null) minimum = Number(pack.minimumOrder);
    }
  }
  const [row] = await tx
    .insert(laundryJobProfiles)
    .values({
      jobId: job._id,
      packageId,
      addressId: profile?.defaultAddressId ?? null,
      preferences: profile ? { starch: profile.starch ?? null, finish: profile.finish ?? null, note: profile.note ?? null } : null,
      minimumOrder: minimum,
    })
    .returning();
  return row!;
}

/** The job's price as job-work.ts keeps it: a card job's is its lines' total (a till job's is its sale's). */
async function keepJobPrice(tx: Tx, jobId: string): Promise<void> {
  const lines = await tx.select().from(jobLines).where(eq(jobLines.jobId, jobId));
  const [job] = await tx.select({ depositSaleId: serviceJobs.depositSaleId, balanceSaleId: serviceJobs.balanceSaleId }).from(serviceJobs).where(eq(serviceJobs._id, jobId)).limit(1);
  if (job && !job.depositSaleId && !job.balanceSaleId) await tx.update(serviceJobs).set({ price: totalsOf(lines).total }).where(eq(serviceJobs._id, jobId));
}

/**
 * Keep the minimum top-up line in step with the job's other lines: added, repriced or taken off. Nothing once the job has
 * its hand-over sale (its lines change no more).
 */
export async function syncMinimumLine(tx: Tx, job: typeof serviceJobs.$inferSelect, actor: JobActor): Promise<number> {
  if (job.balanceSaleId || job.stage === "collected" || job.stage === "cancelled") return 0;
  const first = await ensureJobProfile(tx, job);
  // BT L2 (D-783): the pickup and delivery charge first; the minimum then tops up the garments alone.
  const deliveryLineId = await syncDeliveryLineInTx(tx, job, first, actor);
  const profile = { ...first, deliveryLineId };
  const lines = await tx.select().from(jobLines).where(eq(jobLines.jobId, job._id));
  const others = lines.filter((line) => line._id !== profile.minimumLineId && line._id !== profile.deliveryLineId);
  const topUp = minimumTopUp(totalsOf(others).total, Number(profile.minimumOrder));
  const current = profile.minimumLineId ? lines.find((line) => line._id === profile.minimumLineId) : undefined;
  if (topUp > 0) {
    if (current) {
      if (Number(current.unitPrice) !== topUp || Number(current.qty) !== 1) await tx.update(jobLines).set({ unitPrice: topUp, qty: 1, updatedAt: new Date() }).where(eq(jobLines._id, current._id));
    } else {
      const settings = await readLaundrySettings(tx);
      const [{ next }] = await tx.select({ next: sql<number>`coalesce(max(${jobLines.position}), -1) + 1` }).from(jobLines).where(eq(jobLines.jobId, job._id));
      const [line] = await tx
        .insert(jobLines)
        .values({ jobId: job._id, kind: "labour", productId: null, variantId: null, label: settings.minimumLabel, qty: 1, unitPrice: topUp, position: Number(next), afterApproval: job.approvedTotal !== null, addedBy: actor.operator.id })
        .returning({ id: jobLines._id });
      await tx.update(laundryJobProfiles).set({ minimumLineId: line!.id, updatedAt: new Date() }).where(eq(laundryJobProfiles._id, profile._id));
    }
  } else if (current) {
    // Job lines are taken off, not voided (job-work.ts removeJobLine): the top-up is one of them.
    await tx.delete(jobLines).where(eq(jobLines._id, current._id));
    await tx.update(laundryJobProfiles).set({ minimumLineId: null, updatedAt: new Date() }).where(eq(laundryJobProfiles._id, profile._id));
  } else if (profile.minimumLineId) {
    await tx.update(laundryJobProfiles).set({ minimumLineId: null, updatedAt: new Date() }).where(eq(laundryJobProfiles._id, profile._id));
  }
  await keepJobPrice(tx, job._id);
  return topUp;
}

export async function readJobProfile(jobId: string, executor: Executor = getDb()): Promise<LaundryJobProfileView | null> {
  const [row] = await executor.select().from(laundryJobProfiles).where(eq(laundryJobProfiles.jobId, jobId)).limit(1);
  if (!row) return null;
  const [pack] = row.packageId ? await executor.select({ name: laundryPackages.name }).from(laundryPackages).where(eq(laundryPackages._id, row.packageId)).limit(1) : [];
  const [address] = row.addressId ? await executor.select({ label: laundryCustomerAddresses.label, address: laundryCustomerAddresses.address }).from(laundryCustomerAddresses).where(eq(laundryCustomerAddresses._id, row.addressId)).limit(1) : [];
  const [topUpLine] = row.minimumLineId ? await executor.select({ unitPrice: jobLines.unitPrice, qty: jobLines.qty }).from(jobLines).where(eq(jobLines._id, row.minimumLineId)).limit(1) : [];
  const [chargeLine] = row.deliveryLineId ? await executor.select({ unitPrice: jobLines.unitPrice, qty: jobLines.qty }).from(jobLines).where(eq(jobLines._id, row.deliveryLineId)).limit(1) : [];
  return {
    jobId: row.jobId,
    packageId: row.packageId ?? null,
    packageName: pack?.name ?? null,
    addressId: row.addressId ?? null,
    address: address ? `${address.label}: ${address.address}` : null,
    preferences: row.preferences ?? null,
    minimumOrder: Number(row.minimumOrder),
    minimumTopUp: topUpLine ? money4(Number(topUpLine.unitPrice) * Number(topUpLine.qty)) : 0,
    deliveryCharge: chargeLine ? money4(Number(chargeLine.unitPrice) * Number(chargeLine.qty)) : 0,
  };
}

/** Change what the job took from the customer (package, address, preferences); the minimum follows the package. */
export async function saveJobProfile(jobIdValue: string, input: JobProfileInput, actor: JobActor): Promise<LaundryJobProfileView> {
  requireKey(actor, "jobs.update", "Changing a job needs access to update jobs");
  const jobId = idOrNotFound(jobIdValue, "Job");
  const { problems, add } = problemsBag();
  if (input.starch !== undefined && input.starch !== null && !(LAUNDRY_STARCH_LEVELS as readonly string[]).includes(input.starch)) add("starch", "None, light, medium or heavy");
  if (input.finish !== undefined && input.finish !== null && !(LAUNDRY_FINISHES as readonly string[]).includes(input.finish)) add("finish", "Folded or on a hanger");
  failIf(problems);
  const packageId = input.packageId === undefined ? undefined : idOrNull(input.packageId, "packageId");
  const addressId = input.addressId === undefined ? undefined : idOrNull(input.addressId, "addressId");
  await withTransaction("laundry.job-profile.save", async (tx) => {
    const job = await lockJob(tx, jobId, actor);
    assertJobOpen(job);
    const profile = await ensureJobProfile(tx, job);
    const patch: Partial<typeof laundryJobProfiles.$inferInsert> = { updatedAt: new Date() };
    if (packageId !== undefined) {
      let minimum = (await readLaundrySettings(tx)).minimumOrder;
      if (packageId) {
        const pack = await readPackage(packageId, tx).catch(() => null);
        if (!pack || pack.status !== "active") throw new ValidationError({ packageId: ["No such active package"] });
        if (pack.minimumOrder !== null) minimum = pack.minimumOrder;
      }
      patch.packageId = packageId;
      patch.minimumOrder = minimum;
    }
    if (addressId !== undefined) {
      if (addressId) {
        const [address] = await tx
          .select({ id: laundryCustomerAddresses._id })
          .from(laundryCustomerAddresses)
          .where(and(eq(laundryCustomerAddresses._id, addressId), eq(laundryCustomerAddresses.customerId, job.customerId)))
          .limit(1);
        if (!address) throw new ValidationError({ addressId: ["Not one of this customer's addresses"] });
      }
      patch.addressId = addressId;
    }
    if (input.starch !== undefined || input.finish !== undefined || input.note !== undefined) {
      const before = profile.preferences ?? { starch: null, finish: null, note: null };
      patch.preferences = {
        starch: input.starch !== undefined ? input.starch : before.starch,
        finish: input.finish !== undefined ? input.finish : before.finish,
        note: input.note !== undefined ? textOrNull(input.note, 500) : before.note,
      };
    }
    await tx.update(laundryJobProfiles).set(patch).where(eq(laundryJobProfiles._id, profile._id));
    await syncMinimumLine(tx, job, actor);
    await recordJobEvent(tx, job._id, "edited", "Laundry details changed", actor);
  });
  return (await readJobProfile(jobId))!;
}

// ── Intake ─────────────────────────────────────────────────────────────────────

export interface GarmentInput {
  kind: string;
  colour?: string | null;
  brand?: string | null;
  fabric?: string | null;
  /** The service ("Dry clean"): its route moves the garment. Default: the customer's default service. */
  service?: string | null;
  /** An existing line of the job the garment belongs to. */
  jobLineId?: string | null;
  /** Else a line is made for it at this price (default: the package's rate, else the service product's price). */
  price?: number | null;
  /** The service product its line is sold as (optional). */
  productId?: string | null;
  note?: string | null;
  marks?: MarkInput[];
  /** BT L2 (D-783): its weight in kg, when weighed. */
  weightKg?: number | null;
}

/** A weight in kg (above 0, at most 500), to six places; null when not given; undefined when wrong. */
export function weightOrNull(value: unknown): number | null | undefined {
  if (value === null || value === undefined || value === "") return null;
  const n = typeof value === "string" ? Number(value) : value;
  if (typeof n !== "number" || !Number.isFinite(n) || n <= 0 || n > 500) return undefined;
  return roundQuantity(n);
}

export interface IntakeGarmentsResult {
  garments: GarmentView[];
  replayed: boolean;
}

/** The problems of one garment (pure). */
export function garmentProblems(input: GarmentInput, index: number): Record<string, string[]> {
  const { problems, add } = problemsBag();
  const at = (field: string) => `garments.${index}.${field}`;
  if (!clean(input.kind)) add(at("kind"), "Say what it is: shirt, saree, suit …");
  if (input.price !== undefined && input.price !== null && moneyOrNull(input.price) === null) add(at("price"), "A price of at least 0");
  if (weightOrNull(input.weightKg) === undefined) add(at("weightKg"), "A weight in kg above 0, at most 500");
  return problems;
}

/** Take garments in on a job. A retry with the same key answers the garments the first call made. */
export async function intakeGarments(jobIdValue: string, input: { garments: GarmentInput[]; requestKey: string }, actor: JobActor): Promise<IntakeGarmentsResult> {
  requireKey(actor, "jobs.update", "Taking garments in needs access to update jobs");
  const jobId = idOrNotFound(jobIdValue, "Job");
  const requestKey = clean(input.requestKey).slice(0, 180);
  if (!requestKey) throw new ValidationError({ "idempotency-key": ["An Idempotency-Key header is required"] });
  if (!Array.isArray(input.garments) || input.garments.length === 0) throw new ValidationError({ garments: ["Add at least one garment"] });
  if (input.garments.length > 200) throw new ValidationError({ garments: ["At most 200 garments at a time"] });
  const problems: Record<string, string[]> = {};
  input.garments.forEach((garment, index) => Object.assign(problems, garmentProblems(garment, index)));
  failIf(problems);

  const db = getDb();
  const firstKey = `${requestKey}:0`;
  const earlier = await db.select().from(laundryGarments).where(and(eq(laundryGarments.jobId, jobId), sql`${laundryGarments.requestKey} like ${`${requestKey}:%`}`)).orderBy(asc(laundryGarments.number));
  if (earlier.some((row) => row.requestKey === firstKey)) {
    const [job] = await db.select({ locationId: serviceJobs.locationId }).from(serviceJobs).where(eq(serviceJobs._id, jobId)).limit(1);
    if (!job || !canAccessLocation(actor.scope, job.locationId)) throw new NotFoundError("Job");
    // BT L2 (D-783): a first call that committed but did not tag (the registry's own transaction) is tagged now.
    await tagGarments(earlier.map((row) => row._id), actor);
    return { garments: await garmentViews(await db.select().from(laundryGarments).where(inArray(laundryGarments._id, earlier.map((row) => row._id))).orderBy(asc(laundryGarments.number))), replayed: true };
  }

  await prepareDocumentNumber({ kind: GARMENT_NUMBER_KIND, prefix: GARMENT_NUMBER_PREFIX, seedFrom: { column: laundryGarments.number } });
  const madeIds = await withTransaction("laundry.garments.intake", async (tx) => {
    const job = await lockJob(tx, jobId, actor);
    assertJobOpen(job);
    if (job.balanceSaleId) throw new ConflictError(`Job ${job.number} was handed over: take the garments in on a new job`);
    const profile = await ensureJobProfile(tx, job);
    const [customerProfile] = await tx.select().from(laundryCustomerProfiles).where(eq(laundryCustomerProfiles.customerId, job.customerId)).limit(1);
    const pack = profile.packageId ? await readPackage(profile.packageId, tx).catch(() => null) : null;
    const ids: string[] = [];
    const [{ next }] = await tx.select({ next: sql<number>`coalesce(max(${jobLines.position}), -1) + 1` }).from(jobLines).where(eq(jobLines.jobId, job._id));
    let position = Number(next);
    for (const [index, garment] of input.garments.entries()) {
      const kind = clean(garment.kind).slice(0, 80);
      const service = clean(garment.service ?? customerProfile?.defaultService ?? "").slice(0, 80);
      if (!service) throw new ValidationError({ [`garments.${index}.service`]: ["Choose the service"] });
      const route = await routeForService(service, tx);
      if (!route) throw new ValidationError({ [`garments.${index}.service`]: [`No route for ${service}: add it in Laundry › Routes`] });

      let lineId = idOrNull(garment.jobLineId, `garments.${index}.jobLineId`);
      const ownLine = !lineId;
      if (lineId) {
        const [line] = await tx.select({ id: jobLines._id }).from(jobLines).where(and(eq(jobLines._id, lineId), eq(jobLines.jobId, job._id))).limit(1);
        if (!line) throw new ValidationError({ [`garments.${index}.jobLineId`]: ["Not a line of this job"] });
      } else {
        const productId = idOrNull(garment.productId, `garments.${index}.productId`);
        let price = garment.price === undefined || garment.price === null ? rateFor(pack, route.name) : moneyOrNull(garment.price);
        if (productId) {
          const [product] = await tx.select({ price: products.price }).from(products).where(eq(products._id, productId)).limit(1);
          if (!product) throw new ValidationError({ [`garments.${index}.productId`]: ["No such product"] });
          if (price === null) price = Number(product.price);
        }
        if (price === null) throw new ValidationError({ [`garments.${index}.price`]: ["Give the price"] });
        const [line] = await tx
          .insert(jobLines)
          .values({ jobId: job._id, kind: "labour", productId, variantId: null, label: `${kind} · ${route.name}`.slice(0, 200), qty: 1, unitPrice: money4(price), position: position++, afterApproval: job.approvedTotal !== null, addedBy: actor.operator.id })
          .returning({ id: jobLines._id });
        lineId = line!.id;
      }

      const number = await nextDocumentNumber({ kind: GARMENT_NUMBER_KIND, prefix: GARMENT_NUMBER_PREFIX, seedFrom: { column: laundryGarments.number }, tx });
      const [row] = await tx
        .insert(laundryGarments)
        .values({
          number,
          jobId: job._id,
          jobLineId: lineId,
          ownLine,
          customerId: job.customerId,
          locationId: job.locationId,
          kind,
          colour: textOrNull(garment.colour, 60),
          brand: textOrNull(garment.brand, 80),
          fabric: textOrNull(garment.fabric, 60),
          service: route.name,
          routeId: route.id,
          stages: route.stages,
          note: textOrNull(garment.note, 500),
          weightKg: weightOrNull(garment.weightKg) ?? null,
          createdBy: actor.operator.id,
          requestKey: `${requestKey}:${index}`,
        })
        .returning({ id: laundryGarments._id });
      ids.push(row!.id);
      if (garment.marks && garment.marks.length > 0) await insertMarks(tx, row!.id, garment.marks, "intake", actor, `garments.${index}.marks`);
    }
    await syncMinimumLine(tx, job, actor);
    await recordJobEvent(tx, job._id, "line", `${ids.length} garment${ids.length === 1 ? "" : "s"} taken in`, actor, { meta: { garments: ids } });
    await audit(actor.audit, { action: "UPDATE", resource: "serviceJob", resourceId: job._id, resourceName: job.number, changes: { after: { garmentsTakenIn: ids.length } } }, { tx });
    return ids;
  });
  // BT L2 (D-783): each garment's printed tag (its number as the code), after the commit; nothing while Tags are off.
  await tagGarments(madeIds, actor);
  const rows = await db.select().from(laundryGarments).where(inArray(laundryGarments._id, madeIds)).orderBy(asc(laundryGarments.number));
  return { garments: await garmentViews(rows), replayed: false };
}

export interface GarmentEditInput {
  kind?: string;
  colour?: string | null;
  brand?: string | null;
  fabric?: string | null;
  note?: string | null;
  weightKg?: number | null;
}

export async function editGarment(id: string, input: GarmentEditInput, actor: JobActor): Promise<GarmentView> {
  requireKey(actor, "jobs.update", "Changing a garment needs access to update jobs");
  if (input.kind !== undefined && !clean(input.kind)) throw new ValidationError({ kind: ["Say what it is"] });
  const weight = input.weightKg === undefined ? undefined : weightOrNull(input.weightKg);
  if (input.weightKg !== undefined && weight === undefined) throw new ValidationError({ weightKg: ["A weight in kg above 0, at most 500"] });
  const garmentId = await withTransaction("laundry.garment.edit", async (tx) => {
    const garment = await lockGarment(tx, id, actor);
    if (garment.status === "void" || garment.status === "delivered") throw new ConflictError(`${garment.number} is ${garment.status}: it changes no more`);
    const patch: Partial<typeof laundryGarments.$inferInsert> = { updatedAt: new Date() };
    if (input.kind !== undefined) patch.kind = clean(input.kind).slice(0, 80);
    if (input.colour !== undefined) patch.colour = textOrNull(input.colour, 60);
    if (input.brand !== undefined) patch.brand = textOrNull(input.brand, 80);
    if (input.fabric !== undefined) patch.fabric = textOrNull(input.fabric, 60);
    if (input.note !== undefined) patch.note = textOrNull(input.note, 500);
    if (weight !== undefined) patch.weightKg = weight;
    await tx.update(laundryGarments).set(patch).where(eq(laundryGarments._id, garment._id));
    return garment._id;
  });
  return readGarment(garmentId, actor);
}

/**
 * Void a garment taken in by mistake: only before it entered a department. The line made for it alone is taken off with it
 * (a line other garments share stays), and the minimum follows.
 */
export async function voidGarment(id: string, reason: string, actor: JobActor): Promise<GarmentView> {
  requireKey(actor, "jobs.update", "Voiding a garment needs access to update jobs");
  const why = clean(reason).slice(0, 300);
  if (!why) throw new ValidationError({ reason: ["Say why"] });
  const garmentId = await withTransaction("laundry.garment.void", async (tx) => {
    // The job first, then the garment: the order intake takes them in.
    const job = await lockJob(tx, (await garmentJobId(tx, id)) ?? "", actor);
    const garment = await lockGarment(tx, id, actor);
    assertJobOpen(job);
    if (job.balanceSaleId) throw new ConflictError(`Job ${job.number} was handed over`);
    if (garment.status !== "received" || garment.stageIndex >= 0) throw new ConflictError(`${garment.number} is already in process: report it lost or complain instead`);
    // A line intake made for this one garment goes with it (job lines are taken off, not voided: job-work.ts).
    const dropLine = garment.ownLine && garment.jobLineId ? garment.jobLineId : null;
    await tx
      .update(laundryGarments)
      .set({ status: "void", voidReason: why, ...(dropLine ? { jobLineId: null } : {}), updatedAt: new Date() })
      .where(eq(laundryGarments._id, garment._id));
    if (dropLine && !(await lineHoldsGarments(tx, dropLine))) await tx.delete(jobLines).where(and(eq(jobLines._id, dropLine), eq(jobLines.jobId, job._id)));
    // BT L2 (D-783): its printed tag no longer stands for anything.
    await retireGarmentTagsInTx(tx, [garment._id], "Garment voided", actor);
    await syncMinimumLine(tx, job, actor);
    await recordJobEvent(tx, job._id, "line", `Garment ${garment.number} voided: ${why}`, actor);
    return garment._id;
  });
  return readGarment(garmentId, actor);
}

/** May this job line be taken off (job-work.ts asks before it removes one): not while a live garment is on it. */
export async function lineHoldsGarments(tx: Executor, lineId: string): Promise<string | null> {
  const [row] = await tx
    .select({ number: laundryGarments.number })
    .from(laundryGarments)
    .where(and(eq(laundryGarments.jobLineId, lineId), sql`${laundryGarments.status} <> 'void'`))
    .limit(1);
  return row?.number ?? null;
}

// ── Reads ──────────────────────────────────────────────────────────────────────

export async function readGarment(id: string, actor: JobActor): Promise<GarmentView> {
  const [row] = await getDb().select().from(laundryGarments).where(eq(laundryGarments._id, idOrNotFound(id, "Garment"))).limit(1);
  if (!row || !canAccessLocation(actor.scope, row.locationId)) throw new NotFoundError("Garment");
  return (await garmentViews([row]))[0]!;
}

/** A garment by its number (the tag; Wave 2's scan reads the same). */
export async function findGarmentByNumber(number: string, actor: JobActor): Promise<GarmentView> {
  const wanted = clean(number).toUpperCase();
  if (!wanted) throw new NotFoundError("Garment");
  const [row] = await getDb().select().from(laundryGarments).where(eq(laundryGarments.number, wanted)).limit(1);
  if (!row || !canAccessLocation(actor.scope, row.locationId)) throw new NotFoundError("Garment");
  return (await garmentViews([row]))[0]!;
}

export interface JobGarmentsView {
  jobId: string;
  garments: GarmentView[];
  counts: { all: number; ready: number; delivered: number; inProcess: number; received: number; lost: number };
  profile: LaundryJobProfileView | null;
  /** Stains, damage and colour-bleed warnings to read out at intake and hand over. */
  warnings: string[];
}

export async function jobGarments(jobIdValue: string, actor: JobActor): Promise<JobGarmentsView> {
  const jobId = idOrNotFound(jobIdValue, "Job");
  const db = getDb();
  const [job] = await db.select({ locationId: serviceJobs.locationId }).from(serviceJobs).where(eq(serviceJobs._id, jobId)).limit(1);
  if (!job || !canAccessLocation(actor.scope, job.locationId)) throw new NotFoundError("Job");
  const rows = await db.select().from(laundryGarments).where(and(eq(laundryGarments.jobId, jobId), sql`${laundryGarments.status} <> 'void'`)).orderBy(asc(laundryGarments.number));
  const garments = await garmentViews(rows);
  const count = (status: LaundryGarmentStatus) => garments.filter((garment) => garment.status === status).length;
  return {
    jobId,
    garments,
    counts: { all: garments.length, ready: count("ready"), delivered: count("delivered"), inProcess: count("in_process"), received: count("received"), lost: count("lost") },
    profile: await readJobProfile(jobId),
    warnings: warningsOf(garments),
  };
}

/** The lines a person reads out at the counter: each garment's marks and its colour-bleed risk. */
export function warningsOf(garments: readonly Pick<GarmentView, "number" | "kind" | "bleedRisk" | "marks">[]): string[] {
  const out: string[] = [];
  for (const garment of garments) {
    const marks = garment.marks.filter((mark) => mark.status === "active");
    for (const mark of marks) out.push(`${garment.number} ${garment.kind}: ${mark.label}`);
    if (garment.bleedRisk && !marks.some((mark) => mark.kind === "colour_bleed")) out.push(`${garment.number} ${garment.kind}: colour may bleed`);
  }
  return out;
}

/** Garments by number, owner, kind or job (the garments page). */
export async function findGarments(
  query: { q?: string; status?: LaundryGarmentStatus; locationId?: string; customerId?: string; limit?: number },
  actor: JobActor,
): Promise<GarmentView[]> {
  const db = getDb();
  const conditions = [sql`${laundryGarments.status} <> 'void'`];
  if (query.status) conditions.push(eq(laundryGarments.status, query.status));
  if (query.locationId) conditions.push(eq(laundryGarments.locationId, idOrNotFound(query.locationId, "Branch")));
  if (query.customerId) conditions.push(eq(laundryGarments.customerId, idOrNotFound(query.customerId, "Customer")));
  const q = clean(query.q);
  if (q) {
    const like = `%${q.replace(/[%_\\]/g, (c) => `\\${c}`)}%`;
    conditions.push(sql`(${laundryGarments.number} ilike ${like} or ${laundryGarments.kind} ilike ${like} or ${laundryGarments.colour} ilike ${like} or ${laundryGarments.brand} ilike ${like} or exists (select 1 from ${serviceJobs} where ${serviceJobs._id} = ${laundryGarments.jobId} and ${serviceJobs.number} ilike ${like}) or exists (select 1 from ${customers} where ${customers._id} = ${laundryGarments.customerId} and ${customers.name} ilike ${like}))`);
  }
  const rows = await db
    .select()
    .from(laundryGarments)
    .where(and(...conditions))
    .orderBy(sql`${laundryGarments._id} desc`)
    .limit(Math.min(Math.max(query.limit ?? 100, 1), 200));
  return garmentViews(rows.filter((row) => canAccessLocation(actor.scope, row.locationId)));
}

/** The garments of these ids that exist (a bulk move's lookup). */
export async function garmentRows(ids: readonly string[], executor: Executor = getDb()): Promise<GarmentRow[]> {
  if (ids.length === 0) return [];
  return executor.select().from(laundryGarments).where(inArray(laundryGarments._id, [...ids]));
}


/** The job a garment belongs to (no lock), or null. */
export async function garmentJobId(executor: Executor, id: string): Promise<string | null> {
  const [row] = await executor.select({ jobId: laundryGarments.jobId }).from(laundryGarments).where(eq(laundryGarments._id, idOrNotFound(id, "Garment"))).limit(1);
  return row?.jobId ?? null;
}
