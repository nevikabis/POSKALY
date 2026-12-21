import { withApi } from "@/lib/api/handler";
import { NotFoundError } from "@/lib/api/errors";
import { successResponse } from "@/lib/api/response";
import { validatePartialBody } from "@/lib/api/validate";
import { auditDelete, auditUpdate, createAuditContext } from "@/lib/audit";
import { SupplierPatchSchema } from "@/lib/suppliers/supplier-schemas";
import {
  canSeeSupplierBalance,
  deleteSupplier,
  getSupplier,
  listSupplierNotes,
  updateSupplier,
  withoutBalance,
} from "@/lib/suppliers/suppliers";
import { supplierBalanceViewOf, withPayableWithin } from "@/lib/suppliers/supplier-branch-payable";

type Params = { id: string };

/** GET /api/suppliers/:id — one supplier and their signed notes, newest first; the payable with `suppliers.view_balance`. */
export const GET = withApi<Params>({ auth: "user", permission: "suppliers.view" }, async ({ params, permissions, session }) => {
  const supplier = await getSupplier(params.id);
  if (!supplier) throw new NotFoundError("Supplier");
  return successResponse({
    supplier: canSeeSupplierBalance(permissions) ? await payableAsSeenBy(supplier, session.user) : withoutBalance(supplier),
    notes: await listSupplierNotes(params.id),
  });
});

/** G8: the payable a viewer limited to some branches reads: theirs. */
async function payableAsSeenBy<T extends { id: string; payable: number | null }>(supplier: T, user: Parameters<typeof supplierBalanceViewOf>[0]): Promise<T> {
  const view = await supplierBalanceViewOf(user);
  return (await withPayableWithin([supplier], view.locationIds, view.currency))[0]!;
}

/**
 * PATCH /api/suppliers/:id — edit; blank text clears, absent keeps, `isActive: false` archives.
 * With `expectedUpdatedAt` an edit over someone else's newer save is refused, 409 SUPPLIER_CHANGED.
 */
export const PATCH = withApi<Params>(
  {
    auth: "user",
    permission: "suppliers.edit",
    rateLimit: { action: "suppliers:update", preset: "moderate" },
  },
  async ({ request, session, params, permissions }) => {
    const input = await validatePartialBody(request, SupplierPatchSchema);
    const { before, after } = await updateSupplier(params.id, input);
    await auditUpdate(createAuditContext(request, session), "supplier", after.id, { ...before }, { ...after }, after.name);
    return successResponse({ supplier: canSeeSupplierBalance(permissions) ? await payableAsSeenBy(after, session.user) : withoutBalance(after) });
  },
);

/** DELETE /api/suppliers/:id — only a supplier with no history; anyone else is archived. */
export const DELETE = withApi<Params>(
  {
    auth: "user",
    permission: "suppliers.delete",
    rateLimit: { action: "suppliers:delete", preset: "moderate" },
  },
  async ({ request, session, params }) => {
    const supplier = await deleteSupplier(params.id);
    await auditDelete(createAuditContext(request, session), "supplier", supplier.id, { name: supplier.name, code: supplier.code }, supplier.name);
    return successResponse({ removed: true });
  },
);
