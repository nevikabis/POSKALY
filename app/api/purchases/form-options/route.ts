import { withApi } from "@/lib/api/handler";
import { successResponse } from "@/lib/api/response";
import { purchasingViewerOf } from "@/lib/purchasing/purchasing-actor";
import { purchasingFormOptions } from "@/lib/purchasing/purchasing-form-options";

/** GET /api/purchases/form-options — the branches, tax groups, currency and rounding the purchase forms work with. */
export const GET = withApi(
  { auth: "user", permission: "purchasing.view", rateLimit: { action: "purchases:form-options", preset: "lenient" } },
  async ({ session }) => successResponse(await purchasingFormOptions(purchasingViewerOf(session.user))),
);
