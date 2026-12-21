import * as z from "zod";
import { withApi } from "@/lib/api/handler";
import { successResponse } from "@/lib/api/response";
import { validateQuery } from "@/lib/api/validate";
import { listMediaLibrary, MEDIA_LIBRARY_KINDS } from "@/lib/storage/media-library";

const LibraryQuerySchema = z.object({
  cursor: z.string().max(2048).optional(),
  limit: z.coerce.number().int().min(1).max(200).default(50),
  kind: z
    .string()
    .transform((value) => value.split(",").map((kind) => kind.trim()))
    .pipe(z.array(z.enum(MEDIA_LIBRARY_KINDS)))
    .optional(),
  q: z.string().max(200).optional(),
});

/**
 * GET /api/media/library — a page of the bucket for the media picker:
 * `cursor` continues a listing, `kind` (comma-separated) and `q` filter it.
 * Every signed-in account may browse it, whatever its role: the listing holds
 * only public files (private documents live outside the path prefix), and a
 * cashier picks their profile photo from it. Uploading into it still needs
 * MEDIA_UPLOAD_PERMISSIONS.
 */
export const GET = withApi(
  {
    auth: "user",
    rateLimit: { action: "media:library", preset: "lenient" },
  },
  async ({ request }) => {
    const { cursor, limit, kind, q } = validateQuery(request, LibraryQuerySchema);
    const page = await listMediaLibrary({ cursor, limit, kinds: kind, query: q });
    return successResponse(page);
  },
);
