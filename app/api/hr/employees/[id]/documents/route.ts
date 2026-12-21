import { withApi } from "@/lib/api/handler";
import { ValidationError } from "@/lib/api/errors";
import { readFormBody } from "@/lib/api/form-body";
import { createdResponse, successResponse } from "@/lib/api/response";
import { addEmployeeDocument, listEmployeeDocuments } from "@/lib/hr/employee-documents";
import { EmployeeDocumentMetaSchema } from "@/lib/hr/employee-schemas";
import { hrActorOf } from "@/lib/hr/hr-actor";
import { assertHrOn } from "@/lib/hr/hr-switch";

type Params = { id: string };

/**
 * An HR file's documents (lib/hr/employee-documents.ts, P7): private storage
 * only, the private tier's.
 *
 * GET  — the documents of a file the caller may see (`hr.view_private`).
 * POST — keeps one more: `file`, `kind`, `title` and `expiresOn` in a
 *        multipart body (`hr.manage_employees` and `hr.view_private`).
 */
export const GET = withApi<Params>({ auth: "user", permission: "hr.view_private" }, async ({ request, session, params }) => {
  await assertHrOn();
  return successResponse({ documents: await listEmployeeDocuments(hrActorOf(request, session), params.id) });
});

export const POST = withApi<Params>(
  {
    auth: "user",
    permission: ["hr.manage_employees", "hr.view_private"],
    permissionMode: "all",
    demo: "allow",
    rateLimit: { action: "hr:employees:documents:upload", preset: "moderate" },
  },
  async ({ request, session, params }) => {
    await assertHrOn();
    const form = await readFormBody(request);
    const file = form.get("file");
    if (!(file instanceof File)) throw new ValidationError({ file: ["No file provided"] });
    const meta = EmployeeDocumentMetaSchema.safeParse({
      kind: form.get("kind"),
      title: form.get("title") || file.name,
      expiresOn: form.get("expiresOn") || null,
    });
    if (!meta.success) {
      throw new ValidationError(Object.fromEntries(meta.error.issues.map((issue) => [issue.path.join(".") || "form", [issue.message]])));
    }
    const document = await addEmployeeDocument(
      hrActorOf(request, session),
      params.id,
      { bytes: Buffer.from(await file.arrayBuffer()), name: file.name, contentType: file.type || "application/octet-stream" },
      meta.data,
    );
    return createdResponse({ document });
  },
);
