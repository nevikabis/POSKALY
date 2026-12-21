import { withApi } from "@/lib/api/handler";
import { successResponse } from "@/lib/api/response";
import { resubscribeByToken } from "@/lib/marketing/unsubscribe";

type Params = { token: string };

/**
 * POST /api/unsubscribe/:token/resubscribe — the unsubscribe page's "Subscribe
 * again": offers on the link's channel once more. No note is needed: the
 * customer did it themselves (CRM §4.2 rule 3).
 */
export const POST = withApi<Params>({ rateLimit: { action: "unsubscribe:resubscribe", preset: "moderate" } }, async ({ request, params }) =>
  successResponse(await resubscribeByToken(params.token, request)),
);
