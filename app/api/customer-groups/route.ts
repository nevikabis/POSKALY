import { hasPermission } from "@/lib/access/permissions";
import { withApi } from "@/lib/api/handler";
import { createdResponse, successResponse } from "@/lib/api/response";
import { validateBody } from "@/lib/api/validate";
import { auditCreate, createAuditContext } from "@/lib/audit";
import { CustomerGroupBodySchema } from "@/lib/customers/customer-schemas";
import { createCustomerGroup, listCustomerGroups } from "@/lib/customers/customer-groups";

/** GET /api/customer-groups — every group by name, with how many customers each has. */
export const GET = withApi({ auth: "user", permission: "customers.view" }, async () =>
  successResponse({ groups: await listCustomerGroups() }),
);

/**
 * POST /api/customer-groups — a new group; its name is unique whatever its
 * case. A price discount for it also needs `customers.manage_credit`.
 */
export const POST = withApi(
  {
    auth: "user",
    permission: "customers.edit",
    rateLimit: { action: "customer-groups:create", preset: "moderate" },
  },
  async ({ request, session }) => {
    const input = await validateBody(request, CustomerGroupBodySchema);
    // A price discount for the group is money: it needs `customers.manage_credit` too (the service checks).
    const group = await createCustomerGroup(input, { canManageCredit: hasPermission(session.user.permissions, "customers.manage_credit") });
    await auditCreate(
      createAuditContext(request, session),
      "customerGroup",
      group.id,
      { name: group.name, discountPercent: group.discountPercent, ...(group.colour ? { colour: group.colour } : {}) },
      group.name,
    );
    return createdResponse({ group });
  },
);
