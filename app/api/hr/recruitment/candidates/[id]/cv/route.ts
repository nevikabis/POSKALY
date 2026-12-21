import { withApi } from "@/lib/api/handler";
import { ValidationError } from "@/lib/api/errors";
import { readFormBody } from "@/lib/api/form-body";
import { notFoundResponse, successResponse } from "@/lib/api/response";
import { NextResponse } from "next/server";
import { isEmployeeDocumentMimeType } from "@/lib/hr/employee-document-rules";
import { hrActorOf } from "@/lib/hr/hr-actor";
import { assertHrFeature, assertHrOn } from "@/lib/hr/hr-switch";
import { openCandidateCv, removeCandidateCv, setCandidateCv } from "@/lib/hr/recruitment";

type Params = { id: string };

/** RFC 6266 Content-Disposition with a UTF-8 fallback for non-ASCII names. */
function inlineDisposition(filename: string): string {
  const ascii = filename.replace(/[^\x20-\x7e]/g, "_").replace(/["\\]/g, "_");
  return `inline; filename="${ascii}"; filename*=UTF-8''${encodeURIComponent(filename)}`;
}

/**
 * A candidate's CV (docs/HRM2_PLAN.md §4.15, §4.22), in private storage only.
 *
 * GET    — opens it: a 302 to a five-minute signed URL, or the bytes. In the activity log.
 * POST   — keeps one (`file`, a PDF or an image, multipart), replacing the last.
 * DELETE — removes it, from storage too (refused on a demo, as a delete).
 */
export const GET = withApi<Params>({ auth: "user", permission: "hr.manage_recruitment" }, async ({ request, session, params }) => {
  await assertHrOn();
  await assertHrFeature("recruitment");
  let download;
  try {
    download = await openCandidateCv(hrActorOf(request, session), params.id);
  } catch (error) {
    if ((error as NodeJS.ErrnoException)?.code === "ENOENT") return notFoundResponse("CV");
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

export const POST = withApi<Params>(
  {
    auth: "user",
    permission: "hr.manage_recruitment",
    // Demo (P38): allowed, as every write but a delete is by default.
    rateLimit: { action: "hr:recruitment:candidates:cv", preset: "moderate" },
  },
  async ({ request, session, params }) => {
    await assertHrOn();
    await assertHrFeature("recruitment");
    const form = await readFormBody(request);
    const file = form.get("file");
    if (!(file instanceof File)) throw new ValidationError({ file: ["No file provided"] });
    const candidate = await setCandidateCv(hrActorOf(request, session), params.id, {
      bytes: Buffer.from(await file.arrayBuffer()),
      name: file.name,
      contentType: file.type || "application/octet-stream",
    });
    return successResponse({ candidate });
  },
);

export const DELETE = withApi<Params>(
  {
    auth: "user",
    permission: "hr.manage_recruitment",
    // Demo (P38): removing a file is a delete, refused there as every delete is.
    rateLimit: { action: "hr:recruitment:candidates:cv", preset: "moderate" },
  },
  async ({ request, session, params }) => {
    await assertHrOn();
    await assertHrFeature("recruitment");
    return successResponse({ candidate: await removeCandidateCv(hrActorOf(request, session), params.id) });
  },
);
