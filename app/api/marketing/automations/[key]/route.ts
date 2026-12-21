import { withApi } from "@/lib/api/handler";
import { NotFoundError } from "@/lib/api/errors";
import { successResponse } from "@/lib/api/response";
import { validateBody } from "@/lib/api/validate";
import { createAuditContext } from "@/lib/audit";
import { AutomationKeySchema, AutomationPatchSchema, updateAutomation } from "@/lib/marketing/automations";

type Params = { key: string };

/**
 * PATCH /api/marketing/automations/:key — switch one automatic message on or
 * off, or change its channels, template, hour or days and segment
 * (`marketing.manage`). Switching on needs an offer template with words for
 * each channel and SMS or email set up (409 otherwise, as a campaign).
 */
export const PATCH = withApi<Params>(
  {
    auth: "user",
    permission: "marketing.manage",
    rateLimit: { action: "marketing:automations:update", preset: "moderate" },
    idempotency: { routeId: "marketing.automations.update" },
    // Switched on, it sends by itself: a demo keeps them as the demo shop has them.
    demo: "block-mutations",
  },
  async ({ request, session, params }) => {
    const key = AutomationKeySchema.safeParse(params.key);
    if (!key.success) throw new NotFoundError("Automation");
    const body = await validateBody(request, AutomationPatchSchema);
    const automation = await updateAutomation(key.data, body, { userId: session.user.id, audit: createAuditContext(request, session) });
    return successResponse({ automation });
  },
);
