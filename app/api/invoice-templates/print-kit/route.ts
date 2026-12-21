import { ValidationError } from "@/lib/api/errors";
import { withApi } from "@/lib/api/handler";
import { successResponse } from "@/lib/api/response";
import { categoryPrintKit } from "@/lib/invoice-templates/print-kit";
import { isTemplateCategory } from "@/lib/invoice-templates/types";

/**
 * GET /api/invoice-templates/print-kit?category=receipt|invoice
 *
 * The category's default template and its words (D-P14), or
 * `{ template: null }` when the category prints the standard way (D-P02).
 * For the till, which has its own identity in its snapshot; a stored sale's
 * kit is /api/sales/[id]/print-kit. Reads only.
 */
export const GET = withApi(
  { auth: "user", permission: ["pos.access", "sales.view"], rateLimit: { action: "invoice-templates:print-kit", preset: "lenient" } },
  async ({ request }) => {
    const category = request.nextUrl.searchParams.get("category");
    if (!isTemplateCategory(category)) throw new ValidationError({ category: ["Unknown category"] });
    return successResponse(await categoryPrintKit(category));
  },
);
