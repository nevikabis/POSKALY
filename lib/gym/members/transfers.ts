import { and, desc, eq, inArray, or } from "drizzle-orm";
import { db } from "@/lib/pg/client";
import { customerPackages, customers, gymGroupMembers, gymMemberGroups, gymTransfers, memberships, sales } from "@/lib/pg/schema";
import { withTransaction } from "@/lib/pg/transaction";
import { ConflictError, NotFoundError } from "../../api/errors";
import { recordHoldingEvent } from "../../memberships/holding-store";
import { actorId, clean, failIf, idOrNotFound, optionalId, problemsBag, READ_GYM, requireAny, shopToday, WRITE_MEMBERS, type GymViewer } from "../gym-access";

/**
 * BT G Gym & Club (D-779, 09 row 3): a membership handed to another customer. An active or paused holding moves whole: the
 * holding and its included items become the new customer's; a shared holding's holder row moves with it (the old holder
 * removed, the new one added as holder); its history keeps both. A transfer fee, when the shop charges one, is sold at the
 * till as any service (the sale is named on the transfer). `gym_transfers` is append-only.
 */

export interface TransferView {
  id: string;
  membershipId: string;
  planName: string;
  from: { id: string; name: string };
  to: { id: string; name: string };
  reason: string;
  feeSaleId: string | null;
  byName: string | null;
  at: string;
}

export async function listTransfers(query: { membershipId?: string; customerId?: string }, viewer: GymViewer): Promise<TransferView[]> {
  requireAny(viewer, READ_GYM);
  const where = query.membershipId
    ? eq(gymTransfers.membershipId, idOrNotFound(query.membershipId, "Membership"))
    : query.customerId
      ? or(eq(gymTransfers.fromCustomerId, idOrNotFound(query.customerId, "Customer")), eq(gymTransfers.toCustomerId, query.customerId.toLowerCase()))
      : undefined;
  const rows = await db.select({ transfer: gymTransfers, planName: memberships.planName }).from(gymTransfers).innerJoin(memberships, eq(memberships._id, gymTransfers.membershipId)).where(where).orderBy(desc(gymTransfers.createdAt)).limit(200);
  const ids = [...new Set(rows.flatMap((row) => [row.transfer.fromCustomerId, row.transfer.toCustomerId]))];
  const names = new Map((ids.length ? await db.select({ id: customers._id, name: customers.name }).from(customers).where(inArray(customers._id, ids)) : []).map((row) => [row.id, row.name]));
  return rows.map(({ transfer, planName }) => ({
    id: transfer._id,
    membershipId: transfer.membershipId,
    planName,
    from: { id: transfer.fromCustomerId, name: names.get(transfer.fromCustomerId) ?? "Customer" },
    to: { id: transfer.toCustomerId, name: names.get(transfer.toCustomerId) ?? "Customer" },
    reason: transfer.reason,
    feeSaleId: transfer.feeSaleId ?? null,
    byName: transfer.byName ?? null,
    at: transfer.createdAt.toISOString(),
  }));
}

/** Hand a membership to another customer. */
export async function transferMembership(membershipId: string, input: { toCustomerId: string; reason: string; feeSaleId?: string | null }, viewer: GymViewer): Promise<TransferView> {
  requireAny(viewer, WRITE_MEMBERS);
  const id = idOrNotFound(membershipId, "Membership");
  const { problems, add } = problemsBag();
  const toCustomerId = optionalId(input.toCustomerId, "toCustomerId", add);
  if (!toCustomerId) add("toCustomerId", "Who receives the membership");
  const reason = clean(input.reason).slice(0, 500);
  if (!reason) add("reason", "Say why");
  const feeSaleId = optionalId(input.feeSaleId, "feeSaleId", add);
  failIf(problems);
  const today = await shopToday();
  const transferId = await withTransaction("gym.transfers.create", async (tx) => {
    const [membership] = await tx.select().from(memberships).where(eq(memberships._id, id)).for("update").limit(1);
    if (!membership) throw new NotFoundError("Membership");
    if (membership.status !== "active" && membership.status !== "paused") throw new ConflictError("Only an active or paused membership is transferred", { gymRefusal: "membership_ended" });
    if (membership.customerId === toCustomerId) throw new ConflictError("The customer holds it already", { gymRefusal: "same_customer" });
    const [customer] = await tx.select({ id: customers._id, name: customers.name }).from(customers).where(eq(customers._id, toCustomerId!)).limit(1);
    if (!customer) throw new NotFoundError("Customer");
    if (feeSaleId) {
      const [sale] = await tx.select({ id: sales._id }).from(sales).where(eq(sales._id, feeSaleId)).limit(1);
      if (!sale) throw new NotFoundError("Sale");
    }
    await tx.update(memberships).set({ customerId: toCustomerId!, updatedAt: new Date() }).where(eq(memberships._id, id));
    await tx.update(customerPackages).set({ customerId: toCustomerId!, updatedAt: new Date() }).where(eq(customerPackages.membershipId, id));
    const [group] = await tx.select().from(gymMemberGroups).where(eq(gymMemberGroups.membershipId, id)).for("update").limit(1);
    if (group) {
      if (group.payerCustomerId === membership.customerId) await tx.update(gymMemberGroups).set({ payerCustomerId: toCustomerId!, updatedAt: new Date() }).where(eq(gymMemberGroups._id, group._id));
      const removed = await tx
        .update(gymGroupMembers)
        .set({ status: "removed", removedOn: today, updatedAt: new Date() })
        .where(and(eq(gymGroupMembers.groupId, group._id), eq(gymGroupMembers.customerId, membership.customerId), eq(gymGroupMembers.status, "active")))
        .returning({ relation: gymGroupMembers.relation });
      const [already] = await tx.select({ id: gymGroupMembers._id }).from(gymGroupMembers).where(and(eq(gymGroupMembers.groupId, group._id), eq(gymGroupMembers.customerId, toCustomerId!), eq(gymGroupMembers.status, "active"))).limit(1);
      if (removed.length > 0 && !already) await tx.insert(gymGroupMembers).values({ groupId: group._id, customerId: toCustomerId!, relation: removed[0]!.relation, addedOn: today });
    }
    const [row] = await tx
      .insert(gymTransfers)
      .values({ membershipId: id, fromCustomerId: membership.customerId, toCustomerId: toCustomerId!, reason, feeSaleId, byUserId: actorId(viewer), byName: viewer.name ?? null })
      .returning({ id: gymTransfers._id });
    const actor = { id: actorId(viewer), name: viewer.name ?? null };
    await recordHoldingEvent(tx, { holdingKind: "membership", holdingId: id, customerId: toCustomerId!, kind: "bought", summary: `Transferred to ${customer.name}`, reason, actor });
    return row!.id;
  });
  const [found] = (await listTransfers({ membershipId: id }, viewer)).filter((row) => row.id === transferId);
  return found!;
}
