import { withApi } from "@/lib/api/handler";
import { successResponse } from "@/lib/api/response";
import { validateQuery } from "@/lib/api/validate";
import { billableReceiptLines } from "@/lib/purchasing/goods-receipts";
import { purchasingViewerOf } from "@/lib/purchasing/purchasing-actor";
import { BillableQuerySchema } from "@/lib/purchasing/purchasing-schemas";

/** GET /api/purchases/receipts/billable?supplierId=&locationId= — receipt lines a supplier can still bill at a branch. */
export const GET = withApi(
  { auth: "user", permission: "purchasing.bill", rateLimit: { action: "purchases:receipts:billable", preset: "lenient" } },
  async ({ request, session }) =>
    successResponse({ lines: await billableReceiptLines(validateQuery(request, BillableQuerySchema), purchasingViewerOf(session.user)) }),
);
