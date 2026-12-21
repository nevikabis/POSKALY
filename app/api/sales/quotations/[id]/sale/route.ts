import { withApi } from "@/lib/api/handler";
import { successResponse } from "@/lib/api/response";
import { scopeOf } from "@/lib/access/scope";
import { quotationForSale } from "@/lib/sales/quotations/quotation-convert";
import { getSettingsLean } from "@/lib/settings/settings-store";

/**
 * GET /api/sales/quotations/{id}/sale — the cart a sale made from this quotation starts from, for the
 * back-office form and the till (docs/QUOTATION_PLAN.md §4.4, P1, P4): its lines at the quoted or today's
 * prices, its customer and discount, the totals as quoted and as they sell today, and the warnings.
 * `quotations.convert` with `sales.create`, at a branch the user works at; 404 while quotations are off.
 */
export const GET = withApi<{ id: string }>(
  { auth: "user", permission: "quotations.convert", rateLimit: { action: "sales:quotations:sale", preset: "lenient" } },
  async ({ params, session }) => {
    const user = session.user;
    const viewer = {
      id: user.id,
      isOwner: user.isOwner === true,
      permissions: user.permissions ?? [],
      scope: scopeOf({ isOwner: user.isOwner === true, locationIds: user.locationIds ?? [], registerIds: user.registerIds ?? [] }),
    };
    return successResponse(await quotationForSale(params.id, viewer, { settings: await getSettingsLean() }));
  },
);
