import { withApi } from "@/lib/api/handler";
import { successResponse } from "@/lib/api/response";
import { validateBody } from "@/lib/api/validate";
import { setFeedbackOptOut } from "@/lib/customers/feedback";
import { FeedbackOptOutBodySchema } from "@/lib/customers/portal-schemas";

type Params = { token: string };

/**
 * POST /api/feedback/:token/opt-out — "Don't ask me again" on the feedback
 * page (CRM 2 P46), or taking it back: the link's customer's
 * `feedback_opt_out`.
 */
export const POST = withApi<Params>({ rateLimit: { action: "feedback:opt-out", preset: "moderate" } }, async ({ request, params }) => {
  const input = await validateBody(request, FeedbackOptOutBodySchema);
  return successResponse(await setFeedbackOptOut(params.token, input.optOut, request));
});
