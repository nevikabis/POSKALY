import { scopeOf } from "@/lib/access/scope";
import { withApi } from "@/lib/api/handler";
import { successResponse } from "@/lib/api/response";
import { customerFeedbackSummary } from "@/lib/customers/feedback";

type Params = { id: string };

/**
 * GET /api/customers/:id/feedback — the customer's Feedback card (CRM 2
 * P47): their answers at the viewer's branches, newest first, with the
 * average and how many were low.
 */
export const GET = withApi<Params>({ auth: "user", permission: "customers.view" }, async ({ params, session }) =>
  successResponse(await customerFeedbackSummary(params.id, scopeOf(session.user))),
);
