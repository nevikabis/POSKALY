import { ValidationError } from "@/lib/api/errors";
import { withApi } from "@/lib/api/handler";
import { successResponse } from "@/lib/api/response";
import { posActorOf } from "@/lib/pos/pos-actor";
import { balanceRefundableFor, refundMethodsFor, returnNeedsTradeInExchange, serialReturnOptions } from "@/lib/sales/return-sale";
import { loadAccessibleSale } from "@/lib/sales/sale-access";

/**
 * GET /api/pos/returns/options?saleId= — what of a counter sale can come
 * back (each line's remaining quantity and what one unit refunds; each combo
 * whole, with its parts) and how this cashier can give the money back.
 */
export const GET = withApi(
  { auth: "user", permission: "pos.access", rateLimit: { action: "pos:returns:read", preset: "lenient" } },
  async ({ request, session }) => {
    const actor = await posActorOf(request, session);
    const saleId = new URL(request.url).searchParams.get("saleId")?.trim();
    if (!saleId) throw new ValidationError("Choose a sale");
    const sale = await loadAccessibleSale(saleId, actor.viewer.scope);
    return successResponse({
      saleId: String(sale._id),
      number: sale.number,
      status: sale.status,
      currency: sale.currency,
      total: sale.total,
      returnedTotal: sale.returnedTotal,
      due: sale.due,
      customerId: sale.customerId ? String(sale.customerId) : null,
      customerName: sale.customerName ?? "",
      ...(await serialReturnOptions(sale)),
      tradeInExchangeOnly: sale.status !== "voided" && await returnNeedsTradeInExchange(sale),
      refundMethods: sale.status === "voided" ? [] : await refundMethodsFor(sale, actor.operator, "pos"),
      // L1: what goes back to store credit, a gift card or points before the chosen method.
      balanceRefundable: sale.status === "voided" ? [] : await balanceRefundableFor(sale),
    });
  },
);
