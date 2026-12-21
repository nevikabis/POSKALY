import { withApi } from "@/lib/api/handler";
import { successResponse } from "@/lib/api/response";
import { validatePartialBody } from "@/lib/api/validate";
import { scopeOf } from "@/lib/access/scope";
import { auditDelete, auditUpdate, createAuditContext } from "@/lib/audit";
import { deleteKiosk, updateKiosk } from "@/lib/kiosk/kiosks";
import { KioskPatchSchema } from "@/lib/kiosk/schemas";

type Params = { id: string };

export const PATCH = withApi<Params>(
  {
    auth: "user",
    permission: "settings.registers",
    rateLimit: { action: "kiosks:update", preset: "moderate" },
    demo: "block-mutations",
  },
  async ({ request, session, params }) => {
    const input = await validatePartialBody(request, KioskPatchSchema);
    const { before, after } = await updateKiosk(scopeOf(session.user), params.id, input);
    await auditUpdate(createAuditContext(request, session), "settings", after.id, { kiosk: before }, { kiosk: after }, `Kiosk: ${after.name}`);
    return successResponse({ kiosk: after });
  },
);

export const DELETE = withApi<Params>(
  { auth: "user", permission: "settings.registers", rateLimit: { action: "kiosks:delete", preset: "moderate" } },
  async ({ request, session, params }) => {
    const kiosk = await deleteKiosk(scopeOf(session.user), params.id);
    await auditDelete(createAuditContext(request, session), "settings", kiosk.id, { kiosk }, `Kiosk: ${kiosk.name}`);
    return successResponse({ removed: true });
  },
);
