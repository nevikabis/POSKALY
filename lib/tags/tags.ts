import { and, desc, eq, ilike, inArray, or, sql, type SQL } from "drizzle-orm";
import { db } from "@/lib/pg/client";
import { locations, tagEvents, tags, type TagEventKind, type TagKind, type TagStatus } from "@/lib/pg/schema";
import { withTransaction, type Executor, type Tx } from "@/lib/pg/transaction";
import { canAccessLocation, type LocationScope } from "../access/scope";
import { ConflictError, isUniqueViolation, NotFoundError, uniqueViolationConstraint, ValidationError } from "../api/errors";
import { isValidId, newId } from "../ids";
import { nextDocumentNumber } from "../numbering";
import { normalizeInventorySettings } from "../settings/sections/inventory";
import { getSettingsLean } from "../settings/settings-store";
import { isTagCode, isTagKind, MAX_BULK_TAGS, normalizeTagCode, TAG_PREFIXES, tagCanEnd, tagIssueProblems, type TagIssueInput } from "./tag-rules";
import { readTagSubject, type TagSubjectView } from "./tag-subjects";

/**
 * BT Wave 1 Lane S (D-778; 00-shared-foundations.md "tags"): the tag registry, a shared feature (Settings → Inventory "Tags";
 * gym, laundry and hotel start with it on; plan feature `tags.codes`, which the contract gate checks).
 *
 * One code per thing. A tag is issued for a subject (a customer's member card, a garment of a job, a room's key) with the
 * shop's next number for its kind, taken inside the issuing transaction, or with a code typed in. A reissue ends the tag
 * (`replaced`, naming its successor) and issues the next one for the same subject in one transaction; a lost tag is `lost`
 * (optionally reissued at once); a retired one `retired`. None comes back, none is deleted: the code stays the business's,
 * so a scan of an old card says what became of it and which tag replaced it. One active tag per subject and kind.
 *
 * `resolveTag(code)` is the scan: the tag, what it stands for read live (tag-subjects.ts), and the active tag that replaced it
 * when it is no longer active. A scan that names its branch is written down (`scanned`). Reads always answer; a write while
 * the switch is off is 400.
 */

export const TAGS_OFF_MESSAGE = "Tags are switched off in Settings → Inventory";
const NUMBER_KIND = "tag";
const OWN_NUMBER = /^(MC|GT|RK|TG)-\d+$/;

export interface TagActor {
  userId: string;
  scope: LocationScope;
}

export interface TagView {
  id: string;
  code: string;
  kind: TagKind;
  subjectType: string;
  subjectId: string | null;
  subjectLabel: string | null;
  status: TagStatus;
  locationId: string | null;
  locationName: string | null;
  replacesId: string | null;
  replacedById: string | null;
  numbered: boolean;
  prints: number;
  note: string | null;
  issuedBy: string | null;
  issuedAt: string;
  endedAt: string | null;
  endReason: string | null;
  lastScannedAt: string | null;
}

export interface TagEventView {
  id: string;
  kind: TagEventKind;
  locationId: string | null;
  otherTagId: string | null;
  printJobId: string | null;
  note: string | null;
  by: string | null;
  at: string;
}

export interface TagDetail extends TagView {
  events: TagEventView[];
  subject: TagSubjectView | null;
}

export interface TagResolution {
  /** The code as read (normalised). */
  code: string;
  found: boolean;
  tag: TagView | null;
  /** What it stands for, live (null: no reader, or the subject is gone: the tag's own label still says). */
  subject: TagSubjectView | null;
  /** The tag is active: the scan may be acted on. */
  active: boolean;
  /** A replaced tag's active successor (followed along the chain), when there is one. */
  current: TagView | null;
}

export async function tagsOn(): Promise<boolean> {
  const settings = await getSettingsLean();
  return normalizeInventorySettings((settings as { inventory?: unknown }).inventory).tags === true;
}

async function assertTagsOn(): Promise<void> {
  if (!(await tagsOn())) throw new ValidationError(TAGS_OFF_MESSAGE);
}

function viewOf(row: typeof tags.$inferSelect, locationName: string | null): TagView {
  return {
    id: String(row._id),
    code: row.code,
    kind: row.kind,
    subjectType: row.subjectType,
    subjectId: row.subjectId ? String(row.subjectId) : null,
    subjectLabel: row.subjectLabel ?? null,
    status: row.status,
    locationId: row.locationId ? String(row.locationId) : null,
    locationName,
    replacesId: row.replacesId ? String(row.replacesId) : null,
    replacedById: row.replacedById ? String(row.replacedById) : null,
    numbered: row.numbered,
    prints: row.prints,
    note: row.note ?? null,
    issuedBy: row.issuedBy ? String(row.issuedBy) : null,
    issuedAt: row.createdAt.toISOString(),
    endedAt: row.endedAt ? row.endedAt.toISOString() : null,
    endReason: row.endReason ?? null,
    lastScannedAt: row.lastScannedAt ? row.lastScannedAt.toISOString() : null,
  };
}

async function viewsWhere(where: SQL | undefined, executor: Executor, limit = 200): Promise<TagView[]> {
  const rows = await executor
    .select({ tag: tags, locationName: locations.name })
    .from(tags)
    .leftJoin(locations, eq(locations._id, tags.locationId))
    .where(where)
    .orderBy(desc(tags.createdAt))
    .limit(limit);
  return rows.map(({ tag, locationName }) => viewOf(tag, locationName ?? null));
}

async function tagById(tagId: string, executor: Executor): Promise<TagView> {
  if (!isValidId(tagId)) throw new NotFoundError("Tag");
  const [view] = await viewsWhere(eq(tags._id, tagId.toLowerCase()), executor, 1);
  if (!view) throw new NotFoundError("Tag");
  return view;
}

export interface TagQuery {
  search?: string | null;
  kind?: TagKind | null;
  status?: TagStatus | "any" | null;
  subjectType?: string | null;
  subjectId?: string | null;
  limit?: number | null;
}

/** The tags, newest first: by code or subject label (`search`), kind, status (active by default), subject. */
export async function listTags(query: TagQuery = {}): Promise<TagView[]> {
  const where: SQL[] = [];
  const status = query.status ?? "active";
  if (status !== "any") where.push(eq(tags.status, status));
  if (query.kind && isTagKind(query.kind)) where.push(eq(tags.kind, query.kind));
  if (query.subjectType) where.push(eq(tags.subjectType, query.subjectType));
  if (query.subjectId && isValidId(query.subjectId)) where.push(eq(tags.subjectId, query.subjectId.toLowerCase()));
  const search = (query.search ?? "").trim();
  if (search) {
    const pattern = `%${search.replace(/[%_\\]/g, (match) => `\\${match}`)}%`;
    where.push(or(ilike(tags.code, pattern), ilike(tags.subjectLabel, pattern))!);
  }
  const limit = Math.min(Math.max(Math.trunc(query.limit ?? 100), 1), 500);
  return viewsWhere(where.length ? and(...where) : undefined, db, limit);
}

/** Every tag a subject has had (active first, then newest). */
export async function tagsOfSubject(subjectType: string, subjectId: string): Promise<TagView[]> {
  if (!isValidId(subjectId)) return [];
  const rows = await viewsWhere(and(eq(tags.subjectType, subjectType), eq(tags.subjectId, subjectId.toLowerCase())), db, 100);
  return rows.sort((a, b) => Number(b.status === "active") - Number(a.status === "active"));
}

/** A tag with its history and its subject read live. */
export async function readTag(tagId: string): Promise<TagDetail> {
  const tag = await tagById(tagId, db);
  const events = await db.select().from(tagEvents).where(eq(tagEvents.tagId, tag.id)).orderBy(desc(tagEvents.createdAt)).limit(200);
  return {
    ...tag,
    events: events.map((event) => ({
      id: String(event._id),
      kind: event.kind,
      locationId: event.locationId ? String(event.locationId) : null,
      otherTagId: event.otherTagId ? String(event.otherTagId) : null,
      printJobId: event.printJobId ? String(event.printJobId) : null,
      note: event.note ?? null,
      by: event.by ? String(event.by) : null,
      at: event.createdAt.toISOString(),
    })),
    subject: await readTagSubject(tag.subjectType, tag.subjectId),
  };
}

async function writeEvent(tx: Executor, event: { tagId: string; kind: TagEventKind; by: string | null; locationId?: string | null; otherTagId?: string | null; printJobId?: string | null; note?: string | null; details?: Record<string, unknown> | null }): Promise<void> {
  await tx.insert(tagEvents).values({
    _id: newId(),
    tagId: event.tagId,
    kind: event.kind,
    locationId: event.locationId ?? null,
    otherTagId: event.otherTagId ?? null,
    printJobId: event.printJobId ?? null,
    note: event.note?.trim().slice(0, 500) || null,
    details: event.details ?? null,
    by: event.by,
  });
}

function checkLocation(locationId: string | null | undefined, actor: TagActor): string | null {
  if (!locationId) return null;
  if (!isValidId(locationId) || !canAccessLocation(actor.scope, locationId.toLowerCase())) throw new ValidationError({ locationId: ["Choose a branch you work at"] });
  return locationId.toLowerCase();
}

/** The code a new tag carries: the one typed in (checked), else the next number of its kind (inside `tx`). */
async function codeFor(kind: TagKind, typed: string | null | undefined, tx: Tx): Promise<{ code: string; numbered: boolean }> {
  if (typed !== undefined && typed !== null && typed !== "") {
    const code = normalizeTagCode(typed);
    if (!isTagCode(code)) throw new ValidationError({ code: ["Letters, digits and - _ . / : only"] });
    if (OWN_NUMBER.test(code)) throw new ValidationError({ code: ["This shape is the shop's own numbering: leave the code empty to take the next number"] });
    return { code, numbered: false };
  }
  const prefix = TAG_PREFIXES[kind];
  return { code: await nextDocumentNumber({ kind: NUMBER_KIND, prefix, seedFrom: { column: tags.code }, tx }), numbered: true };
}

function writeFailed(error: unknown): never {
  if (isUniqueViolation(error)) {
    if (uniqueViolationConstraint(error) === "tags_active_subject_key") throw new ConflictError("It already has an active tag of this kind: reissue it instead");
    throw new ValidationError({ code: ["This code is already used"] });
  }
  throw error;
}

async function insertTag(tx: Tx, input: TagIssueInput & { replacesId?: string | null }, actor: TagActor): Promise<string> {
  const { code, numbered } = await codeFor(input.kind, input.code, tx);
  const id = newId();
  try {
    await tx.insert(tags).values({
      _id: id,
      code,
      kind: input.kind,
      subjectType: input.subjectType,
      subjectId: input.subjectId ? input.subjectId.toLowerCase() : null,
      subjectLabel: input.subjectLabel?.trim().slice(0, 200) || null,
      status: "active",
      locationId: checkLocation(input.locationId, actor),
      replacesId: input.replacesId ?? null,
      numbered,
      note: input.note?.trim().slice(0, 500) || null,
      issuedBy: actor.userId,
    });
  } catch (error) {
    writeFailed(error);
  }
  return id;
}

async function labelFor(input: TagIssueInput, tx: Tx): Promise<string | null> {
  const typed = input.subjectLabel?.trim();
  if (typed) return typed;
  const subject = await readTagSubject(input.subjectType, input.subjectId ?? null, tx);
  return subject?.label ?? null;
}

function assertIssue(input: TagIssueInput): void {
  const problems = tagIssueProblems(input);
  if (input.subjectId && !isValidId(input.subjectId)) problems.subjectId = ["Not found"];
  if (Object.keys(problems).length > 0) throw new ValidationError(problems);
}

/** Issues one tag (see the module comment). */
export async function issueTag(input: TagIssueInput, actor: TagActor): Promise<TagView> {
  await assertTagsOn();
  assertIssue(input);
  const id = await withTransaction("tags.issue", async (tx: Tx) => {
    const tagId = await insertTag(tx, { ...input, subjectLabel: await labelFor(input, tx) }, actor);
    await writeEvent(tx, { tagId, kind: "issued", by: actor.userId, locationId: input.locationId ?? null, note: input.note ?? null });
    return tagId;
  });
  return tagById(id, db);
}

/** Issues up to 200 tags in one transaction (a laundry's six garments, a hotel's keys): all or none. */
export async function issueTags(inputs: readonly TagIssueInput[], actor: TagActor): Promise<TagView[]> {
  await assertTagsOn();
  if (inputs.length === 0) return [];
  if (inputs.length > MAX_BULK_TAGS) throw new ValidationError({ tags: [`At most ${MAX_BULK_TAGS} at once`] });
  inputs.forEach(assertIssue);
  const ids = await withTransaction("tags.issueMany", async (tx: Tx) => {
    const made: string[] = [];
    for (const input of inputs) {
      const tagId = await insertTag(tx, { ...input, subjectLabel: await labelFor(input, tx) }, actor);
      await writeEvent(tx, { tagId, kind: "issued", by: actor.userId, locationId: input.locationId ?? null, note: input.note ?? null });
      made.push(tagId);
    }
    return made;
  });
  const views = await viewsWhere(inArray(tags._id, ids), db, ids.length);
  const order = new Map(ids.map((id, index) => [id, index]));
  return views.sort((a, b) => (order.get(a.id) ?? 0) - (order.get(b.id) ?? 0));
}

async function lockActive(tx: Tx, tagId: string): Promise<typeof tags.$inferSelect> {
  if (!isValidId(tagId)) throw new NotFoundError("Tag");
  const [row] = await tx.select().from(tags).where(eq(tags._id, tagId.toLowerCase())).for("update").limit(1);
  if (!row) throw new NotFoundError("Tag");
  if (!tagCanEnd(row.status)) throw new ConflictError(`The tag is ${row.status} already`);
  return row;
}

async function endTag(tx: Tx, row: typeof tags.$inferSelect, status: Exclude<TagStatus, "active">, reason: string | null, actor: TagActor): Promise<void> {
  const now = new Date();
  await tx
    .update(tags)
    .set({ status, endedAt: now, endedBy: actor.userId, endReason: reason?.trim().slice(0, 500) || null, updatedAt: now })
    .where(eq(tags._id, row._id));
}

/** Ends the tag and issues the next one for the same subject and kind in one transaction (a new code, or one typed in). */
async function replaceTag(tx: Tx, row: typeof tags.$inferSelect, input: { reason?: string | null; code?: string | null; locationId?: string | null; subjectLabel?: string | null }, actor: TagActor, why: "reissued" | "lost"): Promise<string> {
  await endTag(tx, row, why === "lost" ? "lost" : "replaced", input.reason ?? null, actor);
  const newIdValue = await insertTag(
    tx,
    {
      kind: row.kind,
      subjectType: row.subjectType,
      subjectId: row.subjectId,
      subjectLabel: input.subjectLabel ?? row.subjectLabel,
      code: input.code ?? null,
      locationId: input.locationId ?? row.locationId,
      note: row.note,
      replacesId: row._id,
    },
    actor,
  );
  await tx.update(tags).set({ replacedById: newIdValue }).where(eq(tags._id, row._id));
  await writeEvent(tx, { tagId: row._id, kind: why, by: actor.userId, otherTagId: newIdValue, note: input.reason ?? null, locationId: input.locationId ?? null });
  await writeEvent(tx, { tagId: newIdValue, kind: "issued", by: actor.userId, otherTagId: row._id, note: input.reason ?? null, locationId: input.locationId ?? null });
  return newIdValue;
}

/** Reissue: the old tag `replaced` (naming the new one), a new tag for the same subject. Answers the new tag. */
/** BT hotel test fixes (D-796): `subjectLabel` renames the new tag (a room key moved to another door). */
export async function reissueTag(tagId: string, input: { reason?: string | null; code?: string | null; locationId?: string | null; subjectLabel?: string | null }, actor: TagActor): Promise<TagView> {
  await assertTagsOn();
  const id = await withTransaction("tags.reissue", async (tx: Tx) => replaceTag(tx, await lockActive(tx, tagId), input, actor, "reissued"));
  return tagById(id, db);
}

/** Lost: the tag `lost`; with `reissue`, a new one for the same subject at once (answered); else the lost tag is answered. */
export async function markTagLost(tagId: string, input: { reason?: string | null; reissue?: boolean; code?: string | null; locationId?: string | null }, actor: TagActor): Promise<TagView> {
  await assertTagsOn();
  const id = await withTransaction("tags.lost", async (tx: Tx) => {
    const row = await lockActive(tx, tagId);
    if (input.reissue) return replaceTag(tx, row, input, actor, "lost");
    await endTag(tx, row, "lost", input.reason ?? null, actor);
    await writeEvent(tx, { tagId: row._id, kind: "lost", by: actor.userId, note: input.reason ?? null, locationId: input.locationId ?? null });
    return row._id;
  });
  return tagById(id, db);
}

/** Retire: the thing is gone or no longer tagged (a member left, a garment handed back for good). */
export async function retireTag(tagId: string, input: { reason?: string | null }, actor: TagActor): Promise<TagView> {
  await assertTagsOn();
  const id = await withTransaction("tags.retire", async (tx: Tx) => {
    const row = await lockActive(tx, tagId);
    await endTag(tx, row, "retired", input.reason ?? null, actor);
    await writeEvent(tx, { tagId: row._id, kind: "retired", by: actor.userId, note: input.reason ?? null });
    return row._id;
  });
  return tagById(id, db);
}

/** Retires every active tag of a subject (Wave 2: a garment handed back, a membership ended). Answers how many. */
export async function retireTagsOfSubject(subjectType: string, subjectId: string, reason: string | null, actor: TagActor, executor?: Tx): Promise<number> {
  if (!isValidId(subjectId)) return 0;
  const run = async (tx: Tx) => {
    const rows = await tx
      .select()
      .from(tags)
      .where(and(eq(tags.subjectType, subjectType), eq(tags.subjectId, subjectId.toLowerCase()), eq(tags.status, "active")))
      .for("update");
    for (const row of rows) {
      await endTag(tx, row, "retired", reason, actor);
      await writeEvent(tx, { tagId: row._id, kind: "retired", by: actor.userId, note: reason });
    }
    return rows.length;
  };
  return executor ? run(executor) : withTransaction("tags.retireSubject", run);
}

/**
 * The scan: a code to its tag and subject (see the module comment). `locationId` (the branch the scan was made at) writes a
 * `scanned` event while the switch is on. Never throws for an unknown code: `found: false`.
 */
export async function resolveTag(rawCode: string, options: { locationId?: string | null; actor?: TagActor | null } = {}): Promise<TagResolution> {
  const code = normalizeTagCode(rawCode);
  const empty: TagResolution = { code, found: false, tag: null, subject: null, active: false, current: null };
  if (!code || !isTagCode(code)) return empty;
  const [tag] = await viewsWhere(eq(tags.code, code), db, 1);
  if (!tag) return empty;
  let current: TagView | null = null;
  if (tag.status !== "active") {
    let next = tag.replacedById;
    for (let guard = 0; next && guard < 20; guard += 1) {
      const [step] = await viewsWhere(eq(tags._id, next), db, 1);
      if (!step) break;
      if (step.status === "active") {
        current = step;
        break;
      }
      next = step.replacedById;
    }
  }
  const locationId = options.locationId && isValidId(options.locationId) ? options.locationId.toLowerCase() : null;
  if (locationId && options.actor && canAccessLocation(options.actor.scope, locationId) && (await tagsOn())) {
    const now = new Date();
    await withTransaction("tags.scan", async (tx: Tx) => {
      await tx.update(tags).set({ lastScannedAt: now }).where(eq(tags._id, tag.id));
      await writeEvent(tx, { tagId: tag.id, kind: "scanned", by: options.actor!.userId, locationId });
    });
    tag.lastScannedAt = now.toISOString();
  }
  return { code, found: true, tag, subject: await readTagSubject(tag.subjectType, tag.subjectId), active: tag.status === "active", current };
}

/** Marks tags printed (the label route, after its print job is queued). */
export async function markTagsPrinted(tagIds: readonly string[], printJobId: string | null, actor: TagActor, locationId: string | null): Promise<void> {
  const ids = tagIds.filter(isValidId).map((id) => id.toLowerCase());
  if (ids.length === 0) return;
  await withTransaction("tags.printed", async (tx: Tx) => {
    await tx.update(tags).set({ prints: sql`${tags.prints} + 1`, updatedAt: new Date() }).where(inArray(tags._id, ids));
    for (const tagId of ids) await writeEvent(tx, { tagId, kind: "printed", by: actor.userId, printJobId, locationId });
  });
}

/** The tags of these ids (the label print reads them), in the order asked. */
export async function tagsByIds(tagIds: readonly string[]): Promise<TagView[]> {
  const ids = [...new Set(tagIds.filter(isValidId).map((id) => id.toLowerCase()))];
  if (ids.length === 0) return [];
  const views = await viewsWhere(inArray(tags._id, ids), db, ids.length);
  const byId = new Map(views.map((view) => [view.id, view]));
  return ids.map((id) => byId.get(id)).filter((view): view is TagView => view !== undefined);
}
