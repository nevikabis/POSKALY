import { and, asc, eq, inArray, ne } from "drizzle-orm";
import { db } from "@/lib/pg/client";
import { customerPackages, gymGroupMembers, gymMemberGroups, gymPlanChanges, gymPlanTerms, membershipPlans, memberships } from "@/lib/pg/schema";
import type { Tx } from "@/lib/pg/transaction";
import { ValidationError } from "../../api/errors";
import { recordHoldingEvent } from "../../memberships/holding-store";
import { registerSaleHooks } from "../../sales/sale-hooks";
import { membersOn } from "../gym-access";
import { LIFETIME_ENDS_ON } from "./plan-terms";

/**
 * BT G Gym & Club (D-779, 09 row 2): what a gym's plan terms do to the holding a sale makes, inside the sale's transaction,
 * after the memberships hook made it (registered after it in sales/tender-modules.ts):
 *
 * - **lifetime**: the holding's end becomes {@link LIFETIME_ENDS_ON} (and its included items never expire), with a history row;
 * - **couple, family, corporate**: one group for the holding (member-groups.ts): the sale's customer pays; a couple's or
 *   family's buyer is its first member (`holder`), a company is not a member itself.
 *
 * First (posmic: `validateSaleInput`, before anything is written): a lifetime plan is not sold to a customer who holds it already (its start
 * would be the far day). A shop with no plan terms (every other type) reads one empty query per sale with a plan line and
 * nothing more; with `gym.members` off the terms are not applied (a plain membership is sold).
 */

/**
 * Gym & Club fixes (B7): a plan change waiting for its new plan (`credited`) completes by itself when a sale sells that plan to
 * its customer: in the sale's own transaction, the oldest waiting change of that customer and plan, once (the update keeps to
 * `credited`, so a second run or a retried sale changes nothing). Typing the receipt number (plan-changes.ts
 * `completePlanChange`) stays as the fallback.
 */
export async function completePlanChangesOfSale(tx: Tx, saleId: string): Promise<number> {
  const made = await tx
    .select({ id: memberships._id, planId: memberships.planId, customerId: memberships.customerId })
    .from(memberships)
    .where(eq(memberships.saleId, saleId));
  let completed = 0;
  for (const held of made) {
    const [waiting] = await tx
      .select({ id: gymPlanChanges._id })
      .from(gymPlanChanges)
      .where(and(eq(gymPlanChanges.customerId, held.customerId), eq(gymPlanChanges.toPlanId, held.planId), eq(gymPlanChanges.status, "credited")))
      .orderBy(asc(gymPlanChanges.createdAt))
      .limit(1)
      .for("update");
    if (!waiting) continue;
    const moved = await tx
      .update(gymPlanChanges)
      .set({ status: "completed", newMembershipId: held.id, newSaleId: saleId, updatedAt: new Date() })
      .where(and(eq(gymPlanChanges._id, waiting.id), eq(gymPlanChanges.status, "credited")))
      .returning({ id: gymPlanChanges._id });
    completed += moved.length;
  }
  return completed;
}

async function lifetimePlanIdsOf(productIds: readonly string[]): Promise<string[]> {
  if (productIds.length === 0) return [];
  const rows = await db
    .select({ planId: membershipPlans._id })
    .from(membershipPlans)
    .innerJoin(gymPlanTerms, eq(gymPlanTerms.planId, membershipPlans._id))
    .where(and(inArray(membershipPlans.productId, [...new Set(productIds)]), eq(gymPlanTerms.lifetime, true)));
  return rows.map((row) => row.planId);
}

registerSaleHooks({
  name: "gym",
  onSale: {
    async inTransaction({ sale, operator, tx }) {
      // BT port wave 6: posmic's `validateSaleInput` check, here in the sale's transaction (Posify's hooks have no step before
      // it): a lifetime plan is not sold to a customer who holds it already, apart from what this sale made.
      const customerId = sale.customerId ? String(sale.customerId).toLowerCase() : null;
      const services = sale.lines.filter((line) => line.kind === "service" && line.productId).map((line) => line.productId);
      const lifetime = customerId && services.length > 0 ? await lifetimePlanIdsOf(services) : [];
      if (customerId && lifetime.length > 0 && (await membersOn())) {
        const [held] = await tx
          .select({ id: memberships._id, planName: memberships.planName })
          .from(memberships)
          .where(and(eq(memberships.customerId, customerId), inArray(memberships.planId, lifetime), inArray(memberships.status, ["active", "paused"]), ne(memberships.saleId, sale._id)))
          .limit(1);
        if (held) throw new ValidationError({ lines: [`The customer holds ${held.planName} for life already`] });
      }
      // Gym & Club fixes (B7): the sale of a plan change's new plan completes the change.
      if (customerId && services.length > 0) await completePlanChangesOfSale(tx, sale._id);
      const made = await tx
        .select({ membership: memberships, terms: gymPlanTerms })
        .from(memberships)
        .innerJoin(gymPlanTerms, eq(gymPlanTerms.planId, memberships.planId))
        .where(eq(memberships.saleId, sale._id));
      if (made.length === 0 || !(await membersOn())) return;
      const actor = { id: operator.id, name: operator.name };
      for (const { membership, terms } of made) {
        if (terms.lifetime && membership.endsOn !== LIFETIME_ENDS_ON) {
          await tx.update(memberships).set({ endsOn: LIFETIME_ENDS_ON, updatedAt: new Date() }).where(eq(memberships._id, membership._id));
          await tx.update(customerPackages).set({ endsOn: null, updatedAt: new Date() }).where(eq(customerPackages.membershipId, membership._id));
          await recordHoldingEvent(tx, { holdingKind: "membership", holdingId: membership._id, customerId: membership.customerId, kind: "extended", summary: `Lifetime: ${membership.planName} never expires`, actor });
        }
        if (terms.kind === "individual") continue;
        const [group] = await tx
          .insert(gymMemberGroups)
          .values({ membershipId: membership._id, kind: terms.kind, payerCustomerId: membership.customerId, maxMembers: terms.maxMembers })
          .onConflictDoNothing({ target: [gymMemberGroups.membershipId] })
          .returning({ id: gymMemberGroups._id });
        if (group && terms.kind !== "corporate") {
          await tx.insert(gymGroupMembers).values({ groupId: group.id, customerId: membership.customerId, relation: "holder", addedOn: membership.startsOn });
        }
      }
    },
  },
});
