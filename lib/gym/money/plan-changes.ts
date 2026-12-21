import { and, desc, eq, inArray } from "drizzle-orm";
import { db } from "@/lib/pg/client";
import { customerPackages, gymPlanChanges, membershipPlans, memberships, products, sales, type GymPlanChangeDirection, type GymPlanChangeStatus } from "@/lib/pg/schema";
import { withTransaction, type Executor } from "@/lib/pg/transaction";
import { canAccessLocation } from "../../access/scope";
import { ConflictError, isUniqueViolation, NotFoundError } from "../../api/errors";
import { quantizeToCurrency } from "../../intl/money";
import { recordHoldingEvent } from "../../memberships/holding-store";
import { issueStoreCredit } from "../../store-credit/store-credit";
import { actorId, clean, daysBetween, failIf, idOrNotFound, optionalId, problemsBag, READ_GYM, requireAny, requireBranch, shopToday, WRITE_MONEY, type GymViewer } from "../gym-access";
import { isLifetimeEnd } from "../members/plan-terms";
import { addGymMoneyEvent } from "./gym-money-postings";

/**
 * BT G Gym & Club (D-779, 09 row 3): an upgrade or downgrade with the balance settled through the sale path.
 *
 * 1. **Quote** (`quotePlanChange`): the old membership's unused part, `value × days left / days in the period` (today
 *    counted; a paused one counts from today too), against the new plan's price now. Upgrade when the new plan costs more
 *    than the old plan does now, downgrade when less.
 * 2. **Change** (`applyPlanChange`, one transaction): the old membership (and its included items) is cancelled, its unused
 *    part given to the customer as store credit (issued in the same transaction; its journal is the change's
 *    `change_credit` row: Dr sales returns / Cr store credit payable, posted after commit), and the change is kept as
 *    `credited`. Once per membership (409 for a second).
 * 3. **Sell** the new plan at the till as any plan: the customer pays it with the store credit and the rest (an upgrade),
 *    or keeps what credit is left (a downgrade). Completing (`completePlanChange`) names the sale whose new holding of the
 *    target plan the customer now holds.
 *
 * A lifetime membership is not changed this way (it has no period to divide). Revenue of the old sale's time schedule is
 * the deferred-revenue module's (an open item: the schedule is not cut short by the cancel).
 */

export interface PlanChangeQuote {
  membershipId: string;
  fromPlan: { id: string; name: string; price: number | null };
  toPlan: { id: string; name: string; price: number };
  direction: GymPlanChangeDirection;
  daysLeft: number;
  daysTotal: number;
  credit: number;
  balance: number;
}

export interface PlanChangeView extends PlanChangeQuote {
  id: string;
  customerId: string;
  status: GymPlanChangeStatus;
  storeCreditId: string | null;
  newMembershipId: string | null;
  newSaleId: string | null;
  reason: string | null;
  byName: string | null;
  at: string;
}

/** The currency the old membership was sold in (its sale's). */
async function currencyOf(saleId: string, executor: Executor): Promise<string> {
  const [sale] = await executor.select({ currency: sales.currency }).from(sales).where(eq(sales._id, saleId)).limit(1);
  return sale?.currency || "BDT";
}

async function planPrice(planId: string, executor: Executor): Promise<{ id: string; name: string; price: number | null }> {
  const [row] = await executor
    .select({ id: membershipPlans._id, name: membershipPlans.name, price: products.price })
    .from(membershipPlans)
    .leftJoin(products, eq(products._id, membershipPlans.productId))
    .where(eq(membershipPlans._id, planId))
    .limit(1);
  if (!row) throw new NotFoundError("Membership plan");
  return { id: row.id, name: row.name, price: row.price ?? null };
}

/** The pure rule: what is left of a period and what it is worth. */
export function unusedPart(input: { value: number; startsOn: string; endsOn: string; today: string }): { daysLeft: number; daysTotal: number; share: number } {
  const daysTotal = Math.max(1, daysBetween(input.startsOn, input.endsOn) + 1);
  const from = input.today > input.startsOn ? input.today : input.startsOn;
  const daysLeft = Math.min(daysTotal, Math.max(0, daysBetween(from, input.endsOn) + 1));
  return { daysLeft, daysTotal, share: (input.value * daysLeft) / daysTotal };
}

async function quoteIn(executor: Executor, membership: typeof memberships.$inferSelect, toPlanId: string, today: string): Promise<PlanChangeQuote> {
  if (membership.status !== "active" && membership.status !== "paused") throw new ConflictError("Only an active or paused membership changes plan", { gymRefusal: "membership_ended" });
  if (isLifetimeEnd(membership.endsOn)) throw new ConflictError("A lifetime membership is not changed", { gymRefusal: "lifetime" });
  if (membership.planId === toPlanId) throw new ConflictError("That is the plan it is on", { gymRefusal: "same_plan" });
  const [fromPlan, toPlan] = await Promise.all([planPrice(membership.planId, executor), planPrice(toPlanId, executor)]);
  if (toPlan.price === null) throw new ConflictError(`${toPlan.name} is not on sale yet`, { gymRefusal: "plan_not_sold" });
  const code = await currencyOf(membership.saleId, executor);
  const part = unusedPart({ value: Number(membership.value), startsOn: membership.startsOn, endsOn: membership.endsOn, today });
  const credit = quantizeToCurrency(part.share, code);
  const reference = fromPlan.price ?? Number(membership.value);
  const direction: GymPlanChangeDirection = toPlan.price > reference ? "upgrade" : toPlan.price < reference ? "downgrade" : "same";
  return {
    membershipId: membership._id,
    fromPlan,
    toPlan: { id: toPlan.id, name: toPlan.name, price: toPlan.price },
    direction,
    daysLeft: part.daysLeft,
    daysTotal: part.daysTotal,
    credit,
    balance: quantizeToCurrency(toPlan.price - credit, code),
  };
}

export async function quotePlanChange(membershipId: string, toPlanId: string, viewer: GymViewer): Promise<PlanChangeQuote> {
  requireAny(viewer, [...READ_GYM]);
  const [membership] = await db.select().from(memberships).where(eq(memberships._id, idOrNotFound(membershipId, "Membership"))).limit(1);
  if (!membership || !canAccessLocation(viewer.scope, membership.locationId)) throw new NotFoundError("Membership");
  return quoteIn(db, membership, idOrNotFound(toPlanId, "Membership plan"), await shopToday());
}

/** Cancel the old membership and give its unused part as store credit; the new plan is then sold at the till. */
export async function applyPlanChange(membershipId: string, input: { toPlanId: string; reason?: string | null }, viewer: GymViewer): Promise<PlanChangeView> {
  requireAny(viewer, WRITE_MONEY);
  const id = idOrNotFound(membershipId, "Membership");
  const toPlanId = idOrNotFound(input.toPlanId, "Membership plan");
  const reason = clean(input.reason).slice(0, 500) || null;
  const today = await shopToday();
  const changeId = await withTransaction("gym.planChanges.apply", async (tx) => {
    const [membership] = await tx.select().from(memberships).where(eq(memberships._id, id)).for("update").limit(1);
    if (!membership || !canAccessLocation(viewer.scope, membership.locationId)) throw new NotFoundError("Membership");
    requireBranch(viewer, membership.locationId);
    const quote = await quoteIn(tx, membership, toPlanId, today);
    const code = await currencyOf(membership.saleId, tx);
    const actor = actorId(viewer);
    let changeRow: { id: string } | undefined;
    try {
      [changeRow] = await tx
        .insert(gymPlanChanges)
        .values({
          fromMembershipId: id,
          toPlanId,
          customerId: membership.customerId,
          direction: quote.direction,
          daysLeft: quote.daysLeft,
          daysTotal: quote.daysTotal,
          credit: quote.credit,
          newPrice: quote.toPlan.price,
          balance: quote.balance,
          locationId: membership.locationId,
          reason,
          byUserId: actorId(viewer),
          byName: viewer.name ?? null,
        })
        .returning({ id: gymPlanChanges._id });
    } catch (error) {
      if (isUniqueViolation(error)) throw new ConflictError("This membership has changed plan already", { gymRefusal: "changed_already" });
      throw error;
    }
    const change = changeRow!;
    await tx.update(memberships).set({ status: "cancelled", pausedAt: null, updatedAt: new Date() }).where(eq(memberships._id, id));
    await tx.update(customerPackages).set({ status: "cancelled", updatedAt: new Date() }).where(and(eq(customerPackages.membershipId, id), inArray(customerPackages.status, ["active", "used_up", "expired"])));
    let storeCreditId: string | null = null;
    if (quote.credit > 0) {
      const credit = await issueStoreCredit({
        customerId: membership.customerId,
        amount: quote.credit,
        currency: code,
        source: "exchange_credit",
        locationId: membership.locationId,
        note: `Unused ${quote.fromPlan.name}, changed to ${quote.toPlan.name}`,
        actor: actor ? { id: actor, ...(viewer.name ? { name: viewer.name } : {}) } : null,
        idempotencyKey: `gym-plan-change:${change.id}`,
        tx,
      });
      storeCreditId = credit.id ?? null;
      await addGymMoneyEvent(tx, { kind: "change_credit", planChangeId: change.id, customerId: membership.customerId, amount: quote.credit, locationId: membership.locationId, note: `${quote.fromPlan.name} → ${quote.toPlan.name}`, actorId: actorId(viewer) });
    }
    await tx.update(gymPlanChanges).set({ storeCreditId, updatedAt: new Date() }).where(eq(gymPlanChanges._id, change.id));
    await recordHoldingEvent(tx, {
      holdingKind: "membership",
      holdingId: id,
      customerId: membership.customerId,
      kind: "cancelled",
      summary: `Changed to ${quote.toPlan.name}: ${quote.credit} of ${quote.daysLeft} unused days given as store credit`,
      reason,
      actor: { id: actorId(viewer), name: viewer.name ?? null },
    });
    return change.id;
  });
  return readPlanChange(changeId, viewer);
}

/** Name the sale that sold the new plan: the customer's new holding of the target plan completes the change. */
export async function completePlanChange(changeId: string, input: { saleId: string }, viewer: GymViewer): Promise<PlanChangeView> {
  requireAny(viewer, WRITE_MONEY);
  const id = idOrNotFound(changeId, "Plan change");
  const { problems, add } = problemsBag();
  const saleId = optionalId(input.saleId, "saleId", add);
  if (!saleId) add("saleId", "The sale of the new plan");
  failIf(problems);
  await withTransaction("gym.planChanges.complete", async (tx) => {
    const [change] = await tx.select().from(gymPlanChanges).where(eq(gymPlanChanges._id, id)).for("update").limit(1);
    if (!change || !canAccessLocation(viewer.scope, change.locationId)) throw new NotFoundError("Plan change");
    if (change.status === "completed") throw new ConflictError("This change is complete", { gymRefusal: "completed" });
    const [held] = await tx
      .select({ id: memberships._id })
      .from(memberships)
      .where(and(eq(memberships.saleId, saleId!), eq(memberships.planId, change.toPlanId), eq(memberships.customerId, change.customerId), inArray(memberships.status, ["active", "paused"])))
      .limit(1);
    if (!held) throw new ConflictError("That sale did not sell the new plan to this customer", { gymRefusal: "sale_not_matching" });
    await tx.update(gymPlanChanges).set({ status: "completed", newMembershipId: held.id, newSaleId: saleId, updatedAt: new Date() }).where(eq(gymPlanChanges._id, id));
  });
  return readPlanChange(id, viewer);
}

function changeView(row: typeof gymPlanChanges.$inferSelect, names: Map<string, string>, fromPlan: { id: string; name: string; price: number | null }): PlanChangeView {
  return {
    id: row._id,
    membershipId: row.fromMembershipId,
    customerId: row.customerId,
    fromPlan,
    toPlan: { id: row.toPlanId, name: names.get(row.toPlanId) ?? "Plan", price: Number(row.newPrice) },
    direction: row.direction,
    daysLeft: row.daysLeft,
    daysTotal: row.daysTotal,
    credit: Number(row.credit),
    balance: Number(row.balance),
    status: row.status,
    storeCreditId: row.storeCreditId ?? null,
    newMembershipId: row.newMembershipId ?? null,
    newSaleId: row.newSaleId ?? null,
    reason: row.reason ?? null,
    byName: row.byName ?? null,
    at: row.createdAt.toISOString(),
  };
}

async function viewsOf(rows: ReadonlyArray<typeof gymPlanChanges.$inferSelect>): Promise<PlanChangeView[]> {
  if (rows.length === 0) return [];
  const old = await db.select({ id: memberships._id, planId: memberships.planId, planName: memberships.planName }).from(memberships).where(inArray(memberships._id, rows.map((row) => row.fromMembershipId)));
  const planIds = [...new Set([...rows.map((row) => row.toPlanId), ...old.map((row) => row.planId)])];
  const plans = await db.select({ id: membershipPlans._id, name: membershipPlans.name }).from(membershipPlans).where(inArray(membershipPlans._id, planIds));
  const names = new Map(plans.map((row) => [row.id, row.name]));
  const oldOf = new Map(old.map((row) => [row.id, row]));
  return rows.map((row) => {
    const from = oldOf.get(row.fromMembershipId);
    return changeView(row, names, { id: from?.planId ?? "", name: from?.planName ?? "Plan", price: null });
  });
}

export async function readPlanChange(id: string, viewer: GymViewer): Promise<PlanChangeView> {
  requireAny(viewer, READ_GYM);
  const [row] = await db.select().from(gymPlanChanges).where(eq(gymPlanChanges._id, idOrNotFound(id, "Plan change"))).limit(1);
  if (!row || !canAccessLocation(viewer.scope, row.locationId)) throw new NotFoundError("Plan change");
  return (await viewsOf([row]))[0]!;
}

export async function listPlanChanges(query: { customerId?: string; status?: GymPlanChangeStatus }, viewer: GymViewer): Promise<PlanChangeView[]> {
  requireAny(viewer, READ_GYM);
  const where = [
    ...(query.customerId ? [eq(gymPlanChanges.customerId, idOrNotFound(query.customerId, "Customer"))] : []),
    ...(query.status ? [eq(gymPlanChanges.status, query.status)] : []),
    ...(viewer.scope.locationIds !== null ? [inArray(gymPlanChanges.locationId, viewer.scope.locationIds.length ? [...viewer.scope.locationIds] : ["-"])] : []),
  ];
  const rows = await db.select().from(gymPlanChanges).where(where.length ? and(...where) : undefined).orderBy(desc(gymPlanChanges.createdAt)).limit(200);
  return viewsOf(rows);
}
