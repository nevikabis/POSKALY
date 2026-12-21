import { withApi } from "@/lib/api/handler";
import { NotFoundError } from "@/lib/api/errors";
import { successResponse } from "@/lib/api/response";
import { validatePartialBody } from "@/lib/api/validate";
import { scopeOf } from "@/lib/access/scope";
import { auditDelete, auditUpdate, createAuditContext } from "@/lib/audit";
import { deleteLocation, findLocation, updateLocation } from "@/lib/locations/locations";
import { LOCATION_READ_PERMISSIONS } from "@/lib/locations/permissions";
import { LocationPatchSchema } from "@/lib/locations/schemas";

type Params = { id: string };

/** GET /api/locations/:id — one branch in the caller's scope. */
export const GET = withApi<Params>(
  { auth: "user", permission: LOCATION_READ_PERMISSIONS },
  async ({ session, params }) => {
    const location = await findLocation(scopeOf(session.user), params.id);
    if (!location) throw new NotFoundError("Branch not found");
    return successResponse({ location });
  },
);

/**
 * PATCH /api/locations/:id — edit a branch. Making it the default moves the
 * default here in one transaction; the default is never switched off or unset.
 */
export const PATCH = withApi<Params>(
  {
    auth: "user",
    permission: "settings.branches",
    rateLimit: { action: "locations:update", preset: "moderate" },
    // Demo: a settings screen's write; every visitor shares this business's setup.
    demo: "block-mutations",
  },
  async ({ request, session, params }) => {
    const input = await validatePartialBody(request, LocationPatchSchema);
    const { before, after } = await updateLocation(scopeOf(session.user), params.id, input);
    await auditUpdate(
      createAuditContext(request, session),
      "location",
      after.id,
      { ...before },
      { ...after },
      after.name,
    );
    return successResponse({ location: after });
  },
);

/** DELETE /api/locations/:id — only a branch nothing refers to, never the default. */
export const DELETE = withApi<Params>(
  {
    auth: "user",
    permission: "settings.branches",
    rateLimit: { action: "locations:delete", preset: "moderate" },
  },
  async ({ request, session, params }) => {
    const location = await deleteLocation(scopeOf(session.user), params.id);
    await auditDelete(
      createAuditContext(request, session),
      "location",
      location.id,
      { name: location.name, code: location.code },
      location.name,
    );
    return successResponse({ removed: true });
  },
);
