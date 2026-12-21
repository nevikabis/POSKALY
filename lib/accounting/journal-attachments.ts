import "server-only";
import { isValidId } from "@/lib/ids";

import { and, asc, count, eq } from "drizzle-orm";
import { AuthorizationError, ConflictError, NotFoundError, ValidationError } from "@/lib/api/errors";
import type { LocationScope } from "@/lib/access/scope";
import { audit } from "@/lib/audit";
import { getDb } from "@/lib/pg/client";
import { journalAttachments, journalLines, journals } from "@/lib/pg/schema";
import { getStorageService, type PrivateDownload } from "@/lib/storage";
import { SIGNATURES } from "@/lib/expenses/expense-receipt-files";
import { actorValues, idOf } from "@/lib/accounting/books-db";
import { journalAttachmentRecordOf, type JournalAttachmentRecord } from "@/lib/accounting/books-records";
import { canPostJournals, type AccountingActor, type AccountingViewer } from "@/lib/accounting/accounting-actor";
import {
  JOURNAL_ATTACHMENT_KEY_PREFIX,
  JOURNAL_ATTACHMENT_LIMIT,
  JOURNAL_ATTACHMENT_MAX_SIZE_MB,
  isJournalAttachmentKey,
  isJournalAttachmentMimeType,
  type JournalAttachmentView,
} from "@/lib/accounting/journal-attachment-rules";

/**
 * Files kept with a journal (gap 3 of the 2026-10-19 accounting review): the
 * slip, invoice or photo an auditor asks for behind an entry.
 *
 * - Who sees them: whoever sees the journal (`accounting.view`, and for a
 *   person limited to some branches, a journal with a line at one of them).
 * - Who adds and removes them: `accounting.journal`.
 * - Any journal, automatic or typed by hand; the journal itself never
 *   changes (a row of `journal_attachments` sits beside it).
 * - At most ten per journal, PDF / PNG / JPG / WebP, 10 MB each, the bytes
 *   checked against the type (the expense receipt's check).
 */

const VIEW_URL_TTL_SECONDS = 300;

function lineVisible(scope: LocationScope, locationId: string | null | undefined): boolean {
  if (scope.locationIds === null) return true;
  return Boolean(locationId) && scope.locationIds.includes(String(locationId));
}

/** The journal, when the viewer may see it (a line at one of their branches); 404 otherwise. */
async function visibleJournal(id: string, scope: LocationScope): Promise<{ _id: string; number: string }> {
  if (!isValidId(id)) throw new NotFoundError("Journal");
  const db = getDb();
  const [journal] = await db.select({ _id: journals._id, number: journals.number }).from(journals).where(eq(journals._id, idOf(id))).limit(1);
  if (!journal) throw new NotFoundError("Journal");
  const lines = await db.select({ locationId: journalLines.locationId }).from(journalLines).where(eq(journalLines.journalId, journal._id));
  if (!lines.some((line) => lineVisible(scope, line.locationId))) throw new NotFoundError("Journal");
  return journal;
}

function toView(row: JournalAttachmentRecord): JournalAttachmentView {
  return {
    id: row._id,
    name: row.name,
    contentType: row.contentType,
    size: row.size,
    uploadedBy: row.uploadedBy?.name ?? null,
    createdAt: new Date(row.createdAt).toISOString(),
  };
}

export async function listJournalAttachments(journalId: string, viewer: Pick<AccountingViewer, "scope">): Promise<JournalAttachmentView[]> {
  const journal = await visibleJournal(journalId, viewer.scope);
  const rows = await getDb()
    .select()
    .from(journalAttachments)
    .where(eq(journalAttachments.journalId, journal._id))
    .orderBy(asc(journalAttachments.createdAt), asc(journalAttachments._id));
  return rows.map((row) => toView(journalAttachmentRecordOf(row)));
}

/** Keeps a file with a journal: checked, stored privately, then recorded. */
export async function addJournalAttachment(
  journalId: string,
  file: { bytes: Buffer; name: string; contentType: string },
  actor: AccountingActor,
): Promise<JournalAttachmentView> {
  if (!canPostJournals(actor)) throw new AuthorizationError("You cannot add files to journals");
  const journal = await visibleJournal(journalId, actor.scope);
  const contentType = file.contentType.toLowerCase().split(";")[0]!.trim();
  if (!isJournalAttachmentMimeType(contentType)) throw new ValidationError({ file: ["Use a PDF, PNG, JPG or WebP file"] });
  if (file.bytes.length === 0) throw new ValidationError({ file: ["The file is empty"] });
  if (file.bytes.length > JOURNAL_ATTACHMENT_MAX_SIZE_MB * 1024 * 1024) {
    throw new ValidationError({ file: [`That file is larger than ${JOURNAL_ATTACHMENT_MAX_SIZE_MB} MB`] });
  }
  if (!SIGNATURES[contentType]?.(file.bytes)) throw new ValidationError({ file: ["The file is not the kind of file its name says"] });
  const [{ kept }] = await getDb().select({ kept: count() }).from(journalAttachments).where(eq(journalAttachments.journalId, journal._id));
  if (kept >= JOURNAL_ATTACHMENT_LIMIT) {
    throw new ConflictError(`A journal keeps at most ${JOURNAL_ATTACHMENT_LIMIT} files: remove one first`);
  }

  const storage = await getStorageService();
  const stored = await storage.uploadPrivateFile(file.bytes, {
    fileName: file.name,
    contentType,
    fileSize: file.bytes.length,
    customPath: JOURNAL_ATTACHMENT_KEY_PREFIX,
    metadata: { purpose: "journal-attachment" },
  });
  if (!isJournalAttachmentKey(stored.key)) {
    await storage.deletePrivateFile(stored.key).catch(() => null);
    throw new Error(`The storage kept the attachment at an unexpected key: ${stored.key}`);
  }
  let row: JournalAttachmentRecord;
  try {
    const uploadedBy = actorValues(actor);
    const [created] = await getDb()
      .insert(journalAttachments)
      .values({
        journalId: journal._id,
        key: stored.key,
        name: file.name.trim().slice(0, 200) || "attachment",
        contentType,
        size: file.bytes.length,
        uploadedByUserId: uploadedBy.userId,
        uploadedByName: uploadedBy.name,
      })
      .returning();
    row = journalAttachmentRecordOf(created!);
  } catch (error) {
    // No row, no way to open the file: do not leave it behind.
    await storage.deletePrivateFile(stored.key).catch(() => null);
    throw error;
  }
  await audit(actor.audit, {
    action: "UPDATE",
    resource: "journal",
    resourceId: journal._id,
    resourceName: journal.number,
    changes: { summary: `Attached ${row.name} to ${journal.number}` },
  });
  return toView(row);
}

async function loadAttachment(journalId: string, attachmentId: string, scope: LocationScope) {
  const journal = await visibleJournal(journalId, scope);
  if (!isValidId(attachmentId)) throw new NotFoundError("Attachment");
  const [found] = await getDb()
    .select()
    .from(journalAttachments)
    .where(and(eq(journalAttachments._id, idOf(attachmentId)), eq(journalAttachments.journalId, journal._id)))
    .limit(1);
  if (!found) throw new NotFoundError("Attachment");
  return { journal, row: journalAttachmentRecordOf(found) };
}

/** The file, for the browser to show: opened by its journal, never by a key the caller names. */
export async function openJournalAttachment(
  journalId: string,
  attachmentId: string,
  viewer: Pick<AccountingViewer, "scope">,
): Promise<PrivateDownload & { filename: string; contentType: string }> {
  const { row } = await loadAttachment(journalId, attachmentId, viewer.scope);
  const storage = await getStorageService();
  const download = await storage.getPrivateDownload(row.key, { disposition: "inline", filename: row.name, expiresInSeconds: VIEW_URL_TTL_SECONDS });
  return { ...download, filename: row.name, contentType: row.contentType };
}

/** Takes a file off a journal: the file goes, the activity log says who removed what. */
export async function removeJournalAttachment(journalId: string, attachmentId: string, actor: AccountingActor): Promise<void> {
  if (!canPostJournals(actor)) throw new AuthorizationError("You cannot remove files from journals");
  const { journal, row } = await loadAttachment(journalId, attachmentId, actor.scope);
  await getDb().delete(journalAttachments).where(eq(journalAttachments._id, row._id));
  const storage = await getStorageService();
  await storage.deletePrivateFile(row.key).catch((error: unknown) => console.error("Journal attachment: the file was not deleted", row.key, error));
  await audit(actor.audit, {
    action: "UPDATE",
    resource: "journal",
    resourceId: journal._id,
    resourceName: journal.number,
    changes: { summary: `Removed ${row.name} from ${journal.number}` },
  });
}
