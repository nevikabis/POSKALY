import { withApi } from "@/lib/api/handler";
import { NotFoundError } from "@/lib/api/errors";
import { successResponse } from "@/lib/api/response";
import { validatePartialBody } from "@/lib/api/validate";
import { scopeOf } from "@/lib/access/scope";
import { auditDelete, auditUpdate, createAuditContext } from "@/lib/audit";
import { REGISTER_READ_PERMISSIONS } from "@/lib/locations/permissions";
import { deleteRegister, findRegister, updateRegister } from "@/lib/locations/registers";
import { RegisterPatchSchema } from "@/lib/locations/schemas";

type Params = { id: string };

/** GET /api/registers/:id — one register in the caller's scope. */
export const GET = withApi<Params>(
  { auth: "user", permission: REGISTER_READ_PERMISSIONS },
  async ({ session, params }) => {
    const register = await findRegister(scopeOf(session.user), params.id);
    if (!register) throw new NotFoundError("Register not found");
    return successResponse({ register });
  },
);

/** PATCH /api/registers/:id — edit a register; it stays at its branch. */
export const PATCH = withApi<Params>(
  {
    auth: "user",
    permission: "settings.registers",
    rateLimit: { action: "registers:update", preset: "moderate" },
    // Demo: a settings screen's write; every visitor shares this business's setup.
    demo: "block-mutations",
  },
  async ({ request, session, params }) => {
    const input = await validatePartialBody(request, RegisterPatchSchema);
    const { before, after } = await updateRegister(scopeOf(session.user), params.id, input);
    await auditUpdate(
      createAuditContext(request, session),
      "register",
      after.id,
      { ...before },
      { ...after },
      `${after.locationName} · ${after.name}`,
    );
    return successResponse({ register: after });
  },
);

/** DELETE /api/registers/:id — only a register nothing refers to. */
export const DELETE = withApi<Params>(
  {
    auth: "user",
    permission: "settings.registers",
    rateLimit: { action: "registers:delete", preset: "moderate" },
  },
  async ({ request, session, params }) => {
    const register = await deleteRegister(scopeOf(session.user), params.id);
    await auditDelete(
      createAuditContext(request, session),
      "register",
      register.id,
      { name: register.name, code: register.code, locationId: register.locationId },
      `${register.locationName} · ${register.name}`,
    );
    return successResponse({ removed: true });
  },
);
