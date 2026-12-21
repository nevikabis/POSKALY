import { NextResponse } from "next/server";
import { withApi } from "@/lib/api/handler";
import { notFoundResponse, successResponse } from "@/lib/api/response";
import { validateBody } from "@/lib/api/validate";
import { isEmployeeDocumentMimeType } from "@/lib/hr/employee-document-rules";
import { openEmployeeDocument, removeEmployeeDocument, updateEmployeeDocument } from "@/lib/hr/employee-documents";
import { EmployeeDocumentUpdateSchema } from "@/lib/hr/employee-schemas";
import { hrActorOf } from "@/lib/hr/hr-actor";
import { assertHrOn } from "@/lib/hr/hr-switch";

type Params = { id: string; documentId: string };

/** RFC 6266 Content-Disposition with a UTF-8 fallback for non-ASCII names. */
function inlineDisposition(filename: string): string {
  const ascii = filename.replace(/[^\x20-\x7e]/g, "_").replace(/["\\]/g, "_");
  return `inline; filename="${ascii}"; filename*=UTF-8''${encodeURIComponent(filename)}`;
}

/**
 * One document of an HR file (P7), always found by the file it is on.
 *
 * GET    — opens it: S3/R2 installs get a 302 to a five-minute signed URL, a
 *          provider that streams gets the bytes. In the activity log.
 * PATCH  — its kind, title or expiry date.
 * DELETE — removes it; the file goes, the record stays.
 */
export const GET = withApi<Params>({ auth: "user", permission: "hr.view_private" }, async ({ request, session, params }) => {
  await assertHrOn();
  let download;
  try {
    download = await openEmployeeDocument(hrActorOf(request, session), params.id, params.documentId);
  } catch (error) {
    // A provider that stats the file first: a file gone from storage reads as missing, not as a server error.
    if ((error as NodeJS.ErrnoException)?.code === "ENOENT") return notFoundResponse("Document");
    throw error;
  }
  if (download.kind === "redirect") return NextResponse.redirect(download.url, 302);
  const inline = isEmployeeDocumentMimeType(download.contentType);
  const headers = new Headers({
    "Content-Type": inline ? download.contentType : "application/octet-stream",
    "Content-Disposition": inline ? inlineDisposition(download.fileName) : "attachment",
    "X-Content-Type-Options": "nosniff",
    "Cache-Control": "private, no-store",
  });
  if (download.size) headers.set("Content-Length", String(download.size));
  return new Response(download.body, { headers });
});

const WRITE = {
  auth: "user" as const,
  permission: ["hr.manage_employees", "hr.view_private"],
  permissionMode: "all" as const,
  // A document someone added, never the file itself: a demo visitor may take back what they added.
  demo: "allow" as const,
};

export const PATCH = withApi<Params>(
  { ...WRITE, rateLimit: { action: "hr:employees:documents:update", preset: "moderate" } },
  async ({ request, session, params }) => {
    await assertHrOn();
    const input = await validateBody(request, EmployeeDocumentUpdateSchema);
    return successResponse({ document: await updateEmployeeDocument(hrActorOf(request, session), params.id, params.documentId, input) });
  },
);

export const DELETE = withApi<Params>(
  { ...WRITE, rateLimit: { action: "hr:employees:documents:remove", preset: "moderate" } },
  async ({ request, session, params }) => {
    await assertHrOn();
    await removeEmployeeDocument(hrActorOf(request, session), params.id, params.documentId);
    return successResponse({ removed: true });
  },
);
