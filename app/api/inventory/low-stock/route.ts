import { withApi } from "@/lib/api/handler";
import { listFileQuery } from "@/lib/exports/list-document";
import { listFileAnswer } from "@/lib/exports/list-file";
import { lowStockListDocument } from "@/lib/inventory/inventory-list-documents";
import { successResponse } from "@/lib/api/response";
import { validateQuery } from "@/lib/api/validate";
import { inventoryViewerOf } from "@/lib/inventory/inventory-actor";
import { LowStockQuerySchema } from "@/lib/inventory/inventory-schemas";
import { listLowStock } from "@/lib/inventory/low-stock-list";

/**
 * GET /api/inventory/low-stock — the levels at or below their reorder point, in
 * the caller's branches. With `format=csv|pdf` (and `locale`), the file of the
 * filtered list, every row up to the export limit.
 */
export const GET = withApi(
  { auth: "user", permission: "inventory.view", rateLimit: { action: "inventory:low-stock", preset: "lenient" } },
  async ({ request, session }) => {
    const query = validateQuery(request, LowStockQuerySchema.extend(listFileQuery));
    const viewer = inventoryViewerOf(session.user);
    if (query.format === "json") return successResponse(await listLowStock(query, viewer));
    return listFileAnswer({
      format: query.format,
      locale: query.locale,
      cookies: request.cookies,
      scope: viewer.scope,
      locationId: query.location,
      rows: async (limit) => (await listLowStock({ ...query, page: 1, limit }, viewer)).items,
      build: lowStockListDocument,
    });
  },
);
