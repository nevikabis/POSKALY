import "server-only";

import { and, asc, count, eq, inArray, isNull, sql } from "drizzle-orm";
import { db } from "@/lib/pg/client";
import {
  HOTEL_GUEST_DOCUMENT_KINDS,
  hotelGuestDocuments,
  hotelGuests,
  users,
  type HotelGuestDocumentKind,
  type HotelGuestDocumentRow,
  type HotelGuestDocumentType,
} from "@/lib/pg/schema";
import { requireTenantId } from "@/lib/port-shims/tenancy";
import { TransactionOutcomeUnknownError, withTransaction, type Executor, type Tx } from "@/lib/pg/transaction";
import { hasPermission } from "../../access/permissions";
import { ConflictError, NotFoundError } from "../../api/errors";
import { audit, type AuditContext } from "../../audit";
import { newId } from "../../ids";
import { actorIdOf, FRONT_DESK_KEYS, requireDesk } from "../front-desk/front-desk-access";
import { failIf, HOTEL_KEYS, idOrNotFound, mayHotel, problemsBag, requireHotel, textOrNull, type HotelViewer } from "../hotel-access";
import { deletePaperObjects, readPaper, readPaperFile, storePaper, type StoredPaper } from "./guest-paper-files";
import { guestPaperToken, readGuestPaperToken } from "./guest-paper-links";

/**
 * D-871 (POS-167; posmic packages/core/src/hotel/guests/guest-papers.ts): the papers of a hotel guest (`hotel_guest_documents`):
 * passport, national ID, driving licence, visa, other. (./guest-documents.ts is about the numbers of identity documents.)
 *
 * - Adding: `hotel.reserve`, `hotel.setup` or `hotel.front_desk`. A PDF, JPG or PNG of at most 10 MB whose bytes are what it
 *   says; at most 20 current papers a guest; an archived guest takes none.
 * - Seeing every paper and opening one: `hotel.guest_ids`. Changing any: that and one of the adding keys.
 * - Without `hotel.guest_ids` nothing is ever opened. The list then holds what this person added in the last 24 hours, which
 *   they may rename, replace or remove (a wrong file taken back), and how many papers there are.
 * - Opened through a link of two minutes for that person (./guest-paper-links.ts).
 * - Every add, change, removal and opening is in the activity log on the guest, naming the paper's kind and id: never a name, a
 *   storage key or a number. An opening's line is written before the bytes are handed over.
 * - A removed paper keeps its row without its keys or its name; its object is deleted after the commit.
 *
 * Posify: the person's name comes from `users` (posmic's `staff`); customers are never erased here, so posmic's erasure of an
 * erased customer's papers is left out.
 */

export const GUEST_PAPER_LIMIT = 20;
const OWN_PAPER_MS = 24 * 3_600_000;
const ADDERS = [HOTEL_KEYS.reserve, HOTEL_KEYS.setup, FRONT_DESK_KEYS.frontDesk] as const;

const KIND_WORDS: Readonly<Record<HotelGuestDocumentKind, string>> = { passport: "passport", nid: "national ID", driving_licence: "driving licence", visa: "visa", other: "other paper" };
const EXTENSIONS: Readonly<Record<HotelGuestDocumentType, string>> = { "application/pdf": "pdf", "image/jpeg": "jpg", "image/png": "png" };

/** Who acts: a member at a browser or a cashier switched in at the till. */
export interface GuestPaperActor {
  viewer: HotelViewer;
  audit: AuditContext;
}

export interface GuestPaperView {
  id: string;
  kind: HotelGuestDocumentKind;
  name: string | null;
  contentType: HotelGuestDocumentType;
  size: number;
  addedAt: string;
  addedBy: string | null;
  mayChange: boolean;
}

export interface GuestPaperList {
  documents: GuestPaperView[];
  /** Every current paper of the guest, those not listed for this person too. */
  count: number;
  limit: number;
  mayOpen: boolean;
  mayAdd: boolean;
}

export interface GuestPaperChange {
  kind?: HotelGuestDocumentKind;
  name?: string | null;
  data?: string;
}

const mayOpenPapers = (viewer: HotelViewer): boolean => mayHotel(viewer, HOTEL_KEYS.guestIds);
const mayAddPapers = (viewer: HotelViewer): boolean => hasPermission(viewer.permissions, [...ADDERS]);

function addedLately(row: HotelGuestDocumentRow, viewer: HotelViewer): boolean {
  return row.addedBy !== null && row.addedBy === actorIdOf(viewer) && Date.now() - row.createdAt.getTime() < OWN_PAPER_MS;
}

const mayChangePaper = (row: HotelGuestDocumentRow, viewer: HotelViewer): boolean => mayAddPapers(viewer) && (mayOpenPapers(viewer) || addedLately(row, viewer));

function requireChange(row: HotelGuestDocumentRow, viewer: HotelViewer): void {
  if (!mayChangePaper(row, viewer)) requireHotel(viewer, HOTEL_KEYS.guestIds, "You may change only the documents you added in the last 24 hours");
}

function viewOf(row: HotelGuestDocumentRow, viewer: HotelViewer): GuestPaperView {
  return {
    id: row._id,
    kind: row.kind,
    name: row.name,
    contentType: row.contentType,
    size: row.size,
    addedAt: row.createdAt.toISOString(),
    addedBy: row.addedByName,
    mayChange: mayChangePaper(row, viewer),
  };
}

const isCurrent = isNull(hotelGuestDocuments.removedAt);
const ofGuest = (guestId: string) => and(eq(hotelGuestDocuments.guestId, guestId), isCurrent);
const onePaper = (guestId: string, documentId: string) => and(eq(hotelGuestDocuments._id, documentId), ofGuest(guestId));

async function countPapers(executor: Executor, guestId: string): Promise<number> {
  const [row] = await executor.select({ kept: count() }).from(hotelGuestDocuments).where(ofGuest(guestId));
  return row?.kept ?? 0;
}

/** Why the guest takes no paper, or null: archived. */
async function closedTo(executor: Executor, guestId: string): Promise<string | null> {
  const [guest] = await executor.select({ status: hotelGuests.status }).from(hotelGuests).where(eq(hotelGuests._id, guestId)).limit(1);
  if (!guest) throw new NotFoundError("Guest");
  return guest.status === "active" ? null : "This guest is archived: restore them to add documents";
}

async function assertTakesPapers(executor: Executor, guestId: string): Promise<void> {
  const reason = await closedTo(executor, guestId);
  if (reason) throw new ConflictError(reason);
}

function assertRoom(kept: number): void {
  if (kept >= GUEST_PAPER_LIMIT) throw new ConflictError(`A guest keeps at most ${GUEST_PAPER_LIMIT} documents: remove one first`);
}

/**
 * Holds the guests until the commit. The row is written, not only locked: a unit of work reads one snapshot, so whoever waited
 * here must start again to see the papers the other one added (a written row makes it, a lock alone does not).
 */
async function holdGuests(tx: Tx, ids: readonly string[]): Promise<void> {
  await tx.update(hotelGuests).set({ updatedAt: sql`${hotelGuests.updatedAt}` }).where(inArray(hotelGuests._id, [...ids]));
}

/** Several papers of one guest are sent together: more tries than a unit of work has by itself. */
const HOLD = { maxAttempts: 10 } as const;

type PaperEvent = "added" | "changed" | "removed" | "opened";
const EVENT_ACTIONS = { added: "CREATE", changed: "UPDATE", removed: "DELETE", opened: "EXPORT" } as const;

async function logPaper(tx: Tx, context: AuditContext, event: PaperEvent, paper: Pick<HotelGuestDocumentRow, "_id" | "guestId" | "kind">, fields?: string[]): Promise<void> {
  await audit(
    context,
    {
      action: EVENT_ACTIONS[event],
      resource: "hotelGuest",
      resourceId: paper.guestId,
      changes: { summary: `Guest's document ${event}: ${KIND_WORDS[paper.kind]}`, ...(fields ? { fields } : {}) },
      metadata: { event: `document_${event}`, documentId: paper._id, documentKind: paper.kind },
    },
    { tx },
  );
}

/** Who hands a file in, with their name as it is now. */
async function adderOf(tx: Tx, viewer: HotelViewer): Promise<{ addedBy: string | null; addedByName: string | null }> {
  const addedBy = actorIdOf(viewer);
  const [person] = addedBy ? await tx.select({ name: users.name }).from(users).where(eq(users.id, addedBy)).limit(1) : [];
  return { addedBy, addedByName: person?.name?.slice(0, 160) ?? null };
}

/** The kind and name as kept, or a 400 by field. */
function wordsOf(input: { kind?: HotelGuestDocumentKind; name?: string | null }): { kind?: HotelGuestDocumentKind; name?: string | null } {
  const { problems, add } = problemsBag();
  const name = input.name === undefined ? undefined : textOrNull(input.name);
  if (input.kind !== undefined && !HOTEL_GUEST_DOCUMENT_KINDS.includes(input.kind)) add("kind", "Passport, national ID, driving licence, visa or other");
  if (name && name.length > 120) add("name", "At most 120 characters");
  failIf(problems);
  return { ...(input.kind !== undefined ? { kind: input.kind } : {}), ...(name !== undefined ? { name } : {}) };
}

/** Runs the change that names a stored object; when it fails no row holds the object, so it goes (it stays when the commit's answer was lost: a row may hold it). */
async function keeping<T>(stored: StoredPaper | null, change: () => Promise<T>): Promise<T> {
  try {
    return await change();
  } catch (error) {
    if (stored && !(error instanceof TransactionOutcomeUnknownError)) await deletePaperObjects([stored.storageKey]);
    throw error;
  }
}

export async function listGuestPapers(id: string, viewer: HotelViewer): Promise<GuestPaperList> {
  requireDesk(viewer, [HOTEL_KEYS.guestIds, ...ADDERS]);
  const guestId = idOrNotFound(id, "Guest");
  const closed = await closedTo(db, guestId);
  const rows = await db.select().from(hotelGuestDocuments).where(ofGuest(guestId)).orderBy(asc(hotelGuestDocuments.createdAt), asc(hotelGuestDocuments._id));
  const mayOpen = mayOpenPapers(viewer);
  return {
    documents: rows.filter((row) => mayOpen || addedLately(row, viewer)).map((row) => viewOf(row, viewer)),
    count: rows.length,
    limit: GUEST_PAPER_LIMIT,
    mayOpen,
    mayAdd: mayAddPapers(viewer) && closed === null,
  };
}

export async function addGuestPaper(id: string, input: { kind: HotelGuestDocumentKind; name?: string | null; data: string }, actor: GuestPaperActor): Promise<GuestPaperView> {
  requireDesk(actor.viewer, ADDERS);
  const guestId = idOrNotFound(id, "Guest");
  const name = wordsOf(input).name ?? null;
  // Refused before any byte is stored; decided below, with the guest held.
  await assertTakesPapers(db, guestId);
  assertRoom(await countPapers(db, guestId));
  const file = readPaperFile(input.data);
  const documentId = newId();
  const stored = await storePaper(documentId, file);
  const row = await keeping(stored, () =>
    withTransaction(
      "hotel.guest.document.add",
      async (tx) => {
        await holdGuests(tx, [guestId]);
        await assertTakesPapers(tx, guestId);
        assertRoom(await countPapers(tx, guestId));
        const [added] = await tx
          .insert(hotelGuestDocuments)
          .values({ _id: documentId, guestId, kind: input.kind, name, contentType: file.contentType, size: file.bytes.length, ...stored, ...(await adderOf(tx, actor.viewer)) })
          .returning();
        await logPaper(tx, actor.audit, "added", added!);
        return added!;
      },
      HOLD,
    ),
  );
  return viewOf(row, actor.viewer);
}

/** Its kind, its name, its file: a new file takes a new address and key, the old ones are gone, and it is the paper of who handed it in. */
export async function changeGuestPaper(id: string, paperId: string, input: GuestPaperChange, actor: GuestPaperActor): Promise<GuestPaperView> {
  requireDesk(actor.viewer, ADDERS);
  const guestId = idOrNotFound(id, "Guest");
  const documentId = idOrNotFound(paperId, "Document");
  const words = wordsOf(input);
  const [before] = await db.select().from(hotelGuestDocuments).where(onePaper(guestId, documentId)).limit(1);
  if (!before) throw new NotFoundError("Document");
  requireChange(before, actor.viewer);
  if (input.data !== undefined) await assertTakesPapers(db, guestId);
  const file = input.data === undefined ? null : readPaperFile(input.data);
  const stored = file ? await storePaper(documentId, file) : null;
  const { row, replaced } = await keeping(stored, () =>
    withTransaction("hotel.guest.document.change", async (tx) => {
      const [current] = await tx.select().from(hotelGuestDocuments).where(onePaper(guestId, documentId)).for("update");
      if (!current) throw new NotFoundError("Document");
      requireChange(current, actor.viewer);
      const fields = [
        ...(words.kind !== undefined && words.kind !== current.kind ? ["kind"] : []),
        ...(words.name !== undefined && words.name !== current.name ? ["name"] : []),
        ...(file ? ["file"] : []),
      ];
      if (fields.length === 0) return { row: current, replaced: null };
      const [changed] = await tx
        .update(hotelGuestDocuments)
        .set({ ...words, ...(file && stored ? { ...stored, contentType: file.contentType, size: file.bytes.length, ...(await adderOf(tx, actor.viewer)) } : {}), updatedAt: new Date() })
        .where(eq(hotelGuestDocuments._id, documentId))
        .returning();
      await logPaper(tx, actor.audit, "changed", changed!, fields);
      return { row: changed!, replaced: file ? current.storageKey : null };
    }),
  );
  if (replaced) await deletePaperObjects([replaced]);
  return viewOf(row, actor.viewer);
}

/** Takes papers away inside the caller's unit of work: each row without its keys and its name, a line each. Returns the objects to delete once it commits. */
async function removePapersIn(tx: Tx, papers: readonly HotelGuestDocumentRow[], context: AuditContext): Promise<string[]> {
  if (papers.length === 0) return [];
  const now = new Date();
  await tx
    .update(hotelGuestDocuments)
    .set({ storageKey: null, contentKey: null, name: null, removedAt: now, updatedAt: now })
    .where(inArray(hotelGuestDocuments._id, papers.map((paper) => paper._id)));
  for (const paper of papers) await logPaper(tx, context, "removed", paper);
  return papers.flatMap((paper) => (paper.storageKey ? [paper.storageKey] : []));
}

export async function removeGuestPaper(id: string, paperId: string, actor: GuestPaperActor): Promise<{ removed: true; count: number }> {
  requireDesk(actor.viewer, ADDERS);
  const guestId = idOrNotFound(id, "Guest");
  const documentId = idOrNotFound(paperId, "Document");
  const { keys, kept } = await withTransaction("hotel.guest.document.remove", async (tx) => {
    const [current] = await tx.select().from(hotelGuestDocuments).where(onePaper(guestId, documentId)).for("update");
    if (!current) throw new NotFoundError("Document");
    requireChange(current, actor.viewer);
    return { keys: await removePapersIn(tx, [current], actor.audit), kept: await countPapers(tx, guestId) };
  });
  await deletePaperObjects(keys);
  return { removed: true, count: kept };
}

/** A link that opens the paper for this person, for two minutes. */
export async function guestPaperLink(id: string, paperId: string, viewer: HotelViewer): Promise<{ token: string; contentType: HotelGuestDocumentType; expiresAt: string }> {
  requireHotel(viewer, HOTEL_KEYS.guestIds, "You may not open guests' documents");
  const guestId = idOrNotFound(id, "Guest");
  const documentId = idOrNotFound(paperId, "Document");
  const [paper] = await db.select({ contentType: hotelGuestDocuments.contentType }).from(hotelGuestDocuments).where(onePaper(guestId, documentId)).limit(1);
  if (!paper) throw new NotFoundError("Document");
  const { token, expiresAt } = guestPaperToken(documentId, { tenantId: requireTenantId(), userId: viewer.userId });
  return { token, contentType: paper.contentType, expiresAt: expiresAt.toISOString() };
}

/** The bytes a link opens. The opening is in the activity log before they are handed over: no line, no file. */
export async function openGuestPaper(token: string, actor: GuestPaperActor): Promise<{ name: string; contentType: HotelGuestDocumentType; bytes: Buffer }> {
  requireHotel(actor.viewer, HOTEL_KEYS.guestIds, "You may not open guests' documents");
  const documentId = readGuestPaperToken(token, { tenantId: requireTenantId(), userId: actor.viewer.userId });
  if (!documentId) throw new NotFoundError("Document");
  const [paper] = await db.select().from(hotelGuestDocuments).where(and(eq(hotelGuestDocuments._id, documentId), isCurrent)).limit(1);
  if (!paper?.storageKey || !paper.contentKey) throw new NotFoundError("Document");
  const { storageKey, contentKey } = paper;
  const bytes = await readPaper(documentId, { storageKey, contentKey });
  await withTransaction("hotel.guest.document.open", async (tx) => {
    // Removed or replaced while its bytes were read: not handed over.
    const [still] = await tx.select().from(hotelGuestDocuments).where(and(eq(hotelGuestDocuments._id, documentId), eq(hotelGuestDocuments.storageKey, storageKey), isCurrent)).for("share");
    if (!still) throw new NotFoundError("Document");
    await logPaper(tx, actor.audit, "opened", still);
  });
  const extension = `.${EXTENSIONS[paper.contentType]}`;
  const name = paper.name ?? KIND_WORDS[paper.kind];
  return { name: name.toLowerCase().endsWith(extension) ? name : `${name}${extension}`, contentType: paper.contentType, bytes };
}

/** A merged guest's current papers go to the guest who is kept, whatever number that makes. In mergeGuests' unit of work, which holds both. */
export async function movePapersIn(tx: Tx, fromGuestId: string, toGuestId: string): Promise<number> {
  const moved = await tx.update(hotelGuestDocuments).set({ guestId: toGuestId, updatedAt: new Date() }).where(ofGuest(fromGuestId)).returning({ id: hotelGuestDocuments._id });
  return moved.length;
}
