import * as z from "zod";
import { withApi } from "@/lib/api/handler";
import { successResponse } from "@/lib/api/response";
import { validateBody } from "@/lib/api/validate";
import { hasPermission } from "@/lib/access/permissions";
import { createAuditContext } from "@/lib/audit";
import { PRODUCT_STATUSES } from "@/lib/products/product-kinds";
import { quickEditProduct } from "@/lib/products/product-quick-edit";

const Money = z.number().finite().min(0).max(1_000_000_000_000);

const QuickEditSchema = z.object({
  /** The product's `updatedAt` (ms) the change was made against. */
  version: z.number().int().min(0),
  changes: z.object({
    price: Money.optional(),
    comparePrice: Money.nullable().optional(),
    cost: Money.nullable().optional(),
    status: z.enum(PRODUCT_STATUSES).optional(),
    reorderLevel: z.number().finite().min(0).nullable().optional(),
    variants: z
      .array(
        z.object({
          id: z.string().regex(/^[a-f0-9]{24}$/i),
          price: Money.optional(),
          comparePrice: Money.nullable().optional(),
          cost: Money.nullable().optional(),
        }),
      )
      .max(500)
      .optional(),
  }),
});

/**
 * PATCH /api/products/{id}/quick — the list's quick edit: prices, cost,
 * status, reorder level. Pinned to the version read: 412 when the product
 * moved since.
 */
export const PATCH = withApi<{ id: string }>(
  { auth: "user", permission: "products.edit", rateLimit: { action: "products:quick-edit", preset: "moderate" } },
  async ({ request, params, session, permissions }) => {
    const { version, changes } = await validateBody(request, QuickEditSchema);
    const product = await quickEditProduct({
      productId: params.id,
      version,
      changes,
      ctx: { audit: createAuditContext(request, session), canViewCost: hasPermission(permissions, "products.view_cost") },
    });
    return successResponse({ product });
  },
);
