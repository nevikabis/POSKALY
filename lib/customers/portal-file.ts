import "server-only";

import { NotFoundError } from "@/lib/api/errors";
import type { PortalFile } from "@/lib/customers/portal";

/**
 * A PDF from the customer's own page, opened in the browser: never cached
 * by a proxy or kept by a search engine. A link that opens nothing is a 404,
 * as an unknown page is.
 */
export function portalFileResponse(file: PortalFile | null): Response {
  if (!file) throw new NotFoundError("Document");
  return new Response(new Uint8Array(file.pdf), {
    headers: {
      "Content-Type": "application/pdf",
      "Content-Disposition": `inline; filename="${file.filename.replace(/"/g, "")}"`,
      "Cache-Control": "private, no-store",
      "X-Robots-Tag": "noindex, nofollow",
    },
  });
}
