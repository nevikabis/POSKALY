import { withApi } from "@/lib/api/handler";
import { createdResponse } from "@/lib/api/response";
import { validateBody } from "@/lib/api/validate";
import { accountingActorOf } from "@/lib/accounting/accounting-actor";
import { MoneyAccountSchema } from "@/lib/accounting/money-schemas";
import { createMoneyAccount } from "@/lib/banking/cash-bank";

/**
 * POST /api/accounting/cash-bank/accounts — a new bank or cash account in the
 * chart; a cash account can be made a branch's cash in the same step
 * (`settings.accounting`). The chart's rules: the whole business only.
 */
export const POST = withApi(
  {
    auth: "user",
    permission: "accounting.manage_accounts",
    rateLimit: { action: "accounting:cash-bank:create", preset: "moderate" },
    // Demo: the chart of accounts is the business's setup (as accounts and periods are).
    demo: "block-mutations",
    idempotency: { routeId: "accounting.cash-bank.create" },
  },
  async ({ request, session }) => {
    const body = await validateBody(request, MoneyAccountSchema);
    return createdResponse({ account: await createMoneyAccount(body, accountingActorOf(request, session)) });
  },
);
