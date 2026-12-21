import { withApi } from "@/lib/api/handler";
import { successResponse } from "@/lib/api/response";
import { validateBody } from "@/lib/api/validate";
import { accountingActorOf } from "@/lib/accounting/accounting-actor";
import { ReverseSchema } from "@/lib/accounting/money-schemas";
import { reverseOpeningDue } from "@/lib/accounting/opening-dues";

/** POST /api/accounting/opening-dues/{id}/reverse — a wrong opening due taken back (only while nothing paid it), then entered again. Once. */
export const POST = withApi<{ id: string }>(
  {
    auth: "user",
    permission: "accounting.journal",
    rateLimit: { action: "accounting:opening-dues:reverse", preset: "moderate" },
    idempotency: { routeId: "accounting.opening-dues.reverse", required: true },
  },
  async ({ request, params, session }) => {
    const body = await validateBody(request, ReverseSchema);
    return successResponse({ openingDue: await reverseOpeningDue(params.id, body, accountingActorOf(request, session)) });
  },
);
