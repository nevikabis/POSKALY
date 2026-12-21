import { and, asc, eq, inArray } from "drizzle-orm";
import { db } from "@/lib/pg/client";
import { stockSerialEvents, stockSerials, UNIT_PHOTO_LIMIT, unitPhotos } from "@/lib/pg/schema";
import { withTransaction, type Executor, type Tx } from "@/lib/pg/transaction";
import { hasPermission } from "@/lib/access/permissions";
import { AuthorizationError, NotFoundError, ValidationError } from "@/lib/api/errors";
import { isValidId, newId } from "@/lib/ids";
import { findUploadedFile } from "@/lib/port-shims/uploads";
import { unitFor, type UnitActor } from "./device-units";

/**
 * BT E (D-775; docs/business-types/03-electronics.md "Used Grade A/B/C"): the photos behind a used unit's grade. Each is an
 * uploaded image (`files`), at most eight live per unit, in the order added. Taken off: voided, never deleted. Each change
 * leaves an `edited` event on the unit's trace. Who may grade a unit may add or void its photos; the till's cashier sees them.
 */

export { UNIT_PHOTO_LIMIT };

export interface UnitPhotoView {
  id: string;
  fileId: string;
  caption: string | null;
  addedAt: string;
}

export interface UnitPhotoInput {
  fileId: string;
  caption?: string | null;
}

const WRITE_PHOTOS = ["inventory.adjust", "products.edit"] as const;
export const UNIT_PHOTO_CAPTION_MAX = 120;

const clean = (value: unknown) => (typeof value === "string" ? value.trim().replace(/\s+/g, " ") : "");

/** A photo's problems by field (pure; the screen checks the same before it sends). `live`: the unit's live photos now. */
export function unitPhotoProblems(input: Partial<UnitPhotoInput>, live: number): Record<string, string[]> {
  const problems: Record<string, string[]> = {};
  if (!input.fileId || !isValidId(input.fileId)) problems.fileId = ["Upload the photo first"];
  if (clean(input.caption).length > UNIT_PHOTO_CAPTION_MAX) problems.caption = [`At most ${UNIT_PHOTO_CAPTION_MAX} characters`];
  if (live >= UNIT_PHOTO_LIMIT) problems.photos = [`At most ${UNIT_PHOTO_LIMIT} photos per unit: take one off first`];
  return problems;
}

function viewOf(row: typeof unitPhotos.$inferSelect): UnitPhotoView {
  return { id: String(row._id), fileId: String(row.fileId), caption: row.caption ?? null, addedAt: row.createdAt.toISOString() };
}

async function livePhotos(executor: Executor, serialId: string): Promise<UnitPhotoView[]> {
  const rows = await executor
    .select()
    .from(unitPhotos)
    .where(and(eq(unitPhotos.serialId, serialId), eq(unitPhotos.status, "active")))
    .orderBy(asc(unitPhotos.sort), asc(unitPhotos._id));
  return rows.map(viewOf);
}

/** Each unit's live photo files, in order (one read), for the till's pick. */
export async function unitPhotoFilesOf(serialIds: readonly string[], executor: Executor = db): Promise<Map<string, string[]>> {
  const out = new Map<string, string[]>();
  if (serialIds.length === 0) return out;
  const rows = await executor
    .select({ serialId: unitPhotos.serialId, fileId: unitPhotos.fileId })
    .from(unitPhotos)
    .where(and(inArray(unitPhotos.serialId, [...serialIds]), eq(unitPhotos.status, "active")))
    .orderBy(asc(unitPhotos.sort), asc(unitPhotos._id));
  for (const row of rows) out.set(String(row.serialId), [...(out.get(String(row.serialId)) ?? []), String(row.fileId)]);
  return out;
}

/** A unit's live photos. */
export async function listUnitPhotos(serialId: string, actor: UnitActor): Promise<{ serialId: string; photos: UnitPhotoView[] }> {
  const unit = await unitFor(serialId, actor);
  return { serialId: unit.id, photos: await livePhotos(db, unit.id) };
}

/** Add an uploaded image to a unit's photos (sold units too: the record of the condition it left in). */
export async function addUnitPhoto(serialId: string, input: UnitPhotoInput, actor: UnitActor): Promise<{ serialId: string; photos: UnitPhotoView[] }> {
  if (!WRITE_PHOTOS.some((key) => hasPermission(actor.permissions, key))) throw new AuthorizationError("You cannot add a unit's photos");
  const first = unitPhotoProblems(input, 0);
  if (Object.keys(first).length > 0) throw new ValidationError(first);
  const fileId = input.fileId.toLowerCase();
  const file = await findUploadedFile(fileId);
  if (!file) throw new ValidationError({ fileId: ["Upload the photo first"] });
  if (!String(file.contentType ?? "").startsWith("image/")) throw new ValidationError({ fileId: ["A photo: an image file"] });
  const caption = clean(input.caption) || null;
  return withTransaction("electronics.units.photos.add", async (tx: Tx) => {
    const unit = await unitFor(serialId, actor, tx);
    // The unit's row locked: two adds at once count each other.
    await tx.select({ id: stockSerials._id }).from(stockSerials).where(eq(stockSerials._id, unit.id)).limit(1).for("update");
    const live = await livePhotos(tx, unit.id);
    if (live.some((photo) => photo.fileId === fileId)) return { serialId: unit.id, photos: live };
    const problems = unitPhotoProblems(input, live.length);
    if (Object.keys(problems).length > 0) throw new ValidationError(problems);
    await tx.insert(unitPhotos).values({ _id: newId(), serialId: unit.id, fileId, caption, sort: live.length, status: "active", addedBy: actor.userId });
    await tx.insert(stockSerialEvents).values({ _id: newId(), serialId: unit.id, kind: "edited", refType: "manual", byUserId: actor.userId, note: `Photo added${caption ? `: ${caption}` : ""}`.slice(0, 300) });
    return { serialId: unit.id, photos: await livePhotos(tx, unit.id) };
  });
}

/** Take a photo off a unit: voided, kept. A retry answers the photos as they are. */
export async function voidUnitPhoto(serialId: string, photoId: string, actor: UnitActor): Promise<{ serialId: string; photos: UnitPhotoView[] }> {
  if (!WRITE_PHOTOS.some((key) => hasPermission(actor.permissions, key))) throw new AuthorizationError("You cannot take a unit's photos off");
  if (!isValidId(photoId)) throw new NotFoundError("Photo not found");
  return withTransaction("electronics.units.photos.void", async (tx: Tx) => {
    const unit = await unitFor(serialId, actor, tx);
    const [row] = await tx
      .select()
      .from(unitPhotos)
      .where(and(eq(unitPhotos._id, photoId.toLowerCase()), eq(unitPhotos.serialId, unit.id)))
      .limit(1)
      .for("update");
    if (!row) throw new NotFoundError("Photo not found");
    if (row.status === "active") {
      await tx.update(unitPhotos).set({ status: "void", voidedAt: new Date(), voidedBy: actor.userId, updatedAt: new Date() }).where(eq(unitPhotos._id, String(row._id)));
      await tx.insert(stockSerialEvents).values({ _id: newId(), serialId: unit.id, kind: "edited", refType: "manual", byUserId: actor.userId, note: `Photo taken off${row.caption ? `: ${row.caption}` : ""}`.slice(0, 300) });
    }
    return { serialId: unit.id, photos: await livePhotos(tx, unit.id) };
  });
}
