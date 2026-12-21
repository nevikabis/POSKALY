import { withApi } from "@/lib/api/handler";
import { listFileQuery } from "@/lib/exports/list-document";
import { listFileAnswer } from "@/lib/exports/list-file";
import { transferListDocument } from "@/lib/inventory/inventory-list-documents";
import { createdResponse, successResponse } from "@/lib/api/response";
import { validateBody, validateQuery } from "@/lib/api/validate";
import { inventoryActorOf, inventoryViewerOf } from "@/lib/inventory/inventory-actor";
import { CreateTransferSchema, TransferListQuerySchema } from "@/lib/inventory/inventory-schemas";
import { createTransfer, listTransfers } from "@/lib/inventory/transfers";

/**
 * GET /api/inventory/transfers — transfers either end of which is in the
 * caller's branches, newest first. With `format=csv|pdf` (and `locale`), the
 * file of the filtered list, every row up to the export limit.
 */
export const GET = withApi(
  { auth: "user", permission: "inventory.view", rateLimit: { action: "inventory:transfers:list", preset: "lenient" } },
  async ({ request, session }) => {
    const query = validateQuery(request, TransferListQuerySchema.extend(listFileQuery));
    const viewer = inventoryViewerOf(session.user);
    if (query.format === "json") return successResponse(await listTransfers(query, viewer));
    return listFileAnswer({
      format: query.format,
      locale: query.locale,
      cookies: request.cookies,
      scope: viewer.scope,
      locationId: query.location,
      date: query.date,
      rows: async (limit) => (await listTransfers({ ...query, page: 1, limit }, viewer)).items,
      build: transferListDocument,
    });
  },
);

/**
 * POST /api/inventory/transfers — a new transfer, created as a draft or
 * ready to ship. The caller must work at the source branch. A retry with the
 * same Idempotency-Key gets the first transfer back; the header is required.
 */
export const POST = withApi(
  {
    auth: "user",
    permission: "inventory.transfer",
    rateLimit: { action: "inventory:transfers:create", preset: "moderate" },
    idempotency: { routeId: "inventory.transfers.create", required: true },
  },
  async ({ request, session }) => {
    const input = await validateBody(request, CreateTransferSchema);
    const key = request.headers.get("idempotency-key")?.trim();
    const transfer = await createTransfer(
      { ...input, ...(key ? { requestKey: `${session.user.id}:${key}`.slice(0, 200) } : {}) },
      inventoryActorOf(request, session),
    );
    return createdResponse({ transfer });
  },
);
