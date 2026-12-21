import { withApi } from "@/lib/api/handler";
import { successResponse } from "@/lib/api/response";
import { validateBody } from "@/lib/api/validate";
import { accountingActorOf } from "@/lib/accounting/accounting-actor";
import { removeBonusLine, setBonusAmount } from "@/lib/hr/bonus";
import { BonusLineSchema } from "@/lib/hr/bonus-schemas";
import { assertHrFeature, assertHrOn } from "@/lib/hr/hr-switch";

type Params = { id: string; lineId: string };

/** PATCH /api/hr/pay-runs/:id/bonus-lines/:lineId — one person's bonus changed on a bonus draft, worked out again. */
export const PATCH = withApi<Params>(
  {
    auth: "user",
    permission: "hr.give_bonus",
    rateLimit: { action: "hr:bonus:lines", preset: "moderate" },
    demo: "allow",
    idempotency: { routeId: "hr.bonus.lines.update" },
  },
  async ({ request, session, params }) => {
    await assertHrOn();
    await assertHrFeature("bonus");
    const body = await validateBody(request, BonusLineSchema);
    return successResponse({ payRun: await setBonusAmount(params.id, params.lineId, body, accountingActorOf(request, session)) });
  },
);

/** DELETE /api/hr/pay-runs/:id/bonus-lines/:lineId — one person taken off a bonus draft. */
export const DELETE = withApi<Params>(
  {
    auth: "user",
    permission: "hr.give_bonus",
    rateLimit: { action: "hr:bonus:lines", preset: "moderate" },
    // A draft's person, not a record the demo keeps: as taking a typed line off a draft.
    demo: "allow",
  },
  async ({ request, session, params }) => {
    await assertHrOn();
    await assertHrFeature("bonus");
    return successResponse({ payRun: await removeBonusLine(params.id, params.lineId, {}, accountingActorOf(request, session)) });
  },
);
