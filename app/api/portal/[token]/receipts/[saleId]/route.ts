import { withApi } from "@/lib/api/handler";
import { portalReceiptPdf } from "@/lib/customers/portal";
import { portalFileResponse } from "@/lib/customers/portal-file";

type Params = { token: string; saleId: string };

/**
 * GET /api/portal/:token/receipts/:saleId — one of the customer's receipts as
 * a PDF, as the till's slip prints it (CRM 2 P45). Only a sale of the link's
 * customer: any other answers 404.
 */
export const GET = withApi<Params>({ rateLimit: { action: "portal:receipt", preset: "moderate" } }, async ({ params }) =>
  portalFileResponse(await portalReceiptPdf(params.token, params.saleId)),
);
