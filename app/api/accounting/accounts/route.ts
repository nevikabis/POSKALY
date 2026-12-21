import { withApi } from "@/lib/api/handler";
import { createdResponse, successResponse } from "@/lib/api/response";
import { validateBody } from "@/lib/api/validate";
import { accountingActorOf, accountingViewerOf } from "@/lib/accounting/accounting-actor";
import { AccountCreateSchema } from "@/lib/accounting/accounting-schemas";
import { createAccount, listChart } from "@/lib/accounting/chart";
import type { AccountSubtype } from "@/lib/accounting/account-types";

/** GET /api/accounting/accounts — the chart, with each account's balance in the caller's branches. */
export const GET = withApi(
  { auth: "user", permission: "accounting.view", rateLimit: { action: "accounting:accounts:list", preset: "lenient" } },
  async ({ session }) => successResponse({ accounts: await listChart(accountingViewerOf(session.user)) }),
);

/** POST /api/accounting/accounts — a custom account under a type (and optionally a parent of that type). */
export const POST = withApi(
  {
    auth: "user",
    permission: "accounting.manage_accounts",
    // A demo's chart is every visitor's: renaming its accounts would change it for the next one.
    demo: "block-mutations",
    rateLimit: { action: "accounting:accounts:create", preset: "moderate" },
    idempotency: { routeId: "accounting.accounts.create" },
  },
  async ({ request, session }) => {
    const input = await validateBody(request, AccountCreateSchema);
    const account = await createAccount({ ...input, subtype: input.subtype as AccountSubtype }, accountingActorOf(request, session));
    return createdResponse({ account });
  },
);
