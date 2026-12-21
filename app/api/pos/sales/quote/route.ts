import * as z from "zod";
import { withApi } from "@/lib/api/handler";
import { successResponse } from "@/lib/api/response";
import { validateBody } from "@/lib/api/validate";
import { posActorOf } from "@/lib/pos/pos-actor";
import { loadTillRegister } from "@/lib/pos/register-session";
import { quoteSaleTotal } from "@/lib/sales/sale-quote";
import { SaleDiscountInputSchema, SaleLineInputSchema } from "@/lib/sales/sale-schemas";
import { MAX_SALE_LINES } from "@/lib/sales/sale-types";
import { freeGoodsHintsForCart } from "@/lib/wholesale/schemes/schemes";

const QuoteSchema = z.object({
  registerId: z.string().min(1).max(64),
  customerId: z.string().min(1).max(64).nullable().optional(),
  discount: SaleDiscountInputSchema.nullable().optional(),
  priced: z.boolean().optional(),
  lines: z.array(SaleLineInputSchema).min(1).max(MAX_SALE_LINES),
  freeGoodsLines: z.array(SaleLineInputSchema.pick({ productId: true, qty: true })).max(MAX_SALE_LINES).optional(),
});

export const POST = withApi(
  { auth: "user", permission: "pos.access", rateLimit: { action: "pos:sales:quote", preset: "lenient" } },
  async ({ request, session }) => {
    const input = await validateBody(request, QuoteSchema);
    const { operator } = await posActorOf(request, session);
    const { locationId } = await loadTillRegister(input.registerId, operator);
    const hintLines = input.freeGoodsLines ?? input.lines;
    const [quote, freeGoods] = await Promise.all([
      input.priced === false ? null : quoteSaleTotal({
        channel: "pos",
        locationId,
        customerId: input.customerId,
        lines: input.lines,
        discount: input.discount,
        permissions: operator.permissions,
      }),
      hintLines.length ? freeGoodsHintsForCart(locationId, hintLines) : [],
    ]);
    return successResponse({ ...(quote ?? {}), freeGoods });
  },
);
