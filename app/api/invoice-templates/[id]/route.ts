import { assertMayChangeBusinessSettings } from "@/lib/access/scope";
import { withApi } from "@/lib/api/handler";
import { successResponse } from "@/lib/api/response";
import { validateBody } from "@/lib/api/validate";
import { createAuditContext } from "@/lib/audit";
import { auditTemplateDeleted, auditTemplateUpdated } from "@/lib/invoice-templates/audit";
import { updateTemplateInputSchema } from "@/lib/invoice-templates/schema";
import { deleteTemplate, getTemplate, updateTemplate } from "@/lib/invoice-templates/service";

const OPTIONS = { auth: "user", permission: "settings.receipt", demo: "block-mutations" } as const;

/** One template. */
export const GET = withApi<{ id: string }>(OPTIONS, async ({ params }) => successResponse(await getTemplate(params.id)));

/**
 * PATCH { version, name?, design? }: a rename, a save, or both, onto the
 * version the caller edited. A stale version is a 409 with `currentVersion`.
 */
export const PATCH = withApi<{ id: string }>(OPTIONS, async ({ request, params, session }) => {
  assertMayChangeBusinessSettings(session.user);
  const input = await validateBody(request, updateTemplateInputSchema);
  const { before, after } = await updateTemplate(params.id, input, session.user.id);
  await auditTemplateUpdated(createAuditContext(request, session), before, after);
  return successResponse(after);
});

/** Deleting the default returns its category to the standard print (D-P02). */
export const DELETE = withApi<{ id: string }>(OPTIONS, async ({ request, params, session }) => {
  assertMayChangeBusinessSettings(session.user);
  const removed = await deleteTemplate(params.id);
  await auditTemplateDeleted(createAuditContext(request, session), removed);
  return successResponse({ deleted: true, wasDefault: removed.isDefault, category: removed.category });
});
