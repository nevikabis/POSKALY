import "server-only";

import { NextResponse } from "next/server";
import { isExpenseReceiptMimeType } from "@/lib/expenses/expense-receipts";
import type { ClaimReceiptDownload } from "@/lib/hr/expense-claims";

/** RFC 6266 Content-Disposition with a UTF-8 fallback for non-ASCII names. */
function inlineDisposition(filename: string): string {
  const ascii = filename.replace(/[^\x20-\x7e]/g, "_").replace(/["\\]/g, "_");
  return `inline; filename="${ascii}"; filename*=UTF-8''${encodeURIComponent(filename)}`;
}

/**
 * A claim's receipt as the routes answer it (as an expense receipt's): S3/R2
 * installs get a 302 to a five-minute signed URL, a provider that streams gets
 * the bytes, never cached. Only the four types the upload takes are shown
 * inline; anything else is handed over as bytes.
 */
export function claimReceiptResponse(download: ClaimReceiptDownload): Response {
  if (download.kind === "redirect") return NextResponse.redirect(download.url, 302);
  const shown = isExpenseReceiptMimeType(download.contentType);
  const headers = new Headers({
    "Content-Type": shown ? download.contentType : "application/octet-stream",
    "Content-Disposition": shown ? inlineDisposition(download.fileName) : "attachment",
    "X-Content-Type-Options": "nosniff",
    "Cache-Control": "private, no-store",
  });
  if (download.size) headers.set("Content-Length", String(download.size));
  return new Response(download.body, { headers });
}
