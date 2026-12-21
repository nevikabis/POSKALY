import { withApi } from "@/lib/api/handler";
import { successResponse } from "@/lib/api/response";
import { unsubscribeByToken, unsubscribeState } from "@/lib/marketing/unsubscribe";

type Params = { token: string };

/**
 * GET /api/unsubscribe/:token — where the link's customer stands. Changes
 * nothing: a mail scanner that follows every link must not unsubscribe
 * anyone.
 */
export const GET = withApi<Params>({ rateLimit: { action: "unsubscribe:read", preset: "moderate" } }, async ({ params }) =>
  successResponse(await unsubscribeState(params.token)),
);

/**
 * POST /api/unsubscribe/:token — no more offers on the link's channel (CRM
 * P17). The unsubscribe page posts here, and so does a mail client's
 * one-click "Unsubscribe" (`List-Unsubscribe-Post: List-Unsubscribe=One-Click`,
 * RFC 8058), whatever its body. No sign-in: the sealed token is the key.
 */
export const POST = withApi<Params>({ rateLimit: { action: "unsubscribe", preset: "moderate" } }, async ({ request, params }) =>
  successResponse(await unsubscribeByToken(params.token, request)),
);
