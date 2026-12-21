import { and, asc, eq, inArray } from "drizzle-orm";
import { getDb } from "@/lib/pg/client";
import { customers, laundryGarments, serviceJobs, tags, type TagStatus } from "@/lib/pg/schema";
import type { Executor, Tx } from "@/lib/pg/transaction";
import { canAccessLocation } from "../../access/scope";
import { NotFoundError, ValidationError } from "../../api/errors";
import type { JobActor } from "../../service-jobs/job-actor";
import { printTagLabels, type TagLabelPrintResult } from "../../tags/tag-labels";
import type { TagLabelFormat } from "../../tags/tag-rules";
import { registerTagSubject } from "../../tags/tag-subjects";
import { issueTags, resolveTag, retireTagsOfSubject, tagsOn, type TagActor, type TagView } from "../../tags/tags";
import { idOrNotFound } from "../laundry-access";

/**
 * BT Wave 2 Lane L2 (D-783, 11-laundry.md "Garment list ও identification"): a garment's printed tag is Lane S's tag registry
 * (D-778), subject type `garment`. Nothing of core/tags is changed: this file registers the subject's reader when the laundry
 * module loads (the API's laundry module and every laundry service import it) and calls the registry's functions.
 *
 * - Issue: each garment taken in gets one tag, its code the garment's own number (`G-000001`, so the scanner and the typed
 *   number find the same garment), after the intake commits (the registry runs its own transaction); a garment that already
 *   has an active tag is skipped, so a retried intake tags nothing twice. A code someone else already took falls back to
 *   the registry's next garment-tag number (`GT-…`). With the Tags switch off (Settings → Inventory) nothing is issued and
 *   the garment's number is still found by the scan.
 * - Print and reprint: the garments' active tags through the label printer (`printTagLabels`: one `label` job at the
 *   branch, the lines answered for the browser too); a reprint is the same call; a lost tag is the registry's lost +
 *   reissue (a new `GT-…` code for the same garment).
 * - Scan: a code to its garment, wherever a garment is asked for (intake, the queues, QC, a batch, the hand over): the
 *   registry's resolve (a replaced tag follows to the garment all the same), else the garment's number.
 * - Retire: inside the hand over's transaction (garment-handover.ts) every tag of a garment that left the shop is retired;
 *   a voided garment's too.
 */

export const GARMENT_SUBJECT = "garment";

export const tagActorOf = (actor: JobActor): TagActor => ({ userId: actor.operator.id, scope: actor.scope });

registerTagSubject(GARMENT_SUBJECT, async (id, executor) => {
  const [row] = await executor
    .select({
      number: laundryGarments.number,
      kind: laundryGarments.kind,
      colour: laundryGarments.colour,
      status: laundryGarments.status,
      department: laundryGarments.department,
      locationId: laundryGarments.locationId,
      customerId: laundryGarments.customerId,
      jobId: laundryGarments.jobId,
      jobNumber: serviceJobs.number,
      customerName: customers.name,
    })
    .from(laundryGarments)
    .leftJoin(serviceJobs, eq(serviceJobs._id, laundryGarments.jobId))
    .leftJoin(customers, eq(customers._id, laundryGarments.customerId))
    .where(eq(laundryGarments._id, id))
    .limit(1);
  if (!row) return null;
  const where = row.department ? row.department.replace("_", " ") : row.status.replace("_", " ");
  return {
    type: GARMENT_SUBJECT,
    id,
    label: `${row.number} · ${[row.colour, row.kind].filter(Boolean).join(" ")}`,
    detail: [row.jobNumber, row.customerName, where].filter(Boolean).join(" · "),
    status: row.status,
    locationId: row.locationId,
    href: `/laundry/garments?garment=${id}`,
    customerId: row.customerId,
  };
});

/** The label a garment's tag keeps: "G-000001 Shirt · J-000012 · Nasrin". */
export function garmentTagLabel(garment: { number: string; kind: string; colour: string | null }, jobNumber: string | null, customerName: string | null): string {
  return [`${garment.number} ${[garment.colour, garment.kind].filter(Boolean).join(" ")}`, jobNumber, customerName].filter(Boolean).join(" · ").slice(0, 200);
}

/** The active garment tags of these garments, by garment id. */
export async function activeGarmentTags(garmentIds: readonly string[], executor: Executor = getDb()): Promise<Map<string, { id: string; code: string }>> {
  const out = new Map<string, { id: string; code: string }>();
  if (garmentIds.length === 0) return out;
  const rows = await executor
    .select({ id: tags._id, code: tags.code, subjectId: tags.subjectId })
    .from(tags)
    .where(and(eq(tags.subjectType, GARMENT_SUBJECT), inArray(tags.subjectId, [...garmentIds]), eq(tags.status, "active")))
    .orderBy(asc(tags.createdAt));
  for (const row of rows) if (row.subjectId) out.set(String(row.subjectId), { id: String(row.id), code: row.code });
  return out;
}

/**
 * Issues a tag for each garment without an active one (the intake calls it after its commit). Nothing while the Tags switch
 * is off. Answers the tags made.
 */
export async function tagGarments(garmentIds: readonly string[], actor: JobActor): Promise<TagView[]> {
  if (garmentIds.length === 0 || !(await tagsOn())) return [];
  const db = getDb();
  const rows = await db
    .select({ id: laundryGarments._id, number: laundryGarments.number, kind: laundryGarments.kind, colour: laundryGarments.colour, status: laundryGarments.status, locationId: laundryGarments.locationId, jobNumber: serviceJobs.number, customerName: customers.name })
    .from(laundryGarments)
    .leftJoin(serviceJobs, eq(serviceJobs._id, laundryGarments.jobId))
    .leftJoin(customers, eq(customers._id, laundryGarments.customerId))
    .where(inArray(laundryGarments._id, [...garmentIds]))
    .orderBy(asc(laundryGarments.number));
  const tagged = await activeGarmentTags(rows.map((row) => row.id));
  const wanted = rows.filter((row) => !tagged.has(row.id) && row.status !== "void" && row.status !== "delivered" && canAccessLocation(actor.scope, row.locationId));
  if (wanted.length === 0) return [];
  const inputs = (withCode: boolean) =>
    wanted.map((row) => ({
      kind: "garment" as const,
      subjectType: GARMENT_SUBJECT,
      subjectId: row.id,
      subjectLabel: garmentTagLabel(row, row.jobNumber ?? null, row.customerName ?? null),
      code: withCode ? row.number : null,
      locationId: row.locationId,
    }));
  try {
    return await issueTags(inputs(true), tagActorOf(actor));
  } catch (error) {
    // A garment number already carried by another tag (a card printed elsewhere): the registry's own numbers instead.
    if (error instanceof ValidationError && (error as { errors?: Record<string, string[]> }).errors?.code) return issueTags(inputs(false), tagActorOf(actor));
    throw error;
  }
}

export interface GarmentLabelsInput {
  garmentIds?: readonly string[];
  jobId?: string | null;
  format?: TagLabelFormat;
  copies?: number;
  locationId?: string | null;
  targetDeviceId?: string | null;
}

/** Print (or reprint) the garments' tags: a job's or the ones named. Garments still untagged are tagged first. */
export async function printGarmentLabels(input: GarmentLabelsInput, actor: JobActor): Promise<TagLabelPrintResult> {
  const db = getDb();
  let ids = [...new Set((input.garmentIds ?? []).map((id) => idOrNotFound(id, "Garment")))];
  if (input.jobId) {
    const jobId = idOrNotFound(input.jobId, "Job");
    const [job] = await db.select({ locationId: serviceJobs.locationId }).from(serviceJobs).where(eq(serviceJobs._id, jobId)).limit(1);
    if (!job || !canAccessLocation(actor.scope, job.locationId)) throw new NotFoundError("Job");
    const rows = await db.select({ id: laundryGarments._id, status: laundryGarments.status }).from(laundryGarments).where(eq(laundryGarments.jobId, jobId)).orderBy(asc(laundryGarments.number));
    ids = [...new Set([...ids, ...rows.filter((row) => row.status !== "void" && row.status !== "delivered").map((row) => row.id)])];
  }
  if (ids.length === 0) throw new ValidationError({ garmentIds: ["Choose the garments to print"] });
  const rows = await db.select({ id: laundryGarments._id, locationId: laundryGarments.locationId }).from(laundryGarments).where(inArray(laundryGarments._id, ids));
  const mine = rows.filter((row) => canAccessLocation(actor.scope, row.locationId)).map((row) => row.id);
  if (mine.length === 0) throw new NotFoundError("Garment");
  await tagGarments(mine, actor);
  const active = await activeGarmentTags(mine);
  const tagIds = mine.map((id) => active.get(id)?.id).filter((id): id is string => Boolean(id));
  if (tagIds.length === 0) throw new ValidationError("Tags are switched off in Settings → Inventory: switch them on to print garment tags");
  return printTagLabels({ tagIds, format: input.format, copies: input.copies, locationId: input.locationId ?? null, targetDeviceId: input.targetDeviceId ?? null }, tagActorOf(actor));
}

export interface GarmentScan {
  code: string;
  garmentId: string;
  /** The tag the code is (null: the garment's number was typed and no tag carries it). */
  tagId: string | null;
  /** The tag is active (a handed-over garment's tag is retired: the scan still names it). */
  active: boolean;
  tagStatus: TagStatus | null;
}

/** A scanned or typed code to its garment: the tag registry first, then the garment's number. 404 when neither. */
export async function scanGarmentCode(code: string, options: { locationId?: string | null }, actor: JobActor): Promise<GarmentScan> {
  const resolution = await resolveTag(code, { locationId: options.locationId ?? null, actor: tagActorOf(actor) });
  const db = getDb();
  if (resolution.found && resolution.tag && resolution.tag.subjectType === GARMENT_SUBJECT && resolution.tag.subjectId) {
    const [row] = await db.select({ id: laundryGarments._id, locationId: laundryGarments.locationId }).from(laundryGarments).where(eq(laundryGarments._id, resolution.tag.subjectId)).limit(1);
    if (!row || !canAccessLocation(actor.scope, row.locationId)) throw new NotFoundError("Garment");
    return { code: resolution.code, garmentId: row.id, tagId: resolution.tag.id, active: resolution.active, tagStatus: resolution.tag.status };
  }
  if (resolution.found) throw new NotFoundError("This code is not a garment's tag");
  const number = resolution.code || String(code ?? "").trim().toUpperCase();
  const [row] = number ? await db.select({ id: laundryGarments._id, locationId: laundryGarments.locationId, status: laundryGarments.status }).from(laundryGarments).where(eq(laundryGarments.number, number)).limit(1) : [];
  if (!row || !canAccessLocation(actor.scope, row.locationId)) throw new NotFoundError("Garment");
  return { code: number, garmentId: row.id, tagId: null, active: row.status !== "delivered" && row.status !== "void", tagStatus: null };
}

/** Inside the caller's transaction (a hand over, a void): every active tag of these garments retired. Answers how many. */
export async function retireGarmentTagsInTx(tx: Tx, garmentIds: readonly string[], reason: string, actor: JobActor): Promise<number> {
  let count = 0;
  for (const id of garmentIds) count += await retireTagsOfSubject(GARMENT_SUBJECT, id, reason, tagActorOf(actor), tx);
  return count;
}
