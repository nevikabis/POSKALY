import { withApi } from "@/lib/api/handler";
import { successResponse } from "@/lib/api/response";
import { hasPermission } from "@/lib/access/permissions";
import { accountingViewerOf, seesWholeBusiness } from "@/lib/accounting/accounting-actor";
import { visibleBranches } from "@/lib/accounting/accounting-options";
import { moneyAccountOptions } from "@/lib/accounting/money-accounts";
import { accountingContext } from "@/lib/accounting/accounting-context";
import { expenseCategories } from "@/lib/expenses/expense-categories";
import { loadTaxTables } from "@/lib/tax/tax-data";
import { effectiveRate, fractionToPercent, groupCharges } from "@/lib/tax/tax-groups";

/** GET /api/accounting/expenses/form-options — what the expense form offers: categories, money accounts, the viewer's branches. */
export const GET = withApi(
  { auth: "user", permission: ["accounting.expenses", "accounting.view"], rateLimit: { action: "accounting:expenses:options", preset: "lenient" } },
  async ({ session }) => {
    const viewer = accountingViewerOf(session.user);
    const [categories, accounts, branches, ctx, tax] = await Promise.all([
      expenseCategories({ includeInactive: true }),
      moneyAccountOptions({ scope: viewer.scope, withTransit: true }),
      visibleBranches(viewer.scope),
      accountingContext(),
      loadTaxTables(),
    ]);
    return successResponse({
      categories,
      accounts,
      branches,
      currency: ctx.currency,
      timezone: ctx.timezone,
      /** A head office cost (no branch) is the whole business's. */
      headOffice: seesWholeBusiness(viewer),
      canAddCategory: hasPermission(viewer.permissions, "accounting.manage_accounts") && seesWholeBusiness(viewer),
      /** Money review gap 1: an edit that moves a posted expense's money is a reversal (`accounting.reverse`). */
      canReverse: hasPermission(viewer.permissions, "accounting.reverse"),
      /** G13: the groups the tax inside an expense may be worked from (those that charge something). */
      taxGroups: [...tax.groups.values()]
        .filter((group) => groupCharges(group))
        .map((group) => ({ id: group.id, name: group.name, rate: fractionToPercent(effectiveRate(group)) }))
        .sort((a, b) => a.name.localeCompare(b.name)),
    });
  },
);
