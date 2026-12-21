import { withApi } from "@/lib/api/handler";
import { successResponse } from "@/lib/api/response";
import { validateBody } from "@/lib/api/validate";
import { accountingActorOf } from "@/lib/accounting/accounting-actor";
import { StatementQuerySchema } from "@/lib/accounting/money-schemas";
import { sendCustomerStatement } from "@/lib/receivables/customer-notices";
import { CUSTOMER_SEND_PERMISSIONS } from "@/lib/receivables/customer-send-rules";

/**
 * POST /api/accounting/receivables/customers/{id}/statement {from?, to?} —
 * Money review C2 item 4: the customer's statement for those business days
 * (none: from the first document to today), emailed to them as a PDF. A few
 * an hour per customer; audited. 400 `CUSTOMER_SEND_BLOCKED` without email,
 * 429 `CUSTOMER_SEND_LIMITED`, 503 `PDF_UNAVAILABLE` or `CUSTOMER_SEND_FAILED`.
 */
export const POST = withApi<{ id: string }>(
  { auth: "user", permission: [...CUSTOMER_SEND_PERMISSIONS], rateLimit: { action: "accounting:customer-send", preset: "moderate" }, demo: "block-mutations" },
  async ({ request, params, session }) => {
    const { from, to } = await validateBody(request, StatementQuerySchema);
    return successResponse({ sent: await sendCustomerStatement(params.id, { fromDay: from ?? null, toDay: to ?? null }, accountingActorOf(request, session)) });
  },
);
