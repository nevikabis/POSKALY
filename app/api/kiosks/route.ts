import { withApi } from "@/lib/api/handler";
import { createdResponse, successResponse } from "@/lib/api/response";
import { validateBody } from "@/lib/api/validate";
import { scopeOf } from "@/lib/access/scope";
import { auditCreate, createAuditContext } from "@/lib/audit";
import { listLocations } from "@/lib/locations/locations";
import { createKiosk, listKioskCategoryOptions, listKiosks } from "@/lib/kiosk/kiosks";
import { KioskCreateSchema } from "@/lib/kiosk/schemas";

/** Settings → Kiosks. These are staff management routes, not public device routes. */
export const GET = withApi(
  { auth: "user", permission: "settings.registers" },
  async ({ session }) => {
    const scope = scopeOf(session.user);
    const [kiosks, categories, locations] = await Promise.all([listKiosks(scope), listKioskCategoryOptions(), listLocations(scope, { includeInactive: false })]);
    return successResponse({ kiosks, categories, locations });
  },
);

export const POST = withApi(
  {
    auth: "user",
    permission: "settings.registers",
    rateLimit: { action: "kiosks:create", preset: "moderate" },
    demo: "block-mutations",
  },
  async ({ request, session }) => {
    const input = await validateBody(request, KioskCreateSchema);
    const created = await createKiosk(scopeOf(session.user), input, session.user.id);
    // The pairing code is intentionally absent from the audit row.
    await auditCreate(
      createAuditContext(request, session),
      "settings",
      created.kiosk.id,
      { kiosk: { name: created.kiosk.name, locationId: created.kiosk.locationId, kind: created.kiosk.kind } },
      `Kiosk: ${created.kiosk.name}`,
    );
    return createdResponse(created);
  },
);
