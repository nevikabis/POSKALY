import { withApi } from "@/lib/api/handler";
import { successResponse } from "@/lib/api/response";
import { validatePartialBody } from "@/lib/api/validate";
import { auditUpdate, createAuditContext } from "@/lib/audit";
import { CouponPatchSchema } from "@/lib/marketing/coupons/coupon-rules";
import { getCoupon, updateCoupon, type CouponView } from "@/lib/marketing/coupons/coupons";
import { assertCouponsOn } from "@/lib/marketing/coupon-switch";

type Params = { id: string };

/** What the Activity log compares: the coupon's own fields, not its uses. */
function auditFields(coupon: CouponView): Record<string, unknown> {
  const { code, name, type, value, minSpend, maxDiscount, startsAt, endsAt, totalLimit, perCustomerLimit, eligibility, isActive } = coupon;
  return { code, name, type, value, minSpend, maxDiscount, startsAt, endsAt, totalLimit, perCustomerLimit, eligibility, isActive };
}

/** GET /api/marketing/coupons/:id — one coupon with its uses (`marketing.coupons`). */
export const GET = withApi<Params>({ auth: "user", permission: "marketing.coupons" }, async ({ params }) => {
  await assertCouponsOn();
  return successResponse({ coupon: await getCoupon(params.id) });
});

/**
 * PATCH /api/marketing/coupons/:id — change a coupon, or switch it off
 * (`isActive: false`; a used coupon is never deleted). Its past uses keep
 * what they took off.
 */
export const PATCH = withApi<Params>(
  {
    auth: "user",
    permission: "marketing.coupons",
    rateLimit: { action: "marketing-coupons:update", preset: "moderate" },
    idempotency: { routeId: "marketing.coupons.update" },
  },
  async ({ request, session, params }) => {
    await assertCouponsOn();
    const patch = await validatePartialBody(request, CouponPatchSchema);
    const { before, after } = await updateCoupon(params.id, patch);
    await auditUpdate(createAuditContext(request, session), "coupon", after.id, auditFields(before), auditFields(after), after.code ?? after.name);
    return successResponse({ coupon: after });
  },
);
