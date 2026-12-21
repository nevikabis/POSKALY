import { scopeOf } from "@/lib/access/scope";
import { withApi } from "@/lib/api/handler";
import { successResponse } from "@/lib/api/response";
import { validateBody } from "@/lib/api/validate";
import { createAuditContext } from "@/lib/audit";
import { setFeedbackHandled } from "@/lib/customers/feedback";
import { FeedbackHandledBodySchema } from "@/lib/customers/portal-schemas";

type Params = { id: string };

/**
 * PATCH /api/customer-feedback/:id — mark a customer's answer as seen to, or
 * not (CRM 2 P47), at the editor's branches. In the activity log.
 */
export const PATCH = withApi<Params>(
  {
    auth: "user",
    permission: "customers.edit",
    rateLimit: { action: "customers:feedback-handled", preset: "moderate" },
    idempotency: { routeId: "customers.feedbackHandled" },
  },
  async ({ request, params, session }) => {
    const input = await validateBody(request, FeedbackHandledBodySchema);
    return successResponse(
      await setFeedbackHandled(params.id, input.handled, { userId: session.user.id, scope: scopeOf(session.user), audit: createAuditContext(request, session) }),
    );
  },
);
