import { withApi } from "@/lib/api/handler";
import { successResponse } from "@/lib/api/response";
import { getProductFormOptions } from "@/lib/products/form-options";

/** GET /api/products/form-options — the editor's reference data in one payload. */
export const GET = withApi(
  {
    auth: "user",
    permission: ["products.view", "products.create", "products.edit"],
    rateLimit: { action: "products:form-options", preset: "lenient" },
  },
  async () => successResponse(await getProductFormOptions()),
);
