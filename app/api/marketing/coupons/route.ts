import * as z from "zod";
import { withApi } from "@/lib/api/handler";
import { createdResponse, successResponse } from "@/lib/api/response";
import { validateBody, validateQuery } from "@/lib/api/validate";
import { auditCreate, createAuditContext } from "@/lib/audit";
import { CouponInputSchema } from "@/lib/marketing/coupons/coupon-rules";
import { createCoupon, listCoupons } from "@/lib/marketing/coupons/coupons";
import { assertCouponsOn } from "@/lib/marketing/coupon-switch";

const ListSchema = z.object({
  status: z.enum(["all", "active", "scheduled", "expired", "used_up", "inactive"]).optional(),
  search: z.string().trim().max(60).optional(),
  page: z.coerce.number().int().min(1).max(10_000).optional(),
  limit: z.coerce.number().int().min(1).max(100).optional(),
});

/**
 * GET /api/marketing/coupons?status=&search=&page= — the coupons, newest
 * first, each with its uses still standing and what they took off
 * (`marketing.coupons`; 409 `COUPONS_OFF` while the switch is off).
 */
export const GET = withApi({ auth: "user", permission: "marketing.coupons" }, async ({ request }) => {
  await assertCouponsOn();
  return successResponse(await listCoupons(validateQuery(request, ListSchema)));
});

/**
 * POST /api/marketing/coupons — a new coupon: a percent or an amount off the
 * sale, its shared code (unique among every coupon's codes), dates, minimum,
 * limits and who may use it (docs/CRM_PLAN.md §4.10).
 */
export const POST = withApi(
  {
    auth: "user",
    permission: "marketing.coupons",
    rateLimit: { action: "marketing-coupons:create", preset: "moderate" },
    idempotency: { routeId: "marketing.coupons.create" },
  },
  async ({ request, session }) => {
    await assertCouponsOn();
    const input = await validateBody(request, CouponInputSchema);
    const coupon = await createCoupon(input, { userId: session.user.id ?? null });
    await auditCreate(
      createAuditContext(request, session),
      "coupon",
      coupon.id,
      { code: coupon.code, type: coupon.type, value: coupon.value, eligibility: coupon.eligibility },
      coupon.code ?? coupon.name,
    );
    return createdResponse({ coupon });
  },
);
