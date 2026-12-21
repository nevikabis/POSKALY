import { withApi } from "@/lib/api/handler";
import { listFileQuery } from "@/lib/exports/list-document";
import { listFileAnswer } from "@/lib/exports/list-file";
import { adjustmentListDocument } from "@/lib/inventory/inventory-list-documents";
import { createdResponse, successResponse } from "@/lib/api/response";
import { validateBody, validateQuery } from "@/lib/api/validate";
import { createStockAdjustment, listStockAdjustments } from "@/lib/inventory/adjustments";
import { inventoryActorOf, inventoryViewerOf } from "@/lib/inventory/inventory-actor";
import { AdjustmentListQuerySchema, CreateAdjustmentSchema } from "@/lib/inventory/inventory-schemas";

/**
 * GET /api/inventory/adjustments — the adjustments in the caller's branches,
 * newest first. With `format=csv|pdf` (and `locale`), the file of the filtered
 * list, every row up to the export limit.
 */
export const GET = withApi(
  { auth: "user", permission: "inventory.view", rateLimit: { action: "inventory:adjustments:list", preset: "lenient" } },
  async ({ request, session }) => {
    const query = validateQuery(request, AdjustmentListQuerySchema.extend(listFileQuery));
    const viewer = inventoryViewerOf(session.user);
    if (query.format === "json") return successResponse(await listStockAdjustments(query, viewer));
    return listFileAnswer({
      format: query.format,
      locale: query.locale,
      cookies: request.cookies,
      scope: viewer.scope,
      locationId: query.location,
      date: query.date,
      rows: async (limit) => (await listStockAdjustments({ ...query, page: 1, limit }, viewer)).items,
      build: adjustmentListDocument,
    });
  },
);

/**
 * POST /api/inventory/adjustments — signed changes at one branch, with a
 * reason. Applied at once, or `pending` when Settings → Inventory asks for
 * approval and the caller cannot give it. A retry with the same
 * Idempotency-Key gets the first answer and moves nothing twice; the header is
 * required (400 without it), since a retry under no key would move the stock
 * again.
 */
export const POST = withApi(
  {
    auth: "user",
    permission: "inventory.adjust",
    rateLimit: { action: "inventory:adjustments:create", preset: "moderate" },
    idempotency: { routeId: "inventory.adjustments.create", required: true },
  },
  async ({ request, session }) => {
    const input = await validateBody(request, CreateAdjustmentSchema);
    const key = request.headers.get("idempotency-key")?.trim();
    const adjustment = await createStockAdjustment(
      { ...input, ...(key ? { requestKey: `${session.user.id}:${key}`.slice(0, 200) } : {}) },
      inventoryActorOf(request, session),
    );
    return createdResponse({ adjustment });
  },
);
