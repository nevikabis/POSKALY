import * as z from "zod";
import { withApi } from "@/lib/api/handler";
import { createdResponse, successResponse } from "@/lib/api/response";
import { validateBody, validateQuery } from "@/lib/api/validate";
import { auditCreate, createAuditContext } from "@/lib/audit";
import { assertPromotionsOn } from "@/lib/marketing/promotion-switch";
import { PromotionInputSchema } from "@/lib/marketing/promotions/promotion-rules";
import { createPromotion, listPromotions } from "@/lib/marketing/promotions/promotions";

const ListSchema = z.object({
  status: z.enum(["all", "active", "scheduled", "ended", "inactive"]).optional(),
  search: z.string().trim().max(60).optional(),
  page: z.coerce.number().int().min(1).max(10_000).optional(),
  limit: z.coerce.number().int().min(1).max(100).optional(),
});

/**
 * GET /api/marketing/promotions?status=&search=&page= — the automatic offers,
 * newest first (`marketing.promotions`; 409 `PROMOTIONS_OFF` while the switch
 * is off).
 */
export const GET = withApi({ auth: "user", permission: "marketing.promotions" }, async ({ request }) => {
  await assertPromotionsOn();
  return successResponse(await listPromotions(validateQuery(request, ListSchema)));
});

/**
 * POST /api/marketing/promotions — a new automatic offer: its type and rules,
 * the items it covers and leaves out, the branches, who it is for, its dates,
 * days and hours, and what the receipt calls it (docs/CRM_PLAN.md P38).
 */
export const POST = withApi(
  {
    auth: "user",
    permission: "marketing.promotions",
    rateLimit: { action: "marketing-promotions:create", preset: "moderate" },
    idempotency: { routeId: "marketing.promotions.create" },
  },
  async ({ request, session }) => {
    await assertPromotionsOn();
    const input = await validateBody(request, PromotionInputSchema);
    const promotion = await createPromotion(input, { userId: session.user.id ?? null });
    await auditCreate(
      createAuditContext(request, session),
      "promotion",
      promotion.id,
      { name: promotion.name, type: promotion.type, rules: promotion.rules, startsAt: promotion.startsAt, endsAt: promotion.endsAt, isActive: promotion.isActive },
      promotion.name,
    );
    return createdResponse({ promotion });
  },
);
