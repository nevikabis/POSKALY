import { assertMayChangeBusinessSettings } from "@/lib/access/scope";
import { withApi } from "@/lib/api/handler";
import { successResponse } from "@/lib/api/response";
import { createAuditContext } from "@/lib/audit";
import { auditTemplateDefault } from "@/lib/invoice-templates/audit";
import { removeDefaultTemplate, setDefaultTemplate } from "@/lib/invoice-templates/service";

const OPTIONS = { auth: "user", permission: "settings.receipt", demo: "block-mutations" } as const;

/**
 * POST: make this template its category's default — real prints use it from
 * then on. DELETE: stop, so the category prints the standard output again.
 */
export const POST = withApi<{ id: string }>(OPTIONS, async ({ request, params, session }) => {
  assertMayChangeBusinessSettings(session.user);
  const { template, replaced } = await setDefaultTemplate(params.id, session.user.id);
  if (replaced) await auditTemplateDefault(createAuditContext(request, session), { ...replaced, isDefault: false });
  await auditTemplateDefault(createAuditContext(request, session), template, replaced);
  return successResponse(template);
});

export const DELETE = withApi<{ id: string }>(OPTIONS, async ({ request, params, session }) => {
  assertMayChangeBusinessSettings(session.user);
  const before = await removeDefaultTemplate(params.id, session.user.id);
  await auditTemplateDefault(createAuditContext(request, session), before);
  return successResponse(before);
});
