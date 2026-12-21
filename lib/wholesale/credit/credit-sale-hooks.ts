import "server-only";

import { hasPermission } from "@/lib/access/permissions";
import { createSystemAuditContext } from "@/lib/audit";
import { requireManagerApproval, type ManagerApprovalInput } from "@/lib/pos/manager-approval";
import { registerSaleHooks } from "@/lib/sales/sale-hooks";
import { assertCreditHold, CreditHoldError, readCreditStanding } from "./credit-hold";
import { CREDIT_HOLD_OVERRIDE_PERMISSION } from "./credit-hold-rules";

/**
 * BT port wave 3: posmic's credit hold at the till (create-sale, BT W2 Wholesale D-764 and D-791), as sale hooks, because
 * Posify's create-sale is not copied.
 *
 * - Before anything is written (`validateSaleInput`): a held customer's credit sale at the till needs a reason
 *   (`creditOverride.reason`, 409 `CREDIT_HOLD` without one). With a reason, a seat that may not lift the hold asks a
 *   colleague's PIN (`requireManagerApproval`, action `credit_sale`), and the override is the colleague's.
 * - In the sale's transaction (`onSale.inTransaction`): `assertCreditHold` records the override and audits it, against
 *   the standing read in that transaction. An offline replay is not asked (the goods left); a back-office sale (a sales
 *   order's invoice, a quotation) was held when its document was confirmed.
 */

interface SaleRequest {
  customerId?: string | null;
  onCredit?: boolean;
  clientRequestId?: string | null;
  creditOverride?: { reason?: string | null } | null;
}

/** The colleague who approved a held credit sale, by the request object, until its transaction runs. */
const approvedBy = new WeakMap<object, string>();

registerSaleHooks({
  name: "wholesale-credit-hold",
  async validateSaleInput({ input, context, operator, settings, place, approval }) {
    const request = input as SaleRequest;
    if (context.channel !== "pos" || context.offlineReplay || request.onCredit !== true || !request.customerId) return;
    const standing = await readCreditStanding(request.customerId);
    if (!standing.verdict.held) return;
    const reason = String(request.creditOverride?.reason ?? "").trim();
    if (reason.length < 3) throw new CreditHoldError(`${standing.verdict.message}. Give a reason to lift the credit hold`, { kind: standing.verdict.kind, daysOverdue: standing.verdict.daysOverdue, problem: "no_reason" });
    if (operator.isOwner || hasPermission([...operator.permissions], CREDIT_HOLD_OVERRIDE_PERMISSION)) return;
    const record = await requireManagerApproval({
      needs: [{ action: "credit_sale", permission: CREDIT_HOLD_OVERRIDE_PERMISSION, overLimit: false, status: 403, message: "Only someone allowed to lift a credit hold can sell on credit to this customer" }],
      approval: (approval as ManagerApprovalInput | null | undefined) ?? null,
      operator,
      place: place ?? { locationId: "", registerId: null },
      canApprove: true,
      defaults: { discountCapPercent: Number((settings as { pos?: { discountCapPercent?: number } } | undefined)?.pos?.discountCapPercent ?? 100) },
    });
    if (record) approvedBy.set(input, String(record.by));
  },
  onSale: {
    async inTransaction({ sale, tx, operator, offlineReplay, input, context }) {
      const request = (input ?? {}) as SaleRequest;
      if (offlineReplay || context?.channel !== "pos" || request.onCredit !== true || !sale.customerId || !(Number(sale.due) > 0)) return;
      const approver = input && typeof input === "object" ? approvedBy.get(input) : undefined;
      const audit = { ...createSystemAuditContext(), userId: approver ?? operator.id, userName: approver ? undefined : operator.name };
      await assertCreditHold(
        { customerId: sale.customerId, document: "sale", documentRef: request.clientRequestId ?? null, amount: Number(sale.due), override: request.creditOverride ?? null },
        approver ? { userId: approver, permissions: [CREDIT_HOLD_OVERRIDE_PERMISSION], isOwner: false, audit } : { userId: operator.id, permissions: operator.permissions, isOwner: operator.isOwner, audit },
        tx,
      );
    },
  },
});

export {};
