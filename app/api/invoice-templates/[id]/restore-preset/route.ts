import * as z from "zod";
import { assertMayChangeBusinessSettings } from "@/lib/access/scope";
import { withApi } from "@/lib/api/handler";
import { successResponse } from "@/lib/api/response";
import { validateOptionalBody } from "@/lib/api/validate";
import { createAuditContext } from "@/lib/audit";
import { auditTemplateRestored } from "@/lib/invoice-templates/audit";
import { restoreTemplatePreset } from "@/lib/invoice-templates/service";

const RestoreSchema = z.strictObject({ version: z.number().int().min(1).optional() });

/**
 * Put a template back to its preset's layout, in its own language; the name
 * and the default flag stay. With `version`, only onto that version.
 */
export const POST = withApi<{ id: string }>(
  { auth: "user", permission: "settings.receipt", demo: "block-mutations" },
  async ({ request, params, session }) => {
    assertMayChangeBusinessSettings(session.user);
    const { version } = await validateOptionalBody(request, RestoreSchema);
    const { before, after } = await restoreTemplatePreset(params.id, session.user.id, { version });
    await auditTemplateRestored(createAuditContext(request, session), before, after);
    return successResponse(after);
  },
);
