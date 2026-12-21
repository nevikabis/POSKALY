import { withApi } from "@/lib/api/handler";
import { NotFoundError } from "@/lib/api/errors";
import { successResponse } from "@/lib/api/response";
import { validatePartialBody } from "@/lib/api/validate";
import { auditDelete, auditUpdate, createAuditContext } from "@/lib/audit";
import { customerActorOf } from "@/lib/customers/customer-actor";
import { CustomerPatchSchema } from "@/lib/customers/customer-schemas";
import { deleteCustomer, getCustomer, listCustomerNotes, updateCustomer } from "@/lib/customers/customers";

type Params = { id: string };

/** GET /api/customers/:id — one customer and their signed notes, newest first. */
export const GET = withApi<Params>({ auth: "user", permission: "customers.view" }, async ({ params }) => {
  const customer = await getCustomer(params.id);
  if (!customer) throw new NotFoundError("Customer");
  return successResponse({ customer, notes: await listCustomerNotes(params.id) });
});

/**
 * PATCH /api/customers/:id — edit a customer; blank text clears a field,
 * absent keeps it; `isActive: false` archives. Credit limit and tax exemption
 * changes need `customers.manage_credit`.
 */
export const PATCH = withApi<Params>(
  {
    auth: "user",
    permission: "customers.edit",
    rateLimit: { action: "customers:update", preset: "moderate" },
  },
  async ({ request, session, params }) => {
    const input = await validatePartialBody(request, CustomerPatchSchema);
    const { before, after, marketing } = await updateCustomer(params.id, input, customerActorOf(session.user));
    await auditUpdate(
      createAuditContext(request, session),
      "customer",
      after.id,
      { ...before, ...marketing.before },
      { ...after, ...marketing.after },
      after.name,
    );
    return successResponse({ customer: after });
  },
);

/** DELETE /api/customers/:id — only a customer with no history; anyone else is archived. */
export const DELETE = withApi<Params>(
  {
    auth: "user",
    permission: "customers.delete",
    rateLimit: { action: "customers:delete", preset: "moderate" },
  },
  async ({ request, session, params }) => {
    const customer = await deleteCustomer(params.id);
    await auditDelete(
      createAuditContext(request, session),
      "customer",
      customer.id,
      { name: customer.name, phone: customer.phone, email: customer.email },
      customer.name,
    );
    return successResponse({ removed: true });
  },
);
