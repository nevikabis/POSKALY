import { withApi } from "@/lib/api/handler";
import { successResponse } from "@/lib/api/response";
import { validateBody } from "@/lib/api/validate";
import { accountingActorOf } from "@/lib/accounting/accounting-actor";
import { AccountUpdateSchema } from "@/lib/accounting/accounting-schemas";
import { updateAccount } from "@/lib/accounting/chart";
import type { AccountSubtype } from "@/lib/accounting/account-types";

/**
 * PATCH /api/accounting/accounts/{id} — code, name, description, parent;
 * type while no journal names it; deactivate (refused while it holds a
 * balance, has active children or is mapped in Settings → Accounting).
 */
export const PATCH = withApi<{ id: string }>(
  {
    auth: "user",
    permission: "accounting.manage_accounts",
    // A demo's chart is every visitor's: renaming its accounts would change it for the next one.
    demo: "block-mutations",
    rateLimit: { action: "accounting:accounts:update", preset: "moderate" },
  },
  async ({ request, params, session }) => {
    const { subtype, ...input } = await validateBody(request, AccountUpdateSchema);
    const account = await updateAccount(
      params.id,
      { ...input, ...(subtype !== undefined ? { subtype: subtype as AccountSubtype } : {}) },
      accountingActorOf(request, session),
    );
    return successResponse({ account });
  },
);
