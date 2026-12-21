import { PRIVATE_UPLOAD_PREFIX } from "@/lib/storage/private-prefixes";

/**
 * Journal attachments (lib/accounting/journal-attachments.ts): what a file
 * kept with a journal may be, and where the browser opens it. Client-safe:
 * the journal screens build their links and their file picker from it.
 *
 * The same kinds as an expense receipt: a photo or scan of a slip, or the PDF
 * a bank or a supplier sent.
 */

export const JOURNAL_ATTACHMENT_KEY_PREFIX = `${PRIVATE_UPLOAD_PREFIX}journal-attachments/`;

export const JOURNAL_ATTACHMENT_MIME_TYPES = ["application/pdf", "image/png", "image/jpeg", "image/webp"] as const;

export const JOURNAL_ATTACHMENT_ACCEPT = JOURNAL_ATTACHMENT_MIME_TYPES.join(",");

export const JOURNAL_ATTACHMENT_MAX_SIZE_MB = 10;

/** Files a journal keeps, at most. */
export const JOURNAL_ATTACHMENT_LIMIT = 10;

const SAFE_KEY_SEGMENT = /^[a-zA-Z0-9._-]+$/;

/** A private-storage key minted by the attachment upload: no "." or ".." segment can climb out of the prefix. */
export function isJournalAttachmentKey(value: unknown): value is string {
  if (typeof value !== "string" || !value.startsWith(JOURNAL_ATTACHMENT_KEY_PREFIX) || value.length > 512) return false;
  return value.split("/").every((segment) => SAFE_KEY_SEGMENT.test(segment) && segment !== "." && segment !== "..");
}

export function isJournalAttachmentMimeType(value: unknown): boolean {
  return typeof value === "string" && (JOURNAL_ATTACHMENT_MIME_TYPES as readonly string[]).includes(value.toLowerCase());
}

/** The list and upload route of a journal's files. */
export function journalAttachmentsUrl(journalId: string): string {
  return `/api/accounting/journals/${encodeURIComponent(journalId)}/attachments`;
}

/** Where "View" goes: the route checks who is asking before it hands the file over. */
export function journalAttachmentUrl(journalId: string, attachmentId: string): string {
  return `${journalAttachmentsUrl(journalId)}/${encodeURIComponent(attachmentId)}`;
}

/** What a journal's screen shows of each file. */
export interface JournalAttachmentView {
  id: string;
  name: string;
  contentType: string;
  size: number;
  uploadedBy: string | null;
  createdAt: string;
}
