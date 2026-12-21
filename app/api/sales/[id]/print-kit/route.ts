import { ValidationError } from "@/lib/api/errors";
import { withApi } from "@/lib/api/handler";
import { successResponse } from "@/lib/api/response";
import { salePrintKit } from "@/lib/invoice-templates/print-kit";
import { isTemplateCategory, isTemplateLocale } from "@/lib/invoice-templates/types";
import { loadAccessibleSale, saleViewerOf } from "@/lib/sales/sale-access";

/**
 * GET /api/sales/[id]/print-kit?category=invoice|receipt[&locale=]
 *
 * What printing this sale with a template needs besides the sale itself
 * (D-P14): the category's default, the identity of the sale's branch, the
 * customer's contact lines, and the words — in `locale` when asked (the
 * editor's preview of a design in that language), else in the default's.
 * `{ template: null }` when the category prints the standard way (D-P02) and
 * no `locale` was asked for.
 *
 * `sales.view`, inside the viewer's branches: a sale at a branch the viewer
 * cannot see is a 404, as on GET /api/sales/[id]. Reads only.
 */
export const GET = withApi<{ id: string }>(
  { auth: "user", permission: "sales.view", rateLimit: { action: "sales:read", preset: "lenient" } },
  async ({ request, params, session }) => {
    const query = request.nextUrl.searchParams;
    const category = query.get("category") ?? "invoice";
    if (!isTemplateCategory(category)) throw new ValidationError({ category: ["Unknown category"] });
    const locale = query.get("locale");
    if (locale !== null && !isTemplateLocale(locale)) throw new ValidationError({ locale: ["Unknown language"] });
    const sale = await loadAccessibleSale(params.id, saleViewerOf(session.user).scope);
    return successResponse(await salePrintKit(sale, category, locale ? { locale } : {}));
  },
);
