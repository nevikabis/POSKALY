import { assertMayChangeBusinessSettings } from "@/lib/access/scope";
import { withApi } from "@/lib/api/handler";
import { createdResponse } from "@/lib/api/response";
import { createAuditContext } from "@/lib/audit";
import { auditTemplateCreated } from "@/lib/invoice-templates/audit";
import { duplicateTemplate } from "@/lib/invoice-templates/service";

/** A copy of a template, named "… (copy)", never the default. */
export const POST = withApi<{ id: string }>(
  { auth: "user", permission: "settings.receipt", demo: "block-mutations" },
  async ({ request, params, session }) => {
    assertMayChangeBusinessSettings(session.user);
    const copy = await duplicateTemplate(params.id, session.user.id);
    await auditTemplateCreated(createAuditContext(request, session), copy, "copy");
    return createdResponse(copy);
  },
);
