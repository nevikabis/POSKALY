import * as z from "zod";
import { withApi } from "@/lib/api/handler";
import { successResponse } from "@/lib/api/response";
import { validateQuery } from "@/lib/api/validate";
import { findProductByCode } from "@/lib/products/code-lookup";

const LookupQuerySchema = z.object({
  code: z.string().trim().min(1).max(100),
  /** Include drafts (the back office looking a code up); the till sells active ones only. */
  all: z.enum(["1", "true"]).optional(),
});

/**
 * GET /api/products/lookup?code= — a scanned or typed code → its product and
 * variant: `matched`, `none`, or `multiple` (a SKU two products share).
 */
export const GET = withApi(
  { auth: "user", permission: "products.view", rateLimit: { action: "products:lookup", preset: "lenient" } },
  async ({ request }) => {
    const { code, all } = validateQuery(request, LookupQuerySchema);
    return successResponse(await findProductByCode(code, all ? { statuses: ["active", "draft"] } : {}));
  },
);
