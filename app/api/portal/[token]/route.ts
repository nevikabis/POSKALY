import { withApi } from "@/lib/api/handler";
import { successResponse } from "@/lib/api/response";
import { portalView } from "@/lib/customers/portal";

type Params = { token: string };

/**
 * GET /api/portal/:token — what the customer's own page shows (CRM 2 P45):
 * points, dues, receipts, store credit, consent and language. No sign-in: the
 * sealed link is the key. A link out of date, revoked, or of an archived
 * customer answers `{ valid: false }`.
 */
export const GET = withApi<Params>({ rateLimit: { action: "portal:read", preset: "lenient" } }, async ({ params }) =>
  successResponse(await portalView(params.token)),
);
