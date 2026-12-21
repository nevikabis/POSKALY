import * as z from "zod";
import { AuthorizationError, RateLimitError, ValidationError } from "@/lib/api/errors";
import { withApi } from "@/lib/api/handler";
import { rateLimitMessage } from "@/lib/api/rate-limit-message";
import { successResponse } from "@/lib/api/response";
import { validateBody } from "@/lib/api/validate";
import { hasPermission } from "@/lib/access/permissions";
import { canAccessLocation, scopeOf } from "@/lib/access/scope";
import { couponRefusalMessage } from "@/lib/marketing/coupons/coupon-messages";
import { CouponRefusedError } from "@/lib/marketing/coupons/coupon-rules";
import { CouponLookupLimitedError, countCouponLookup } from "@/lib/marketing/coupons/coupons";
import { posActorOf } from "@/lib/pos/pos-actor";
import { quoteSaleTotal } from "@/lib/sales/sale-quote";
import { getSettingsLean } from "@/lib/settings/settings-store";

const CheckSchema = z.object({
  code: z.string().trim().min(1, "Enter the coupon's code").max(60),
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
});

/**
 * POST /api/marketing/coupons/check — whether a code applies to these lines
 * and this customer, and what the sale then comes to (lib/sales/sale-quote.ts):
 * the till's "Apply coupon" and the back-office invoice's (W2-B). Whoever may
 * take a sale may apply a coupon (`sales.create`; no `pos.discount`, §4.10),
 * at a branch they work at. A POST so the code never sits in a URL. Counted
 * per person, as gift card lookups are: every check and, tighter, every miss.
 * A refusal answers 400 with `details.couponRefusal` and its sentence in the
 * page's language. Only checks: the use is taken when the sale is saved.
 */
export const POST = withApi(
  { auth: "user", permission: "sales.create", demo: "allow" },
  async ({ request, session }) => {
    const input = await validateBody(request, CheckSchema);
    const { operator } = await posActorOf(request, session);
    // A colleague switched in at the till checks with their own rights and branches, as the sale is taken.
    if (!hasPermission(operator.permissions, "sales.create")) throw new AuthorizationError();
    const scope = scopeOf({ isOwner: operator.isOwner, locationIds: operator.locationIds, registerIds: operator.registerIds });
    if (!canAccessLocation(scope, input.locationId)) throw new AuthorizationError("You do not have access to this branch");
    try {
      await countCouponLookup(operator.id, "lookups");
      return successResponse(
        await quoteSaleTotal({
          locationId: input.locationId,
          customerId: input.customerId ?? null,
          lines: input.lines,
          permissions: operator.permissions,
          couponCode: input.code,
          lookupActorId: operator.id,
        }),
      );
    } catch (error) {
      if (error instanceof CouponLookupLimitedError) {
        throw new RateLimitError(await rateLimitMessage(request, error.retryAfter), error.retryAfter);
      }
      if (error instanceof CouponRefusedError) {
        const currency = (await getSettingsLean()).general?.defaultCurrency || "USD";
        const refused = new ValidationError({ code: [await couponRefusalMessage(request, error, currency)] });
        refused.message = refused.errors.code![0]!;
        refused.details = error.details;
        throw refused;
      }
      throw error;
    }
  },
);
