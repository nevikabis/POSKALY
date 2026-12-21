import { withApi } from "@/lib/api/handler";
import { successResponse } from "@/lib/api/response";
import { accountingActorOf } from "@/lib/accounting/accounting-actor";
import { sendCustomerReminder } from "@/lib/receivables/customer-notices";
import { CUSTOMER_SEND_PERMISSIONS } from "@/lib/receivables/customer-send-rules";

/**
 * POST /api/accounting/receivables/customers/{id}/reminder — Money review C2
 * item 4: the payment reminder sent to the customer now, on every channel
 * that reaches them (the automatic reminder's own message). One an hour per
 * customer; audited. 400 `CUSTOMER_SEND_BLOCKED` (details.reason) when it
 * cannot work, 429 `CUSTOMER_SEND_LIMITED`, 503 `CUSTOMER_SEND_FAILED`.
 */
export const POST = withApi<{ id: string }>(
  { auth: "user", permission: [...CUSTOMER_SEND_PERMISSIONS], rateLimit: { action: "accounting:customer-send", preset: "moderate" }, demo: "block-mutations" },
  async ({ request, params, session }) => successResponse({ sent: await sendCustomerReminder(params.id, accountingActorOf(request, session)) }),
);
