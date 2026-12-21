import { NextResponse } from "next/server";
import { withApi } from "@/lib/api/handler";
import { NotFoundError, ValidationError } from "@/lib/api/errors";
import { assertFeature } from "@/lib/business-type";
import { DIGITAL_FILE_MAX_MB, storeDigitalFile } from "@/lib/digital/digital-files";
import { API_CACHE_CONTROL } from "@/lib/http-cache-policy";
import { isValidId } from "@/lib/ids";

/**
 * BT port wave 3: posmic's `PUT /api/v1/digital/products/:productId/file` (apps/api digital routes): the product's private
 * file as a raw body, outside the contracts (they have no binary body). `digital.manage`, the Digital goods switch, and
 * the size checked here; the answer is what the item's save then sends back as `file`.
 */
export const PUT = withApi<{ productId: string }>(
  { auth: "user", permission: "digital.manage", rateLimit: { action: "digital:file", preset: "strict" } },
  async ({ request, params }) => {
    await assertFeature("digital");
    if (!isValidId(params.productId)) throw new NotFoundError("Product");
    const length = Number(request.headers.get("content-length") ?? 0);
    if (length > DIGITAL_FILE_MAX_MB * 1024 * 1024) throw new ValidationError({ file: [`That file is larger than ${DIGITAL_FILE_MAX_MB} MB`] });
    const bytes = Buffer.from(await request.arrayBuffer());
    if (bytes.length === 0) throw new ValidationError({ file: ["Send the file as the request body"] });
    const url = new URL(request.url);
    const stored = await storeDigitalFile({
      bytes,
      name: url.searchParams.get("name") ?? "download",
      contentType: url.searchParams.get("type") ?? request.headers.get("content-type") ?? "application/octet-stream",
    });
    return NextResponse.json({ success: true, data: { key: stored.key, name: stored.name, size: stored.size, contentType: stored.contentType } }, { headers: { "cache-control": API_CACHE_CONTROL } });
  },
);
