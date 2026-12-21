import { hasPermission } from "@/lib/access/permissions";
import { AuthorizationError } from "@/lib/api/errors";
import { withApi } from "@/lib/api/handler";
import { successResponse } from "@/lib/api/response";
import { validatePartialBody, validateQuery } from "@/lib/api/validate";
import { auditDelete, auditUpdate, createAuditContext } from "@/lib/audit";
import { CustomerGroupDeleteQuerySchema, CustomerGroupPatchSchema } from "@/lib/customers/customer-schemas";
import { deleteCustomerGroup, updateCustomerGroup } from "@/lib/customers/customer-groups";

type Params = { id: string };

/**
 * PATCH /api/customer-groups/:id — rename a group or change its description;
 * its price discount also needs `customers.manage_credit` (the service checks).
 */
export const PATCH = withApi<Params>(
  {
    auth: "user",
    permission: "customers.edit",
    rateLimit: { action: "customer-groups:update", preset: "moderate" },
  },
  async ({ request, session, params }) => {
    const input = await validatePartialBody(request, CustomerGroupPatchSchema);
    const { before, after } = await updateCustomerGroup(params.id, input, {
      canManageCredit: hasPermission(session.user.permissions, "customers.manage_credit"),
    });
    await auditUpdate(createAuditContext(request, session), "customerGroup", after.id, { ...before }, { ...after }, after.name);
    return successResponse({ group: after });
  },
);

/**
 * DELETE /api/customer-groups/:id — a group with nobody in it; one with
 * customers only with `?moveTo=<group id | none>`, which moves them first in
 * the same transaction and needs `customers.edit` too (it edits them).
 */
export const DELETE = withApi<Params>(
  {
    auth: "user",
    permission: "customers.delete",
    rateLimit: { action: "customer-groups:delete", preset: "moderate" },
  },
  async ({ request, session, params }) => {
    const { moveTo } = validateQuery(request, CustomerGroupDeleteQuerySchema);
    if (moveTo && !hasPermission(session.user.permissions, "customers.edit")) {
      throw new AuthorizationError("Moving a group's customers needs the permission to edit customers");
    }
    const group = await deleteCustomerGroup(params.id, { moveTo });
    await auditDelete(
      createAuditContext(request, session),
      "customerGroup",
      group.id,
      { name: group.name, customerCount: group.customerCount, movedTo: group.movedTo },
      group.name,
    );
    return successResponse({ removed: true, moved: group.movedTo ? group.customerCount : 0 });
  },
);
