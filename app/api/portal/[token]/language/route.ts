import { withApi } from "@/lib/api/handler";
import { successResponse } from "@/lib/api/response";
import { validateBody } from "@/lib/api/validate";
import { portalSetLanguage } from "@/lib/customers/portal";
import { PortalLanguageBodySchema } from "@/lib/customers/portal-schemas";

type Params = { token: string };

/**
 * POST /api/portal/:token/language — the language the customer's messages
 * come in, chosen on their own page (CRM 2 P45): one the business serves.
 */
export const POST = withApi<Params>({ rateLimit: { action: "portal:language", preset: "moderate" } }, async ({ request, params }) => {
  const input = await validateBody(request, PortalLanguageBodySchema);
  return successResponse(await portalSetLanguage(params.token, input.language, request));
});
