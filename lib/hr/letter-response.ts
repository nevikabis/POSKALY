import "server-only";

import { NextResponse } from "next/server";
import type { PrivateDownload } from "@/lib/storage";

/** RFC 6266 Content-Disposition with a UTF-8 fallback for non-ASCII names. */
function inlineDisposition(filename: string): string {
  const ascii = filename.replace(/[^\x20-\x7e]/g, "_").replace(/["\\]/g, "_");
  return `inline; filename="${ascii}"; filename*=UTF-8''${encodeURIComponent(filename)}`;
}

/**
 * A letter's PDF as the routes answer it (as an HR document's, P7): S3/R2
 * installs get a 302 to a five-minute signed URL, a provider that streams
 * gets the bytes, never cached.
 */
export function letterPdfResponse(download: PrivateDownload & { fileName: string }): Response {
  if (download.kind === "redirect") return NextResponse.redirect(download.url, 302);
  const headers = new Headers({
    "Content-Type": "application/pdf",
    "Content-Disposition": inlineDisposition(download.fileName),
    "X-Content-Type-Options": "nosniff",
    "Cache-Control": "private, no-store",
  });
  if (download.size) headers.set("Content-Length", String(download.size));
  return new Response(download.body, { headers });
}
