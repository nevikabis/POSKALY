import * as z from "zod";
import { withApi } from "@/lib/api/handler";
import { ApiError, AuthorizationError } from "@/lib/api/errors";
import { successResponse } from "@/lib/api/response";
import { validateBody } from "@/lib/api/validate";
import { hasPermission } from "@/lib/access/permissions";
import { createAuditContext } from "@/lib/audit";
import { getDemoModeMutationResponse } from "@/lib/demo-mode";
import { PRODUCT_STATUSES } from "@/lib/products/product-kinds";
import { deleteProduct, setProductsStatus, type ProductStatusRefusal } from "@/lib/products/product-service";

const BulkSchema = z.discriminatedUnion("action", [
  z.object({
    action: z.literal("status"),
    ids: z.array(z.string().regex(/^[a-f0-9]{24}$/i)).min(1).max(200),
    status: z.enum(PRODUCT_STATUSES),
  }),
  z.object({
    action: z.literal("delete"),
    ids: z.array(z.string().regex(/^[a-f0-9]{24}$/i)).min(1).max(200),
  }),
]);

/**
 * POST /api/products/bulk — the list's bulk actions: move many products to a
 * status (`products.edit`), or delete many (`products.delete`). Each product
 * goes through the same guards as one edit or one delete; the refused ones
 * are reported with their reason (`STOCK_ON_HAND`, `HISTORY`, …), not hidden,
 * and the others still go through.
 */
export const POST = withApi(
  {
    auth: "user",
    permission: ["products.edit", "products.delete"],
    rateLimit: { action: "products:bulk", preset: "moderate" },
  },
  async ({ request, session, permissions }) => {
    const body = await validateBody(request, BulkSchema);
    const audit = createAuditContext(request, session);
    if (body.action === "status") {
      if (!hasPermission(permissions, "products.edit")) throw new AuthorizationError();
      const { moved, refused } = await setProductsStatus(body.ids, body.status, {
        audit,
        canViewCost: hasPermission(permissions, "products.view_cost"),
      });
      return successResponse({ moved, refused });
    }
    if (!hasPermission(permissions, "products.delete")) throw new AuthorizationError();
    // A delete by POST: the demo refuses it as it refuses every DELETE.
    const demoBlock = getDemoModeMutationResponse();
    if (demoBlock) return demoBlock;
    const deleted: string[] = [];
    const refused: ProductStatusRefusal[] = [];
    for (const id of body.ids) {
      try {
        await deleteProduct(id, { audit });
        deleted.push(id);
      } catch (error) {
        const reason = error instanceof ApiError ? error.details?.reason : undefined;
        refused.push({
          id,
          message: error instanceof Error ? error.message : "Not deleted",
          ...(typeof reason === "string" ? { reason } : {}),
        });
      }
    }
    return successResponse({ deleted, refused });
  },
);
