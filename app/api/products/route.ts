import { withApi } from "@/lib/api/handler";
import { createdResponse, successResponse } from "@/lib/api/response";
import { validateBody, validateQuery } from "@/lib/api/validate";
import { hasPermission } from "@/lib/access/permissions";
import { scopeOf } from "@/lib/access/scope";
import { createAuditContext } from "@/lib/audit";
import { inventoryActorOf } from "@/lib/inventory/inventory-actor";
import { ProductOpeningStockSchema } from "@/lib/inventory/product-opening-input";
import { prepareProductOpening } from "@/lib/inventory/product-opening-stock";
import { ProductListQuerySchema, toProductListQuery } from "@/lib/products/product-list-query";
import { CreateProductSchema } from "@/lib/products/product-schema";
import { createProduct, listProducts } from "@/lib/products/product-service";

/** A new product, and the stock already on the shelves (optional): both commit or neither. */
const CreateProductWithOpeningSchema = CreateProductSchema.extend({ openingStock: ProductOpeningStockSchema.optional() });

/**
 * GET /api/products — the product list: search (name, SKU, barcode), status,
 * kind, category (with its subcategories), brand, tax group, stock and the
 * period picker. Cost only for `products.view_cost`.
 */
export const GET = withApi(
  { auth: "user", permission: "products.view", rateLimit: { action: "products:list", preset: "lenient" } },
  async ({ request, permissions, session }) => {
    const query = toProductListQuery(validateQuery(request, ProductListQuerySchema));
    // G4: someone limited to some branches reads their stock, not every branch's.
    const { locationIds } = scopeOf({
      isOwner: session.user.isOwner === true,
      locationIds: session.user.locationIds ?? [],
      registerIds: session.user.registerIds ?? [],
    });
    const list = await listProducts(query, { canViewCost: hasPermission(permissions, "products.view_cost"), locationIds });
    return successResponse(list);
  },
);

/**
 * POST /api/products — a new product, with its opening stock when `openingStock`
 * is sent (`inventory.adjust`; lib/inventory/product-opening-stock.ts). A retry
 * with the same Idempotency-Key gets the first answer.
 */
export const POST = withApi(
  {
    auth: "user",
    permission: "products.create",
    rateLimit: { action: "products:create", preset: "moderate" },
    idempotency: { routeId: "products.create" },
  },
  async ({ request, session, permissions }) => {
    const { openingStock, ...input } = await validateBody(request, CreateProductWithOpeningSchema);
    const opening = openingStock
      ? await prepareProductOpening(openingStock, inventoryActorOf(request, session), {
          field: "openingStock",
          requestKey: request.headers.get("idempotency-key")?.trim() || undefined,
        })
      : null;
    const product = await createProduct(input, {
      audit: createAuditContext(request, session),
      canViewCost: hasPermission(permissions, "products.view_cost"),
      canSetLoyalty: hasPermission(permissions, "settings.loyalty"),
      ...(opening ? { alongside: opening } : {}),
    });
    const openingSummary = opening ? await opening.afterCommit() : null;
    return createdResponse({ product, ...(openingSummary ? { openingStock: openingSummary } : {}) });
  },
);
