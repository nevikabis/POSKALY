import { withApi } from "@/lib/api/handler";
import { successResponse } from "@/lib/api/response";
import { ValidationError } from "@/lib/api/errors";
import { accountingActorOf, assertWholeBusiness } from "@/lib/accounting/accounting-actor";
import { ReopenPeriodSchema } from "@/lib/accounting/accounting-schemas";
import { reopenLatestFiscalPeriod } from "@/lib/accounting/periods";

/** POST /api/accounting/periods/{YYYY-MM}/reopen — reopens the latest close only; journals it redirected stay where they landed. */
export const POST = withApi<{ label: string }>(
  {
    auth: "user",
    permission: "accounting.close_period",
    rateLimit: { action: "accounting:periods:reopen", preset: "moderate" },
    demo: "block-mutations",
  },
  async ({ request, params, session }) => {
    const parsed = ReopenPeriodSchema.safeParse({ label: params.label });
    if (!parsed.success) throw new ValidationError({ label: ["Choose a month"] });
    const actor = accountingActorOf(request, session);
    assertWholeBusiness(actor, "reopen a period");
    const period = await reopenLatestFiscalPeriod(parsed.data.label, { userId: actor.userId, name: actor.name, audit: actor.audit });
    return successResponse({ period });
  },
);
