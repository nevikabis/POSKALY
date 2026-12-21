import { withApi } from "@/lib/api/handler";
import { createdResponse, successResponse } from "@/lib/api/response";
import { validateBody, validateQuery } from "@/lib/api/validate";
import { scopeOf } from "@/lib/access/scope";
import { auditCreate, createAuditContext } from "@/lib/audit";
import { REGISTER_READ_PERMISSIONS } from "@/lib/locations/permissions";
import { createRegister, listRegisters } from "@/lib/locations/registers";
import { ListQuerySchema, RegisterBodySchema } from "@/lib/locations/schemas";

/** GET /api/registers — the registers in the caller's scope; `?locationId=` narrows to one branch. */
export const GET = withApi(
  { auth: "user", permission: REGISTER_READ_PERMISSIONS },
  async ({ request, session }) => {
    const query = validateQuery(request, ListQuerySchema);
    const registers = await listRegisters(scopeOf(session.user), {
      locationId: query.locationId,
      includeInactive: query.includeInactive !== "false",
    });
    return successResponse({ registers });
  },
);

/** POST /api/registers — a new till at a branch that sells over a counter. */
export const POST = withApi(
  {
    auth: "user",
    permission: "settings.registers",
    rateLimit: { action: "registers:create", preset: "moderate" },
    // Demo: a settings screen's write; every visitor shares this business's setup.
    demo: "block-mutations",
  },
  async ({ request, session }) => {
    const input = await validateBody(request, RegisterBodySchema);
    const register = await createRegister(scopeOf(session.user), input);
    await auditCreate(
      createAuditContext(request, session),
      "register",
      register.id,
      { name: register.name, code: register.code, locationId: register.locationId },
      `${register.locationName} · ${register.name}`,
    );
    return createdResponse({ register });
  },
);
