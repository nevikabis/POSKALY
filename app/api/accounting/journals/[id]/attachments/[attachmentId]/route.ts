/**
 * One file of a journal (lib/accounting/journal-attachments.ts).
 *
 * GET    — shows it: S3/R2 installs get a 302 to a short-lived signed URL,
 *          a provider that streams gets the bytes.
 * DELETE — takes it off the journal (`accounting.journal`).
 */

import { NextResponse } from "next/server";
import { withApi } from "@/lib/api/handler";
import { notFoundResponse, successResponse } from "@/lib/api/response";
import { accountingActorOf, accountingViewerOf } from "@/lib/accounting/accounting-actor";
import { isJournalAttachmentMimeType } from "@/lib/accounting/journal-attachment-rules";
import { openJournalAttachment, removeJournalAttachment } from "@/lib/accounting/journal-attachments";

/** RFC 6266 Content-Disposition with a UTF-8 fallback for non-ASCII names. */
function inlineDisposition(filename: string): string {
  const ascii = filename.replace(/[^\x20-\x7e]/g, "_").replace(/["\\]/g, "_");
  return `inline; filename="${ascii}"; filename*=UTF-8''${encodeURIComponent(filename)}`;
}

export const GET = withApi<{ id: string; attachmentId: string }>(
  { auth: "user", permission: "accounting.view", rateLimit: { action: "accounting:journal-attachments:view", preset: "lenient" } },
  async ({ params, session }) => {
    let download;
    try {
      download = await openJournalAttachment(params.id, params.attachmentId, accountingViewerOf(session.user));
    } catch (error) {
      // A provider that stats the file first: a file gone from storage reads as missing, not as a server error.
      if ((error as NodeJS.ErrnoException)?.code === "ENOENT") return notFoundResponse("Attachment");
      throw error;
    }
    if (download.kind === "redirect") return NextResponse.redirect(download.url, 302);
    // Only the four types the upload accepts are shown inline; anything else is handed over as bytes.
    const inline = isJournalAttachmentMimeType(download.contentType);
    const headers = new Headers({
      "Content-Type": inline ? download.contentType : "application/octet-stream",
      "Content-Disposition": inline ? inlineDisposition(download.filename) : "attachment",
      "X-Content-Type-Options": "nosniff",
      "Cache-Control": "private, no-store",
    });
    if (download.size) headers.set("Content-Length", String(download.size));
    return new Response(download.body, { headers });
  },
);

export const DELETE = withApi<{ id: string; attachmentId: string }>(
  // A file someone attached, never the journal: a demo visitor may take back what they added.
  { auth: "user", permission: "accounting.journal", rateLimit: { action: "accounting:journal-attachments:remove", preset: "moderate" }, demo: "allow" },
  async ({ request, params, session }) => {
    await removeJournalAttachment(params.id, params.attachmentId, accountingActorOf(request, session));
    return successResponse({ removed: true });
  },
);
