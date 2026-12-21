import { and, asc, eq, gte, inArray, lte, or } from "drizzle-orm";
import { db } from "@/lib/pg/client";
import { customers, GYM_GROUP_RELATIONS, gymGroupMembers, gymMemberGroups, memberships, type GymGroupRelation, type GymPlanKind, type MemberBenefitsJson } from "@/lib/pg/schema";
import { withTransaction, type Executor } from "@/lib/pg/transaction";
import { ConflictError, NotFoundError } from "../../api/errors";
import { failIf, idOrNotFound, problemsBag, READ_GYM, requireAny, shopToday, WRITE_MEMBERS, type GymViewer } from "../gym-access";
import { isLifetimeEnd } from "./plan-terms";

/**
 * BT G Gym & Club (D-779, 09 row 2): a couple's, family's or company's membership. Selling a shared plan (its terms' kind
 * couple, family or corporate) makes one group for the holding (gym-sale-hooks.ts): the payer is the sale's customer (a
 * company buying for its staff is the payer and not a member; a couple's or family's buyer is the first member,
 * `holder`). Members are added up to the plan's most and removed (kept as `removed`, the day noted); a member may sit in
 * one group once at a time.
 *
 * Each member's own use: while the holding is active, every active member of its group gets its member price at the till,
 * as the holder does (`groupMemberBenefits`, read by memberships/holding-store.ts `activeMemberBenefit`), and each one's
 * own sales, guest passes and fitness records are theirs.
 */

export interface GroupMemberView {
  id: string;
  customerId: string;
  customerName: string;
  relation: GymGroupRelation;
  addedOn: string;
  removedOn: string | null;
  status: "active" | "removed";
}

export interface GroupView {
  id: string;
  membershipId: string;
  planName: string;
  kind: GymPlanKind;
  payer: { id: string; name: string };
  maxMembers: number;
  activeMembers: number;
  /** Gym & Club fixes (B10): `saleId`, the sale that sold it (the till's complete screen finds the group it just made). */
  membership: { status: string; startsOn: string; endsOn: string; lifetime: boolean; saleId: string | null };
  members: GroupMemberView[];
}

async function namesOf(ids: readonly string[], executor: Executor = db): Promise<Map<string, string>> {
  if (ids.length === 0) return new Map();
  const rows = await executor.select({ id: customers._id, name: customers.name }).from(customers).where(inArray(customers._id, [...new Set(ids)]));
  return new Map(rows.map((row) => [row.id, row.name]));
}

async function groupView(group: typeof gymMemberGroups.$inferSelect): Promise<GroupView> {
  const [membership] = await db.select().from(memberships).where(eq(memberships._id, group.membershipId)).limit(1);
  const rows = await db.select().from(gymGroupMembers).where(eq(gymGroupMembers.groupId, group._id)).orderBy(asc(gymGroupMembers.createdAt));
  const names = await namesOf([group.payerCustomerId, ...rows.map((row) => row.customerId)]);
  return {
    id: group._id,
    membershipId: group.membershipId,
    planName: membership?.planName ?? "Membership",
    kind: group.kind,
    payer: { id: group.payerCustomerId, name: names.get(group.payerCustomerId) ?? "Customer" },
    maxMembers: group.maxMembers,
    activeMembers: rows.filter((row) => row.status === "active").length,
    membership: { status: membership?.status ?? "cancelled", startsOn: membership?.startsOn ?? "", endsOn: membership?.endsOn ?? "", lifetime: isLifetimeEnd(membership?.endsOn), saleId: membership?.saleId ?? null },
    members: rows.map((row) => ({ id: row._id, customerId: row.customerId, customerName: names.get(row.customerId) ?? "Customer", relation: row.relation, addedOn: row.addedOn, removedOn: row.removedOn ?? null, status: row.status })),
  };
}

/** The group of a holding (404: the holding is not shared). */
export async function readGroup(membershipId: string, viewer: GymViewer): Promise<GroupView> {
  requireAny(viewer, READ_GYM);
  const [group] = await db.select().from(gymMemberGroups).where(eq(gymMemberGroups.membershipId, idOrNotFound(membershipId, "Membership"))).limit(1);
  if (!group) throw new NotFoundError("Shared membership");
  return groupView(group);
}

/** The groups a customer pays for or belongs to (the member page's card). */
export async function groupsOfCustomer(customerId: string, viewer: GymViewer): Promise<GroupView[]> {
  requireAny(viewer, READ_GYM);
  const id = idOrNotFound(customerId, "Customer");
  const memberOf = await db.select({ groupId: gymGroupMembers.groupId }).from(gymGroupMembers).where(and(eq(gymGroupMembers.customerId, id), eq(gymGroupMembers.status, "active")));
  const groups = await db
    .select()
    .from(gymMemberGroups)
    .where(memberOf.length ? or(eq(gymMemberGroups.payerCustomerId, id), inArray(gymMemberGroups._id, memberOf.map((row) => row.groupId))) : eq(gymMemberGroups.payerCustomerId, id))
    .orderBy(asc(gymMemberGroups.createdAt));
  return Promise.all(groups.map(groupView));
}

/** Add a member to a shared holding, up to the plan's most. */
export async function addGroupMember(membershipId: string, input: { customerId: string; relation?: GymGroupRelation }, viewer: GymViewer): Promise<GroupView> {
  requireAny(viewer, WRITE_MEMBERS);
  const id = idOrNotFound(membershipId, "Membership");
  const customerId = idOrNotFound(input.customerId, "Customer");
  const relation = input.relation ?? "other";
  const { problems, add } = problemsBag();
  if (!(GYM_GROUP_RELATIONS as readonly string[]).includes(relation)) add("relation", "Choose how they are related");
  failIf(problems);
  const today = await shopToday();
  const groupId = await withTransaction("gym.groups.add", async (tx) => {
    const [group] = await tx.select().from(gymMemberGroups).where(eq(gymMemberGroups.membershipId, id)).for("update").limit(1);
    if (!group) throw new NotFoundError("Shared membership");
    const [membership] = await tx.select({ status: memberships.status }).from(memberships).where(eq(memberships._id, id)).limit(1);
    if (!membership || (membership.status !== "active" && membership.status !== "paused")) throw new ConflictError("This membership has ended", { gymRefusal: "membership_ended" });
    const [customer] = await tx.select({ id: customers._id }).from(customers).where(eq(customers._id, customerId)).limit(1);
    if (!customer) throw new NotFoundError("Customer");
    const active = await tx.select({ customerId: gymGroupMembers.customerId }).from(gymGroupMembers).where(and(eq(gymGroupMembers.groupId, group._id), eq(gymGroupMembers.status, "active")));
    if (active.some((row) => row.customerId === customerId)) throw new ConflictError("Already a member of this membership", { gymRefusal: "already_member" });
    if (active.length >= group.maxMembers) throw new ConflictError(`This membership covers ${group.maxMembers} members`, { gymRefusal: "group_full", maxMembers: group.maxMembers });
    await tx.insert(gymGroupMembers).values({ groupId: group._id, customerId, relation, addedOn: today });
    return group._id;
  });
  const [group] = await db.select().from(gymMemberGroups).where(eq(gymMemberGroups._id, groupId)).limit(1);
  return groupView(group!);
}

/** Take a member off a shared holding (kept as `removed`). */
export async function removeGroupMember(groupMemberId: string, viewer: GymViewer): Promise<GroupView> {
  requireAny(viewer, WRITE_MEMBERS);
  const today = await shopToday();
  const [row] = await db
    .update(gymGroupMembers)
    .set({ status: "removed", removedOn: today, updatedAt: new Date() })
    .where(and(eq(gymGroupMembers._id, idOrNotFound(groupMemberId, "Group member")), eq(gymGroupMembers.status, "active")))
    .returning({ groupId: gymGroupMembers.groupId });
  if (!row) throw new NotFoundError("Group member");
  const [group] = await db.select().from(gymMemberGroups).where(eq(gymMemberGroups._id, row.groupId)).limit(1);
  return groupView(group!);
}

/**
 * The member benefits a customer has through the groups they belong to, today (the pricing seam's read, beside their own
 * holdings): every active group member of an active holding that covers the day. Empty for a shop with no groups.
 */
export async function groupMemberBenefits(customerId: string, today: string, executor: Executor = db): Promise<Array<{ membershipId: string; benefits: MemberBenefitsJson }>> {
  const rows = await executor
    .select({ id: memberships._id, benefits: memberships.benefits })
    .from(gymGroupMembers)
    .innerJoin(gymMemberGroups, eq(gymMemberGroups._id, gymGroupMembers.groupId))
    .innerJoin(memberships, eq(memberships._id, gymMemberGroups.membershipId))
    .where(and(eq(gymGroupMembers.customerId, customerId), eq(gymGroupMembers.status, "active"), eq(memberships.status, "active"), lte(memberships.startsOn, today), gte(memberships.endsOn, today)));
  return rows.map((row) => ({ membershipId: row.id, benefits: row.benefits }));
}
