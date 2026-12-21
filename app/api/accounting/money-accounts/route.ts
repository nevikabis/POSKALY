import { NotFoundError } from "@/lib/api/errors";
import { withApi } from "@/lib/api/handler";
import { successResponse } from "@/lib/api/response";
import { validateQuery } from "@/lib/api/validate";
import { defaultMoneyAccountId, moneyAccountOptions } from "@/lib/accounting/money-accounts";
import { canAccessLocation, scopeOf } from "@/lib/access/scope";
import { MoneyAccountOptionsQuerySchema } from "@/lib/accounting/money-schemas";

/**
 * GET /api/accounting/money-accounts[?transit=1][&defaultsFor=<branch>] — the
 * active cash and bank accounts a receipt, a payment, an expense or a transfer
 * may name (with the till's cash in transit for money paid out or moved).
 * Names and codes only. With `defaultsFor`, also the account that branch's
 * cash and its bank money land in when none is picked (`defaults`), so a
 * form can show it before saving. Someone limited to some branches is
 * offered only their branches' cash (and the banks), and asks the defaults of
 * their own branches only: another branch's is a 404, as its documents are.
 */
export const GET = withApi(
  {
    auth: "user",
    permission: ["sales.receipt", "purchasing.pay", "accounting.expenses", "accounting.transfers", "accounting.view"],
    rateLimit: { action: "accounting:money-accounts", preset: "lenient" },
  },
  async ({ request, session }) => {
    const { transit, defaultsFor } = validateQuery(request, MoneyAccountOptionsQuerySchema);
    const scope = scopeOf(session.user);
    if (defaultsFor && !canAccessLocation(scope, defaultsFor)) throw new NotFoundError("Branch");
    const [accounts, defaults] = await Promise.all([
      moneyAccountOptions({ scope, withTransit: transit }),
      defaultsFor
        ? Promise.all([defaultMoneyAccountId("cash", defaultsFor), defaultMoneyAccountId("bank", defaultsFor)]).then(([cash, bank]) => ({ cash, bank }))
        : null,
    ]);
    return successResponse({ accounts, ...(defaults ? { defaults } : {}) });
  },
);
