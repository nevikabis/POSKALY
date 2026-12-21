import { withApi } from "@/lib/api/handler";
import { successResponse } from "@/lib/api/response";
import { validateBody } from "@/lib/api/validate";
import { createAuditContext } from "@/lib/audit";
import { SingleMessageBodySchema, sendCustomerMessage } from "@/lib/marketing/campaign-send";

/**
 * POST /api/marketing/messages — one customer, from their page (CRM P15).
 * `kind` must be chosen: `service` (about their own purchase or account; no
 * consent needed, no unsubscribe line) or `promotional` (an offer: only on a
 * channel they agreed on, never in the quiet hours, within the frequency cap
 * and the daily SMS cap). Each channel answers sent, queued, failed or
 * refused with the reason; every send is in the activity log with its kind.
 */
export const POST = withApi(
  {
    auth: "user",
    permission: "marketing.send",
    rateLimit: { action: "marketing:messages:send", preset: "moderate" },
    idempotency: { routeId: "marketing.messages.send" },
    demo: "block-mutations",
  },
  async ({ request, session }) => {
    const input = await validateBody(request, SingleMessageBodySchema);
    const results = await sendCustomerMessage(input, { userId: session.user.id, audit: createAuditContext(request, session) });
    return successResponse({ results });
  },
);
