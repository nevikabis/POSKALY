import { readFormBody } from "@/lib/api/form-body";
import { withApi } from "@/lib/api/handler";
import { errorResponse, successResponse } from "@/lib/api/response";
import { inventoryActorOf } from "@/lib/inventory/inventory-actor";
import { importOpeningStock } from "@/lib/inventory/opening-stock";
import { MAX_IMPORT_FILE_BYTES } from "@/lib/products/import-limits";

/**
 * POST /api/inventory/opening — an opening-stock CSV (multipart `file`).
 * All or nothing: a file with any row that cannot be imported writes nothing
 * and answers 400 with the rows. The same file again with the same
 * Idempotency-Key is a replay.
 */
export const POST = withApi(
  {
    auth: "user",
    permission: "inventory.adjust",
    rateLimit: { action: "inventory:opening:import", preset: "strict" },
    // Demo: bulk imports are refused (as products, customers and opening dues are).
    demo: "block-mutations",
    idempotency: { routeId: "inventory.opening.import" },
  },
  async ({ request, session }) => {
    const formData = await readFormBody(request);
    const file = formData.get("file");
    if (!(file instanceof File)) return errorResponse("A CSV file is required.", 400);
    if (file.size > MAX_IMPORT_FILE_BYTES) return errorResponse("This file is larger than 5 MB. Split it into smaller files.", 413);
    const key = request.headers.get("idempotency-key")?.trim();
    const result = await importOpeningStock(await file.text(), inventoryActorOf(request, session), {
      fileName: file.name,
      ...(key ? { requestKey: key } : {}),
    });
    return successResponse(result);
  },
);
