import { withApi } from "@/lib/api/handler";
import { createdResponse, successResponse } from "@/lib/api/response";
import { validateBody, validateQuery } from "@/lib/api/validate";
import { hasPermission } from "@/lib/access/permissions";
import { scopeOf } from "@/lib/access/scope";
import { auditCreate, createAuditContext } from "@/lib/audit";
import { listTaxGroupOptions } from "@/lib/locations/branch-tax";
import { createLocation, listLocations } from "@/lib/locations/locations";
import { BRANCH_WORK_PERMISSIONS, LOCATION_READ_PERMISSIONS } from "@/lib/locations/permissions";
import { ListQuerySchema, LocationBodySchema } from "@/lib/locations/schemas";
import { workplaceOf } from "@/lib/locations/workplaces";

/**
 * GET /api/locations — the branches in the caller's scope, the default first.
 * `?includeInactive=false` drops the switched-off ones. Settings → Branches
 * also gets the tax groups its form offers.
 *
 * Clinic port A (posmic CLN-A, D-941): someone whose work happens at a branch (appointments, the queue, the clinic) reads the
 * branches of their scope too, as workplaces only (id, name, code, default, active, clock): a nurse's Visits or a
 * doctor's Queue page needs a branch to work at, not the branch's settings.
 */
export const GET = withApi(
  { auth: "user", permission: [...LOCATION_READ_PERMISSIONS, ...BRANCH_WORK_PERMISSIONS] },
  async ({ request, session }) => {
    const query = validateQuery(request, ListQuerySchema);
    const rows = await listLocations(scopeOf(session.user), {
      includeInactive: query.includeInactive !== "false",
    });
    const locations = hasPermission(session.user.permissions, LOCATION_READ_PERMISSIONS)
      ? rows
      : rows.map(workplaceOf);
    const taxGroups = hasPermission(session.user.permissions, "settings.branches")
      ? await listTaxGroupOptions()
      : [];
    return successResponse({ locations, taxGroups });
  },
);

/** POST /api/locations — a new branch (for an account that works at every branch). */
export const POST = withApi(
  {
    auth: "user",
    permission: "settings.branches",
    rateLimit: { action: "locations:create", preset: "moderate" },
    // Demo: a settings screen's write; every visitor shares this business's setup.
    demo: "block-mutations",
  },
  async ({ request, session }) => {
    const input = await validateBody(request, LocationBodySchema);
    const location = await createLocation(scopeOf(session.user), input);
    await auditCreate(
      createAuditContext(request, session),
      "location",
      location.id,
      { name: location.name, code: location.code, isDefault: location.isDefault },
      location.name,
    );
    return createdResponse({ location });
  },
);
