import { withApi } from "@/lib/api/handler";
import { portalStatementPdf } from "@/lib/customers/portal";
import { portalFileResponse } from "@/lib/customers/portal-file";

type Params = { token: string };

/**
 * GET /api/portal/:token/statement — the customer's statement from their
 * first document to today, as a PDF (CRM 2 P45). A PDF is a heavy print, so
 * a few a quarter of an hour from one address.
 */
export const GET = withApi<Params>({ rateLimit: { action: "portal:statement", preset: "moderate" } }, async ({ params }) =>
  portalFileResponse(await portalStatementPdf(params.token)),
);
