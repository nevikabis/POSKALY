import { withApi } from "@/lib/api/handler";
import { createdResponse } from "@/lib/api/response";
import { validateBody } from "@/lib/api/validate";
import { accountingActorOf } from "@/lib/accounting/accounting-actor";
import { requestKeyOf } from "@/lib/accounting/money-docs";
import { createBonusRun } from "@/lib/hr/bonus";
import { BonusRunCreateSchema } from "@/lib/hr/bonus-schemas";
import { assertHrFeature, assertHrOn } from "@/lib/hr/hr-switch";

/** POST /api/hr/bonus/runs — a draft bonus pay run from its preview and the changes made to it; the same Idempotency-Key makes it once. */
export const POST = withApi(
  {
    auth: "user",
    permission: "hr.give_bonus",
    rateLimit: { action: "hr:bonus:runs:create", preset: "moderate" },
    // Demo (P38): a draft posts nothing, as a monthly one.
    demo: "allow",
    idempotency: { routeId: "hr.bonus.runs.create", required: true },
  },
  async ({ request, session }) => {
    await assertHrOn();
    await assertHrFeature("bonus");
    const body = await validateBody(request, BonusRunCreateSchema);
    const payRun = await createBonusRun({ ...body, requestKey: requestKeyOf(session.user.id, request.headers.get("idempotency-key")) }, accountingActorOf(request, session));
    return createdResponse({ payRun });
  },
);
