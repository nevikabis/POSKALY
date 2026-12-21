import { withApi } from "@/lib/api/handler";
import { createdResponse, successResponse } from "@/lib/api/response";
import { validateBody, validateQuery } from "@/lib/api/validate";
import { auditCreate, createAuditContext } from "@/lib/audit";
import { customerActorOf, idempotencyKeyOf } from "@/lib/customers/customer-actor";
import { SupplierBodySchema, SupplierListQuerySchema } from "@/lib/suppliers/supplier-schemas";
import { canSeeSupplierBalance, createSupplier, listSuppliers, withoutBalance } from "@/lib/suppliers/suppliers";
import { supplierBalanceViewOf } from "@/lib/suppliers/supplier-branch-payable";

/**
 * GET /api/suppliers — the supplier list: `search` (a name, phone or email
 * prefix), `status` (active, archived, owed), `tag`, sorting and pages, with
 * a count per status. What is owed (the payable, the "owed" tab and its
 * count) only with `suppliers.view_balance`.
 */
export const GET = withApi({ auth: "user", permission: "suppliers.view" }, async ({ request, permissions, session }) => {
  const query = validateQuery(request, SupplierListQuerySchema);
  // G8: someone limited to some branches reads what those branches owe.
  const view = await supplierBalanceViewOf(session.user);
  return successResponse(await listSuppliers(query, { showBalance: canSeeSupplierBalance(permissions), ...view }));
});

/** POST /api/suppliers — a new supplier; a code someone else has is refused, 409. */
export const POST = withApi(
  {
    auth: "user",
    permission: "suppliers.create",
    rateLimit: { action: "suppliers:create", preset: "moderate" },
    idempotency: { routeId: "suppliers.create" },
  },
  async ({ request, session, permissions }) => {
    const input = await validateBody(request, SupplierBodySchema);
    const supplier = await createSupplier(input, customerActorOf(session.user), { clientKey: idempotencyKeyOf(request) });
    await auditCreate(
      createAuditContext(request, session),
      "supplier",
      supplier.id,
      { name: supplier.name, code: supplier.code, paymentTermsDays: supplier.paymentTermsDays },
      supplier.name,
    );
    return createdResponse({ supplier: canSeeSupplierBalance(permissions) ? supplier : withoutBalance(supplier) });
  },
);
