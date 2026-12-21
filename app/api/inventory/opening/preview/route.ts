import { readFormBody } from "@/lib/api/form-body";
import { withApi } from "@/lib/api/handler";
import { errorResponse, successResponse } from "@/lib/api/response";
import { inventoryActorOf } from "@/lib/inventory/inventory-actor";
import { previewOpeningStock } from "@/lib/inventory/opening-stock";
import { MAX_IMPORT_FILE_BYTES } from "@/lib/products/import-limits";

/** POST /api/inventory/opening/preview — checks an opening-stock CSV and says what each row would do. Writes nothing. */
export const POST = withApi(
  { auth: "user", permission: "inventory.adjust", demo: "allow", rateLimit: { action: "inventory:opening:preview", preset: "moderate" } },
  async ({ request, session }) => {
    const formData = await readFormBody(request);
    const file = formData.get("file");
    if (!(file instanceof File)) return errorResponse("A CSV file is required.", 400);
    if (file.size > MAX_IMPORT_FILE_BYTES) return errorResponse("This file is larger than 5 MB. Split it into smaller files.", 413);
    return successResponse(await previewOpeningStock(await file.text(), inventoryActorOf(request, session)));
  },
);
