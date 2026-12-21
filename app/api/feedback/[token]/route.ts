import { withApi } from "@/lib/api/handler";
import { successResponse } from "@/lib/api/response";
import { validateBody } from "@/lib/api/validate";
import { feedbackPage, submitFeedback } from "@/lib/customers/feedback";
import { FeedbackAnswerBodySchema } from "@/lib/customers/portal-schemas";

type Params = { token: string };

/**
 * GET /api/feedback/:token — the sale a feedback link is for, and the answer
 * already given (CRM 2 P46). Changes nothing.
 */
export const GET = withApi<Params>({ rateLimit: { action: "feedback:read", preset: "lenient" } }, async ({ params }) =>
  successResponse(await feedbackPage(params.token)),
);

/**
 * POST /api/feedback/:token — the customer's rating (1–5) and an optional
 * comment, once a sale. A low one tells the branch's managers and makes a
 * follow-up task (P47). Refused with 409 `FEEDBACK_CLOSED` while the business
 * has switched the asking off.
 */
export const POST = withApi<Params>({ rateLimit: { action: "feedback:answer", preset: "moderate" } }, async ({ request, params }) => {
  const input = await validateBody(request, FeedbackAnswerBodySchema);
  return successResponse(await submitFeedback(params.token, input, request));
});
