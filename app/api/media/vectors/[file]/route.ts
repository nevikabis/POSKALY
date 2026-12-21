import { withApi } from "@/lib/api/handler";
import { readVectorImage } from "@/lib/media-upload/vector-upload";
import { SVG_IMAGE_HEADERS } from "@/lib/storage/svg-image-headers";
import { parseVectorUrl } from "@/lib/storage/vector-url";

/**
 * GET /api/media/vectors/<folder>.svg — a logo's or an icon's sanitized SVG itself (Posmic POS-056, RC-4): the
 * address `POST /api/upload/vector` answered, which the setting keeps beside its PNG.
 *
 * Anonymous, as the PNG's public address is: the sign-in page and the customer display show the logo. Served with
 * `nosniff` and a policy under which, opened by itself, it runs and loads nothing (lib/storage/svg-image-headers.ts);
 * a page draws it through `<img>` only. A kept vector is never changed, so any cache may hold it for a year. 404 for
 * an address that names no vector.
 */
export const GET = withApi<{ file: string }>(
  { rateLimit: { action: "media:vector", preset: "browse" } },
  async ({ params }) => {
    const address = parseVectorUrl(`/api/media/vectors/${params.file}`);
    const vector = address ? await readVectorImage(address.folder) : null;
    if (!vector) return new Response(null, { status: 404, headers: { "Cache-Control": "no-store" } });

    const body = Buffer.from(vector.svg, "utf8");
    return new Response(new Uint8Array(body), {
      headers: {
        ...SVG_IMAGE_HEADERS,
        "Content-Length": String(body.byteLength),
        "Cache-Control": "public, max-age=31536000, immutable",
        "Last-Modified": vector.createdAt.toUTCString(),
      },
    });
  },
);
