import { withApi } from "@/lib/api/handler";
import { createdResponse, successResponse } from "@/lib/api/response";
import { validateBody, validateQuery } from "@/lib/api/validate";
import { accountingActorOf, accountingViewerOf } from "@/lib/accounting/accounting-actor";
import { CustomerWriteOffListQuerySchema, CustomerWriteOffSchema } from "@/lib/accounting/money-schemas";
import { requestKeyOf } from "@/lib/accounting/money-docs";
import { listCustomerWriteOffs, writeOffCustomerDues } from "@/lib/receivables/customer-write-offs";

/** GET /api/accounting/write-offs?customerId= — Money review gap 1: a customer's write-offs at the viewer's branches, newest first. */
export const GET = withApi(
  { auth: "user", permission: ["accounting.view", "sales.receipt"], rateLimit: { action: "accounting:write-offs:list", preset: "lenient" } },
  async ({ request, session }) => {
    const { customerId } = validateQuery(request, CustomerWriteOffListQuerySchema);
    return successResponse({ writeOffs: await listCustomerWriteOffs(customerId, accountingViewerOf(session.user)) });
  },
);

/**
 * POST /api/accounting/write-offs — Money review gap 1: writes off open dues
 * of a customer that will never be paid (a bad debt), with the reason. The
 * same Idempotency-Key writes off once.
 */
export const POST = withApi(
  {
    auth: "user",
    permission: "accounting.write_off",
    rateLimit: { action: "accounting:write-offs:create", preset: "moderate" },
    idempotency: { routeId: "accounting.write-offs.create", required: true },
  },
  async ({ request, session }) => {
    const body = await validateBody(request, CustomerWriteOffSchema);
    const writeOff = await writeOffCustomerDues(body, accountingActorOf(request, session), requestKeyOf(session.user.id, request.headers.get("idempotency-key")));
    return createdResponse({ writeOff });
  },
);
