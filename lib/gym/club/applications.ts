import { and, desc, eq, inArray } from "drizzle-orm";
import { db } from "@/lib/pg/client";
import { customers, GYM_MEMBER_TYPES, gymMemberApplications, gymMembers, membershipPlans, type GymApplicationStatus, type GymMemberType } from "@/lib/pg/schema";
import { withTransaction, type Tx } from "@/lib/pg/transaction";
import { ConflictError, NotFoundError } from "../../api/errors";
import { actorId, clean, failIf, idOrNotFound, optionalId, problemsBag, READ_GYM, requireAny, shopToday, textOrNull, WRITE_CLUB, WRITE_COMMITTEE, WRITE_MEMBERS, type GymViewer } from "../gym-access";
import { createMemberIn, prepareMemberNumber } from "../members/member-profiles";

/**
 * BT G Gym & Club (D-779, 09 row 6): a club's membership application: who applies (by name and phone, a customer once there is
 * one), the type and plan wished, the two members who propose and second (never the same one). The committee approves
 * (`gym.committee`): the applicant becomes a member (member-profiles.ts, a member no. taken in the same transaction) and the
 * application keeps the member it made; or refuses with a note. A committee vote on the application decides it the same
 * way when it closes (committees.ts). The applicant may withdraw while pending.
 */

export interface ApplicationView {
  id: string;
  applicantName: string;
  phone: string | null;
  email: string | null;
  customerId: string | null;
  memberType: GymMemberType;
  plan: { id: string; name: string } | null;
  proposedBy: { id: string; name: string } | null;
  secondedBy: { id: string; name: string } | null;
  note: string | null;
  status: GymApplicationStatus;
  decidedAt: string | null;
  decisionNote: string | null;
  memberId: string | null;
  createdAt: string;
}

async function viewsOf(rows: ReadonlyArray<typeof gymMemberApplications.$inferSelect>): Promise<ApplicationView[]> {
  const customerIds = [...new Set(rows.flatMap((row) => [row.proposedByCustomerId, row.secondedByCustomerId]).filter((id): id is string => Boolean(id)))];
  const planIds = [...new Set(rows.map((row) => row.planId).filter((id): id is string => Boolean(id)))];
  const names = new Map((customerIds.length ? await db.select({ id: customers._id, name: customers.name }).from(customers).where(inArray(customers._id, customerIds)) : []).map((row) => [row.id, row.name]));
  const plans = new Map((planIds.length ? await db.select({ id: membershipPlans._id, name: membershipPlans.name }).from(membershipPlans).where(inArray(membershipPlans._id, planIds)) : []).map((row) => [row.id, row.name]));
  const person = (id: string | null) => (id ? { id, name: names.get(id) ?? "Member" } : null);
  return rows.map((row) => ({
    id: row._id,
    applicantName: row.applicantName,
    phone: row.phone ?? null,
    email: row.email ?? null,
    customerId: row.customerId ?? null,
    memberType: row.memberType,
    plan: row.planId ? { id: row.planId, name: plans.get(row.planId) ?? "Plan" } : null,
    proposedBy: person(row.proposedByCustomerId ?? null),
    secondedBy: person(row.secondedByCustomerId ?? null),
    note: row.note ?? null,
    status: row.status,
    decidedAt: row.decidedAt?.toISOString() ?? null,
    decisionNote: row.decisionNote ?? null,
    memberId: row.memberId ?? null,
    createdAt: row.createdAt.toISOString(),
  }));
}

export async function listApplications(query: { status?: GymApplicationStatus | "all" }, viewer: GymViewer): Promise<ApplicationView[]> {
  requireAny(viewer, READ_GYM);
  const status = query.status ?? "pending";
  const rows = await db.select().from(gymMemberApplications).where(status === "all" ? undefined : eq(gymMemberApplications.status, status)).orderBy(desc(gymMemberApplications.createdAt)).limit(300);
  return viewsOf(rows);
}

export async function readApplication(id: string, viewer: GymViewer): Promise<ApplicationView> {
  requireAny(viewer, READ_GYM);
  const [row] = await db.select().from(gymMemberApplications).where(eq(gymMemberApplications._id, idOrNotFound(id, "Application"))).limit(1);
  if (!row) throw new NotFoundError("Application");
  return (await viewsOf([row]))[0]!;
}

export interface ApplicationInput {
  applicantName: string;
  phone?: string | null;
  email?: string | null;
  customerId?: string | null;
  memberType?: GymMemberType;
  planId?: string | null;
  proposedByCustomerId?: string | null;
  secondedByCustomerId?: string | null;
  note?: string | null;
}

export async function submitApplication(input: ApplicationInput, viewer: GymViewer): Promise<ApplicationView> {
  requireAny(viewer, [...WRITE_CLUB, ...WRITE_MEMBERS]);
  const { problems, add } = problemsBag();
  const applicantName = clean(input.applicantName).slice(0, 200);
  if (!applicantName) add("applicantName", "The applicant's name");
  const memberType = input.memberType ?? "regular";
  if (!(GYM_MEMBER_TYPES as readonly string[]).includes(memberType)) add("memberType", "Choose a membership type");
  const customerId = optionalId(input.customerId, "customerId", add);
  const planId = optionalId(input.planId, "planId", add);
  const proposedBy = optionalId(input.proposedByCustomerId, "proposedByCustomerId", add);
  const secondedBy = optionalId(input.secondedByCustomerId, "secondedByCustomerId", add);
  if (proposedBy && secondedBy && proposedBy === secondedBy) add("secondedByCustomerId", "Someone other than the proposer");
  failIf(problems);
  for (const sponsor of [proposedBy, secondedBy]) {
    if (!sponsor) continue;
    const [member] = await db.select({ id: gymMembers._id }).from(gymMembers).where(and(eq(gymMembers.customerId, sponsor), eq(gymMembers.status, "active"))).limit(1);
    if (!member) failIf({ [sponsor === proposedBy ? "proposedByCustomerId" : "secondedByCustomerId"]: ["Only an active member proposes or seconds"] });
  }
  const [row] = await db
    .insert(gymMemberApplications)
    .values({ applicantName, phone: textOrNull(input.phone, 40), email: textOrNull(input.email, 200), customerId, memberType, planId, proposedByCustomerId: proposedBy, secondedByCustomerId: secondedBy, note: textOrNull(input.note, 1000) })
    .returning();
  return (await viewsOf([row!]))[0]!;
}

/** Approve (the applicant becomes a member) or refuse, inside the caller's transaction (a closed vote does it too). */
export async function decideApplicationIn(tx: Tx, id: string, input: { decision: "approve" | "reject"; customerId?: string | null; note?: string | null }, viewer: GymViewer, today: string): Promise<void> {
  const [application] = await tx.select().from(gymMemberApplications).where(eq(gymMemberApplications._id, id)).for("update").limit(1);
  if (!application) throw new NotFoundError("Application");
  if (application.status !== "pending") throw new ConflictError("This application is decided", { gymRefusal: "decided" });
  const note = textOrNull(input.note, 500);
  if (input.decision === "reject") {
    await tx.update(gymMemberApplications).set({ status: "rejected", decidedBy: actorId(viewer), decidedAt: new Date(), decisionNote: note, updatedAt: new Date() }).where(eq(gymMemberApplications._id, id));
    return;
  }
  const customerId = (input.customerId ? idOrNotFound(input.customerId, "Customer") : null) ?? application.customerId;
  if (!customerId) failIf({ customerId: ["Choose or add the applicant as a customer first"] });
  const [existing] = await tx.select({ id: gymMembers._id }).from(gymMembers).where(eq(gymMembers.customerId, customerId!)).limit(1);
  const memberId = existing?.id ?? (await createMemberIn(tx, { customerId: customerId!, memberType: application.memberType }, viewer, today));
  await tx
    .update(gymMemberApplications)
    .set({ status: "approved", customerId, memberId, decidedBy: actorId(viewer), decidedAt: new Date(), decisionNote: note, updatedAt: new Date() })
    .where(eq(gymMemberApplications._id, id));
}

export async function decideApplication(id: string, input: { decision: "approve" | "reject"; customerId?: string | null; note?: string | null }, viewer: GymViewer): Promise<ApplicationView> {
  requireAny(viewer, WRITE_COMMITTEE);
  const applicationId = idOrNotFound(id, "Application");
  if (input.decision !== "approve" && input.decision !== "reject") failIf({ decision: ["approve or reject"] });
  const today = await shopToday();
  await prepareMemberNumber();
  await withTransaction("gym.applications.decide", (tx) => decideApplicationIn(tx, applicationId, input, viewer, today));
  return readApplication(applicationId, viewer);
}

export async function withdrawApplication(id: string, viewer: GymViewer): Promise<ApplicationView> {
  requireAny(viewer, [...WRITE_CLUB, ...WRITE_MEMBERS, ...WRITE_COMMITTEE]);
  const [row] = await db
    .update(gymMemberApplications)
    .set({ status: "withdrawn", updatedAt: new Date() })
    .where(and(eq(gymMemberApplications._id, idOrNotFound(id, "Application")), eq(gymMemberApplications.status, "pending")))
    .returning({ id: gymMemberApplications._id });
  if (!row) throw new ConflictError("Only a pending application is withdrawn", { gymRefusal: "decided" });
  return readApplication(row.id, viewer);
}
