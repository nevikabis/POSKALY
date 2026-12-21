import { and, asc, eq, inArray } from "drizzle-orm";
import { getDb } from "@/lib/pg/client";
import {
  laundryGarmentMarks,
  laundryGarments,
  LAUNDRY_MARK_KINDS,
  LAUNDRY_MARK_STAGES,
  LAUNDRY_STAIN_TYPES,
  type LaundryMarkKind,
  type LaundryMarkStage,
  type LaundryPinJson,
  type LaundryStainType,
} from "@/lib/pg/schema";
import { withTransaction, type Executor, type Tx } from "@/lib/pg/transaction";
import { canAccessLocation } from "../../access/scope";
import { ConflictError, NotFoundError, ValidationError } from "../../api/errors";
import type { JobActor } from "../../service-jobs/job-actor";
import { recordJobEvent } from "../../service-jobs/job-events";
import { clean, idOrNotFound, requireKey, textOrNull } from "../laundry-access";

/**
 * BT L Laundry (D-780, 11-laundry.md "Stain ও damage record"): per garment, a stain (its type), damage, a tear, a missing
 * button or zip, a colour-bleed or shrink warning, where on the garment, a note and the photo (a stored file's key: the
 * files module uploads it, the page signs the link) with a pin on it (x, y in percent). Noted at intake, in process or at
 * hand over; read out at intake and at hand over (garments.ts `warningsOf`). A colour-bleed mark sets the garment's
 * `bleed_risk`, which a wash batch warns about. A mark recorded in error is voided, never deleted.
 */

export interface MarkInput {
  kind: LaundryMarkKind;
  stainType?: LaundryStainType | null;
  place?: string | null;
  note?: string | null;
  photoKey?: string | null;
  photoName?: string | null;
  pin?: LaundryPinJson | null;
  stage?: LaundryMarkStage;
}

export interface GarmentMarkView {
  id: string;
  garmentId: string;
  kind: LaundryMarkKind;
  stainType: LaundryStainType | null;
  place: string | null;
  note: string | null;
  photoKey: string | null;
  photoName: string | null;
  pin: LaundryPinJson | null;
  stage: LaundryMarkStage;
  status: "active" | "void";
  /** "Ink stain, left cuff", for the counter's warnings. */
  label: string;
  createdAt: Date;
}

const KIND_WORDS: Record<LaundryMarkKind, string> = {
  stain: "stain",
  damage: "damage",
  tear: "tear",
  missing_button: "missing button",
  missing_zip: "missing or broken zip",
  colour_bleed: "colour may bleed",
  shrink_risk: "may shrink",
  other: "note",
};

export function markLabel(mark: { kind: LaundryMarkKind; stainType: LaundryStainType | null; place: string | null; note: string | null }): string {
  const what = mark.kind === "stain" && mark.stainType && mark.stainType !== "unknown" ? `${mark.stainType} stain` : KIND_WORDS[mark.kind];
  const head = what.charAt(0).toUpperCase() + what.slice(1);
  return [mark.place ? `${head}, ${mark.place}` : head, mark.kind === "other" ? mark.note : null].filter(Boolean).join(": ");
}

const markView = (row: typeof laundryGarmentMarks.$inferSelect): GarmentMarkView => ({
  id: row._id,
  garmentId: row.garmentId,
  kind: row.kind,
  stainType: row.stainType ?? null,
  place: row.place ?? null,
  note: row.note ?? null,
  photoKey: row.photoKey ?? null,
  photoName: row.photoName ?? null,
  pin: row.pin ?? null,
  stage: row.stage,
  status: row.status,
  label: markLabel({ kind: row.kind, stainType: row.stainType ?? null, place: row.place ?? null, note: row.note ?? null }),
  createdAt: row.createdAt,
});

/** The marks of these garments (active and void), by garment. */
export async function marksOf(garmentIds: readonly string[], executor: Executor = getDb()): Promise<Map<string, GarmentMarkView[]>> {
  const out = new Map<string, GarmentMarkView[]>();
  if (garmentIds.length === 0) return out;
  const rows = await executor.select().from(laundryGarmentMarks).where(inArray(laundryGarmentMarks.garmentId, [...garmentIds])).orderBy(asc(laundryGarmentMarks.createdAt));
  for (const row of rows) {
    const list = out.get(row.garmentId) ?? [];
    list.push(markView(row));
    out.set(row.garmentId, list);
  }
  return out;
}

function checkPin(pin: unknown): LaundryPinJson | null {
  if (pin === null || pin === undefined) return null;
  const { x, y } = pin as { x?: unknown; y?: unknown };
  if (typeof x !== "number" || typeof y !== "number" || x < 0 || x > 100 || y < 0 || y > 100) throw new ValidationError({ pin: ["A pin is x and y from 0 to 100"] });
  return { x: Math.round(x * 100) / 100, y: Math.round(y * 100) / 100 };
}

/** Write marks on a garment inside the caller's transaction (intake, or one mark added later). */
export async function insertMarks(tx: Tx, garmentId: string, marks: readonly MarkInput[], stage: LaundryMarkStage, actor: JobActor, field = "marks"): Promise<void> {
  if (marks.length > 20) throw new ValidationError({ [field]: ["At most 20 marks at a time"] });
  let bleed = false;
  for (const [index, mark] of marks.entries()) {
    if (!(LAUNDRY_MARK_KINDS as readonly string[]).includes(mark.kind)) throw new ValidationError({ [`${field}.${index}.kind`]: ["Unknown mark"] });
    const stainType = mark.kind === "stain" ? (mark.stainType ?? "unknown") : null;
    if (stainType && !(LAUNDRY_STAIN_TYPES as readonly string[]).includes(stainType)) throw new ValidationError({ [`${field}.${index}.stainType`]: ["Unknown stain type"] });
    const markStage = mark.stage ?? stage;
    if (!(LAUNDRY_MARK_STAGES as readonly string[]).includes(markStage)) throw new ValidationError({ [`${field}.${index}.stage`]: ["Intake, process or hand over"] });
    if (mark.kind === "other" && !clean(mark.note)) throw new ValidationError({ [`${field}.${index}.note`]: ["Say what it is"] });
    const photoKey = textOrNull(mark.photoKey, 500);
    await tx.insert(laundryGarmentMarks).values({
      garmentId,
      kind: mark.kind,
      stainType,
      place: textOrNull(mark.place, 120),
      note: textOrNull(mark.note, 500),
      photoKey,
      photoName: photoKey ? (textOrNull(mark.photoName, 200) ?? "photo") : null,
      pin: photoKey ? checkPin(mark.pin) : null,
      stage: markStage,
      addedBy: actor.operator.id,
    });
    if (mark.kind === "colour_bleed") bleed = true;
  }
  if (bleed) await tx.update(laundryGarments).set({ bleedRisk: true, updatedAt: new Date() }).where(eq(laundryGarments._id, garmentId));
}

async function garmentFor(tx: Tx, id: string, actor: JobActor) {
  const [row] = await tx.select().from(laundryGarments).where(eq(laundryGarments._id, idOrNotFound(id, "Garment"))).for("update").limit(1);
  if (!row || !canAccessLocation(actor.scope, row.locationId)) throw new NotFoundError("Garment");
  return row;
}

/** Add a mark found later (in process, or at hand over with the customer). */
export async function addMark(garmentIdValue: string, input: MarkInput, actor: JobActor): Promise<GarmentMarkView[]> {
  requireKey(actor, "jobs.update", "Recording a stain or damage needs access to update jobs");
  const garmentId = await withTransaction("laundry.mark.add", async (tx) => {
    const garment = await garmentFor(tx, garmentIdValue, actor);
    if (garment.status === "void") throw new ConflictError(`${garment.number} is void`);
    const stage = input.stage ?? (garment.status === "received" ? "intake" : garment.status === "delivered" || garment.status === "ready" ? "handover" : "process");
    await insertMarks(tx, garment._id, [input], stage, actor);
    await recordJobEvent(tx, garment.jobId, "note", `${garment.number}: ${markLabel({ kind: input.kind, stainType: input.stainType ?? null, place: textOrNull(input.place, 120), note: textOrNull(input.note, 500) })}`, actor);
    return garment._id;
  });
  return (await marksOf([garmentId])).get(garmentId) ?? [];
}

/** Void a mark recorded in error; the bleed risk follows the marks left. */
export async function voidMark(garmentIdValue: string, markIdValue: string, actor: JobActor): Promise<GarmentMarkView[]> {
  requireKey(actor, "jobs.update", "Changing a stain or damage record needs access to update jobs");
  const markId = idOrNotFound(markIdValue, "Mark");
  const garmentId = await withTransaction("laundry.mark.void", async (tx) => {
    const garment = await garmentFor(tx, garmentIdValue, actor);
    const [row] = await tx
      .update(laundryGarmentMarks)
      .set({ status: "void", updatedAt: new Date() })
      .where(and(eq(laundryGarmentMarks._id, markId), eq(laundryGarmentMarks.garmentId, garment._id)))
      .returning();
    if (!row) throw new NotFoundError("Mark");
    if (row.kind === "colour_bleed") {
      const [left] = await tx
        .select({ id: laundryGarmentMarks._id })
        .from(laundryGarmentMarks)
        .where(and(eq(laundryGarmentMarks.garmentId, garment._id), eq(laundryGarmentMarks.kind, "colour_bleed"), eq(laundryGarmentMarks.status, "active")))
        .limit(1);
      if (!left) await tx.update(laundryGarments).set({ bleedRisk: false, updatedAt: new Date() }).where(eq(laundryGarments._id, garment._id));
    }
    return garment._id;
  });
  return (await marksOf([garmentId])).get(garmentId) ?? [];
}
