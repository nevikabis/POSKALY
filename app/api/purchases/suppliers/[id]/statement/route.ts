import { withApi } from "@/lib/api/handler";
import { successResponse } from "@/lib/api/response";
import { purchasingViewerOf } from "@/lib/purchasing/purchasing-actor";
import { supplierDocumentStatement } from "@/lib/purchasing/supplier-ledger";

/**
 * GET /api/purchases/suppliers/{id}/statement — the supplier's bills,
 * payments and returns with a running balance. A placeholder: G2's statement
 * reads the postings.
 */
export const GET = withApi<{ id: string }>(
  { auth: "user", permission: "purchasing.view", rateLimit: { action: "purchases:suppliers:statement", preset: "lenient" } },
  async ({ params, session }) => successResponse({ statement: await supplierDocumentStatement(params.id, purchasingViewerOf(session.user)) }),
);
