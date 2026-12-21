import * as z from "zod";
import { withApi } from "@/lib/api/handler";
import { successResponse } from "@/lib/api/response";
import { validateQuery } from "@/lib/api/validate";
import { listLabelItems, MAX_LABEL_PRODUCTS } from "@/lib/products/product-labels";

const LabelQuerySchema = z.object({
  /** Product ids, comma-separated. */
  ids: z.string().trim().min(1).max(MAX_LABEL_PRODUCTS * 25),
});

/** GET /api/products/labels?ids=a,b — what the label studio prints for these products. */
export const GET = withApi(
  { auth: "user", permission: "products.view", rateLimit: { action: "products:labels", preset: "lenient" } },
  async ({ request }) => {
    const { ids } = validateQuery(request, LabelQuerySchema);
    return successResponse({ items: await listLabelItems(ids.split(",").map((id) => id.trim())) });
  },
);
