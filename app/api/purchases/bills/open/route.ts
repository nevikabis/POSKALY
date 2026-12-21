import * as z from "zod";
import { withApi } from "@/lib/api/handler";
import { successResponse } from "@/lib/api/response";
import { validateQuery } from "@/lib/api/validate";
import { purchasingViewerOf } from "@/lib/purchasing/purchasing-actor";
import { recordId } from "@/lib/purchasing/purchasing-schemas";
import { openSupplierBills } from "@/lib/purchasing/supplier-bills";

const QuerySchema = z.object({ supplierId: recordId });

/** GET /api/purchases/bills/open?supplierId= — a supplier's bills with something left to pay, oldest due first. */
export const GET = withApi(
  { auth: "user", permission: "purchasing.pay", rateLimit: { action: "purchases:bills:open", preset: "lenient" } },
  async ({ request, session }) => {
    const { supplierId } = validateQuery(request, QuerySchema);
    return successResponse({ bills: await openSupplierBills(supplierId, purchasingViewerOf(session.user)) });
  },
);
