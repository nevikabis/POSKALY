import * as z from "zod";
import { withApi } from "@/lib/api/handler";
import { successResponse } from "@/lib/api/response";
import { validatePartialBody } from "@/lib/api/validate";
import { hasPermission } from "@/lib/access/permissions";
import { createAuditContext } from "@/lib/audit";
import { UpdateProductSchema } from "@/lib/products/product-schema";
import { deleteProduct, getProductDetail, updateProduct } from "@/lib/products/product-service";

/** The editor's save: the fields it changes, and the version it read them at. */
const EditProductSchema = UpdateProductSchema.extend({
  /** The product's `updatedAt` (ms) as the editor read it. */
  version: z
    .number({ error: "Send the version the product was read at (its updatedAt, in ms); reload it first" })
    .int()
    .min(0),
});

/** GET /api/products/{id} — the product as the editor reads it (cost only for `products.view_cost`). */
export const GET = withApi<{ id: string }>(
  { auth: "user", permission: "products.view", rateLimit: { action: "products:read", preset: "lenient" } },
  async ({ params, permissions }) =>
    successResponse({
      product: await getProductDetail(params.id, { canViewCost: hasPermission(permissions, "products.view_cost") }),
    }),
);

/**
 * PUT /api/products/{id} — the editor's save: only the fields sent change
 * (a variant sent is merged over its stored self), the derived fields are
 * re-derived, the barcode registry moves in the same transaction.
 *
 * Pinned to the `version` (the `updatedAt` the editor read): when someone
 * else saved the product since, nothing is written and the answer is 412 —
 * the editor sends every field, so without the pin a stale screen would put
 * an old price back. A sale does not move the version.
 */
export const PUT = withApi<{ id: string }>(
  { auth: "user", permission: "products.edit", rateLimit: { action: "products:update", preset: "moderate" } },
  async ({ request, params, session, permissions }) => {
    const { version, ...input } = await validatePartialBody(request, EditProductSchema);
    const product = await updateProduct(params.id, input, {
      audit: createAuditContext(request, session),
      canViewCost: hasPermission(permissions, "products.view_cost"),
      canSetLoyalty: hasPermission(permissions, "settings.loyalty"),
      expectedVersion: version,
    });
    return successResponse({ product });
  },
);

/**
 * DELETE /api/products/{id} — only a product nothing points at (no stock, no
 * sales, purchases or movements); otherwise 409 with `details.reason`:
 * `HISTORY` (the business archives it instead) or `STOCK_ON_HAND` (it comes
 * to zero first; archiving is refused too).
 */
export const DELETE = withApi<{ id: string }>(
  { auth: "user", permission: "products.delete", rateLimit: { action: "products:delete", preset: "strict" } },
  async ({ request, params, session }) => {
    await deleteProduct(params.id, { audit: createAuditContext(request, session) });
    return successResponse({ deleted: true });
  },
);
