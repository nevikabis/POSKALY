import { hasPermission } from "@/lib/access/permissions";
import { withApi } from "@/lib/api/handler";
import { saleViewerOf } from "@/lib/sales/sale-access";
import { createdResponse, successResponse } from "@/lib/api/response";
import { validateBody, validateQuery } from "@/lib/api/validate";
import { auditCreate, createAuditContext } from "@/lib/audit";
import { customerActorOf, customerDuesReadable, idempotencyKeyOf } from "@/lib/customers/customer-actor";
import { CustomerBodySchema, CustomerListQuerySchema } from "@/lib/customers/customer-schemas";
import { createCustomer, listCustomers } from "@/lib/customers/customers";
import { segmentViewerOf } from "@/lib/marketing/segments";

/**
 * GET /api/customers — the customer list: `search` (a name, phone or email
 * prefix), `status` (active, archived, owing, credit), `groupId`, `tag`,
 * the CRM filters (`tier`, `smsConsent`, `emailConsent`, `birthdayMonth`,
 * `segmentId`: a saved segment as the caller counts it),
 * sorting and pages, with a count per status for the tabs. Customers belong
 * to the business, so a branch scope does not narrow them; what each one
 * bought, and its sorts, are for `sales.view` and summed over the viewer's
 * branches (CRM P11).
 */
export const GET = withApi({ auth: "user", permission: "customers.view" }, async ({ request, session }) => {
  const query = validateQuery(request, CustomerListQuerySchema);
  const permissions = session.user.permissions;
  return successResponse(
    await listCustomers(query, {
      dues: customerDuesReadable(permissions),
      purchases: hasPermission(permissions, "sales.view") ? saleViewerOf(session.user).scope : null,
      segmentViewer: segmentViewerOf(session.user),
    }),
  );
});

/**
 * POST /api/customers — add a customer from the back office. A phone or an
 * email someone already has is refused, 409 with `details.customerId`.
 * Credit limits and tax exemption need `customers.manage_credit`.
 */
export const POST = withApi(
  {
    auth: "user",
    permission: "customers.create",
    rateLimit: { action: "customers:create", preset: "moderate" },
    idempotency: { routeId: "customers.create" },
  },
  async ({ request, session }) => {
    const input = await validateBody(request, CustomerBodySchema);
    const customer = await createCustomer(input, customerActorOf(session.user), {
      clientKey: idempotencyKeyOf(request),
    });
    await auditCreate(
      createAuditContext(request, session),
      "customer",
      customer.id,
      {
        name: customer.name,
        phone: customer.phone,
        email: customer.email,
        creditLimit: customer.creditLimit,
        taxExempt: customer.taxExempt,
        // §4.2: the consent the form ticked (refused without a phone or an email, so given).
        ...(input.smsConsent === "subscribed" ? { smsConsent: "subscribed" } : {}),
        ...(input.emailConsent === "subscribed" ? { emailConsent: "subscribed" } : {}),
      },
      customer.name,
    );
    return createdResponse({ customer });
  },
);
