import * as z from "zod";
import { AuthorizationError } from "@/lib/api/errors";
import { withApi } from "@/lib/api/handler";
import { successResponse } from "@/lib/api/response";
import { validateBody } from "@/lib/api/validate";
import { canAccessLocation, scopeOf } from "@/lib/access/scope";
import { quoteSaleTotal } from "@/lib/sales/sale-quote";

const QuoteSchema = z.object({
  locationId: z.string().trim().min(1, "Choose a branch"),
  customerId: z.string().trim().min(1).nullish(),
  lines: z
    .array(
      z.object({
        productId: z.string().trim().min(1),
        variantId: z.string().trim().min(1).nullish(),
        qty: z.number().positive(),
        price: z.number().min(0).nullish(),
        lineDiscount: z.object({ type: z.enum(["percent", "amount"]), value: z.number().min(0) }).nullish(),
      }),
    )
    .min(1)
    .max(200),
  /** The sale-wide discount, as a quotation's form shows it (its reason and the right to give it are asked on save). */
  discount: z.object({ type: z.enum(["percent", "amount"]), value: z.number().min(0) }).nullish(),
});

/**
 * POST /api/sales/quote — what the server will charge for a back-office
 * invoice's lines (lib/sales/sale-quote.ts), so the form caps points as the
 * server checks them on save (`sales.create`, at a branch the user works at).
 * A quotation's form reads its totals here too (`quotations.create`), its
 * discounts included (docs/QUOTATION_PLAN.md §4.7).
 */
export const POST = withApi(
  { auth: "user", permission: ["sales.create", "quotations.create"], rateLimit: { action: "sales:quote", preset: "lenient" } },
  async ({ request, session }) => {
    const input = await validateBody(request, QuoteSchema);
    if (!canAccessLocation(scopeOf(session.user), input.locationId)) throw new AuthorizationError("You do not have access to this branch");
    return successResponse(
      await quoteSaleTotal({ locationId: input.locationId, customerId: input.customerId ?? null, lines: input.lines, discount: input.discount ?? null, permissions: session.user.permissions ?? [] }),
    );
  },
);
