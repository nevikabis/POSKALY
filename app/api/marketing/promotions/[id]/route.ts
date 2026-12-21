import { withApi } from "@/lib/api/handler";
import { successResponse } from "@/lib/api/response";
import { validatePartialBody } from "@/lib/api/validate";
import { auditUpdate, createAuditContext } from "@/lib/audit";
import { assertPromotionsOn } from "@/lib/marketing/promotion-switch";
import { PromotionPatchSchema } from "@/lib/marketing/promotions/promotion-rules";
import { getPromotion, updatePromotion, type PromotionView } from "@/lib/marketing/promotions/promotions";

type Params = { id: string };

/** What the Activity log compares: the offer's own fields, not its status. */
function auditFields(promotion: PromotionView): Record<string, unknown> {
  const { name, type, rules, targets, excludes, locationIds, eligibility, startsAt, endsAt, schedule, receiptLabel, isActive } = promotion;
  return { name, type, rules, targets, excludes, locationIds, eligibility, startsAt, endsAt, schedule, receiptLabel, isActive };
}

/** GET /api/marketing/promotions/:id — one automatic offer (`marketing.promotions`). */
export const GET = withApi<Params>({ auth: "user", permission: "marketing.promotions" }, async ({ params }) => {
  await assertPromotionsOn();
  return successResponse({ promotion: await getPromotion(params.id) });
});

/**
 * PATCH /api/marketing/promotions/:id — change an offer, or end it early
 * (`isActive: false`; an offer is never deleted, its sales name it). Sales
 * already taken keep what it took off.
 */
export const PATCH = withApi<Params>(
  {
    auth: "user",
    permission: "marketing.promotions",
    rateLimit: { action: "marketing-promotions:update", preset: "moderate" },
    idempotency: { routeId: "marketing.promotions.update" },
  },
  async ({ request, session, params }) => {
    await assertPromotionsOn();
    const patch = await validatePartialBody(request, PromotionPatchSchema);
    const { before, after } = await updatePromotion(params.id, patch);
    await auditUpdate(createAuditContext(request, session), "promotion", after.id, auditFields(before), auditFields(after), after.name);
    return successResponse({ promotion: after });
  },
);
