import { postUsageRecognition } from "@/lib/port-shims/deferred-revenue";
import { registerSaleHooks } from "../sales/sale-hooks";
import { recordMemberSaving } from "./member-benefit";
import { queueHoldingNotices } from "./membership-messages";
import { applyPlansOfSale, applyReturnOfSale, applyVoidOfSale, markPackageUses } from "./sale-plans";

/**
 * CG3 W3-T6 (G8.4, G13.1; D-526): memberships and packages on the sale's lifecycle (sales/sale-hooks.ts), each inside the
 * sale's, the return's or the void's own transaction (`sale-plans.ts` has the rules):
 * - a sale: its plan lines make the customer's holdings, its lines the till marked "Use package" take their use;
 * - a return: a used line gives its use back; a plan's own line returned whole ends the holding;
 * - a void: every use gives back; a plan already used refuses the void.
 * Once a sale has committed, the revenue its uses recognise is posted (a failure leaves a recovery row; the daily job
 * drains what is left). Registered from `lib/sales/tender-modules.ts` (join note).
 *
 * NT (D-660): a sale that sold a plan queues its notices once it committed (membership started or renewed, package
 * bought), best effort: the sale never waits for them or fails because of them.
 */

/** The sales whose transaction sold a plan, between their `inTransaction` and their `afterCommit`. */
const soldPlans = new Set<string>();

registerSaleHooks({
  name: "memberships",
  onSale: {
    async inTransaction({ sale: recorded, operator, tx, now, input }) {
      const sale = markPackageUses(recorded, input);
      const applied = await applyPlansOfSale({ sale, tx, now, actor: { id: operator.id, name: operator.name } });
      // NT (D-660): the holdings it made are told of once the sale has committed (a retried transaction sets it again).
      if (applied.sold > 0) soldPlans.add(sale._id);
      else soldPlans.delete(sale._id);
      // SV26 "Saved so far": what the member's discount took off this sale (the points are added by the loyalty accrual).
      await recordMemberSaving({ sale, tx });
    },
    async afterCommit({ sale, now }) {
      try {
        await postUsageRecognition({ limit: 50 });
      } catch (error) {
        console.error("[memberships] could not post package revenue after a sale", error);
      }
      if (soldPlans.delete(sale._id)) await queueHoldingNotices(sale._id, now);
    },
  },
  onReturn: {
    async inTransaction({ sale, saleReturn, operator, tx, now }) {
      await applyReturnOfSale({ sale, saleReturn, tx, now, actor: { id: operator.id, name: operator.name } });
    },
    async afterCommit() {
      try {
        await postUsageRecognition({ limit: 50 });
      } catch (error) {
        console.error("[memberships] could not post package revenue after a return", error);
      }
    },
  },
  onVoid: {
    async inTransaction({ sale, operator, tx, now }) {
      await applyVoidOfSale({ sale, tx, now, actor: { id: operator.id, name: operator.name } });
    },
  },
});
