import { readFormBody } from "@/lib/api/form-body";
import { withApi } from "@/lib/api/handler";
import { errorResponse, successResponse } from "@/lib/api/response";
import { validateQuery } from "@/lib/api/validate";
import { hasPermission } from "@/lib/access/permissions";
import { createAuditContext } from "@/lib/audit";
import {
  auditProductExport,
  auditProductImport,
  importProductsCsv,
  productsCsvResponse,
} from "@/lib/products/import-export";
import { MAX_IMPORT_FILE_BYTES } from "@/lib/products/import-limits";
import { ProductListQuerySchema, toProductListQuery } from "@/lib/products/product-list-query";
import { buildProductListFilter } from "@/lib/products/product-service";
import { scopeOf } from "@/lib/access/scope";

/**
 * GET /api/products/import-export — the product file for the list's current
 * filters (the same filter the list answers with). Cost columns only for
 * `products.view_cost`. Audited: the row is the only trace a copy was taken.
 */
export const GET = withApi(
  { auth: "user", permission: "products.view", rateLimit: { action: "products:export", preset: "lenient" } },
  async ({ request, session, permissions }) => {
    const query = toProductListQuery(validateQuery(request, ProductListQuerySchema));
    // G4: someone limited to some branches exports their stock, and filters by it.
    const { locationIds } = scopeOf({
      isOwner: session.user.isOwner === true,
      locationIds: session.user.locationIds ?? [],
      registerIds: session.user.registerIds ?? [],
    });
    const filter = await buildProductListFilter(query, locationIds);
    const { response, rowCount } = await productsCsvResponse(filter, {
      canViewCost: hasPermission(permissions, "products.view_cost"),
      locationIds,
    });
    await auditProductExport(createAuditContext(request, session), rowCount, {
      search: query.search,
      status: query.status,
      kind: query.kind,
      categoryId: query.categoryId,
      brandId: query.brandId,
    });
    return response;
  },
);

/**
 * POST /api/products/import-export — a product CSV (multipart `file`). One
 * request, many writes, each judged the way the product routes judge it:
 * creating needs `products.create`, editing needs `products.edit`; a row the
 * caller may not write fails with the reason, the others go through.
 */
export const POST = withApi(
  {
    auth: "user",
    permission: "products.import",
    demo: "block-mutations",
    rateLimit: { action: "products:import", preset: "moderate" },
  },
  async ({ request, session, permissions }) => {
    const formData = await readFormBody(request);
    const file = formData.get("file");
    if (!(file instanceof File)) return errorResponse("A CSV file is required.", 400);
    if (file.size > MAX_IMPORT_FILE_BYTES) {
      return errorResponse("This file is larger than 5 MB. Split it into smaller files and import them one at a time.", 413);
    }
    const audit = createAuditContext(request, session);
    const result = await importProductsCsv(await file.text(), {
      audit,
      canViewCost: hasPermission(permissions, "products.view_cost"),
      createRefusal: hasPermission(permissions, "products.create") ? undefined : "You do not have permission to create products.",
      updateRefusal: hasPermission(permissions, "products.edit") ? undefined : "You do not have permission to edit products.",
    });
    await auditProductImport(audit, file.name, result);
    return successResponse(result);
  },
);
