import { withApi } from "@/lib/api/handler";
import { successResponse } from "@/lib/api/response";
import { validateBody } from "@/lib/api/validate";
import { portalSetConsent } from "@/lib/customers/portal";
import { PortalConsentBodySchema } from "@/lib/customers/portal-schemas";

type Params = { token: string };

/**
 * POST /api/portal/:token/consent — the customer agrees to offers on a
 * channel, or stops them, on their own page (CRM 2 P45). No sign-in: the
 * sealed link is the key. Answers with the page as it now stands.
 */
export const POST = withApi<Params>({ rateLimit: { action: "portal:consent", preset: "moderate" } }, async ({ request, params }) => {
  const input = await validateBody(request, PortalConsentBodySchema);
  return successResponse(await portalSetConsent(params.token, input, request));
});
