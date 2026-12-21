import { withApi } from "@/lib/api/handler";
import { listFileQuery } from "@/lib/exports/list-document";
import { listFileAnswer } from "@/lib/exports/list-file";
import { stockCountListDocument } from "@/lib/inventory/inventory-list-documents";
import { createdResponse, successResponse } from "@/lib/api/response";
import { validateBody, validateQuery } from "@/lib/api/validate";
import { listStockCounts, startStockCount } from "@/lib/inventory/counts";
import { inventoryActorOf, inventoryViewerOf } from "@/lib/inventory/inventory-actor";
import { CountListQuerySchema, StartCountSchema } from "@/lib/inventory/inventory-schemas";

/**
 * GET /api/inventory/counts — the stock counts at the caller's branches, newest
 * first. With `format=csv|pdf` (and `locale`), the file of the filtered list,
 * every row up to the export limit.
 */
export const GET = withApi(
  { auth: "user", permission: "inventory.view", rateLimit: { action: "inventory:counts:list", preset: "lenient" } },
  async ({ request, session }) => {
    const query = validateQuery(request, CountListQuerySchema.extend(listFileQuery));
    const viewer = inventoryViewerOf(session.user);
    if (query.format === "json") return successResponse(await listStockCounts(query, viewer));
    return listFileAnswer({
      format: query.format,
      locale: query.locale,
      cookies: request.cookies,
      scope: viewer.scope,
      locationId: query.location,
      date: query.date,
      rows: async (limit) => (await listStockCounts({ ...query, page: 1, limit }, viewer)).items,
      build: stockCountListDocument,
    });
  },
);

/**
 * POST /api/inventory/counts — starts a count at a branch: `full` puts every
 * item the branch holds on the sheet, `partial` starts it empty. A retry with
 * the same Idempotency-Key gets the first count back; the header is required.
 */
export const POST = withApi(
  {
    auth: "user",
    permission: "inventory.count",
    rateLimit: { action: "inventory:counts:create", preset: "moderate" },
    idempotency: { routeId: "inventory.counts.create", required: true },
  },
  async ({ request, session }) => {
    const input = await validateBody(request, StartCountSchema);
    const key = request.headers.get("idempotency-key")?.trim();
    const count = await startStockCount(
      { ...input, ...(key ? { requestKey: `${session.user.id}:${key}`.slice(0, 200) } : {}) },
      inventoryActorOf(request, session),
    );
    return createdResponse({ count });
  },
);
