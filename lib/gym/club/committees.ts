import { and, asc, desc, eq, inArray, sql } from "drizzle-orm";
import { db } from "@/lib/pg/client";
import { customers, GYM_BALLOT_CHOICES, GYM_COMMITTEE_ROLES, GYM_MEETING_STATUSES, gymCommitteeMembers, gymCommittees, gymMeetings, gymMemberApplications, gymVoteBallots, gymVotes, type GymBallotChoice, type GymCommitteeRole, type GymMeetingStatus, type GymPlanStatus, type GymVoteStatus } from "@/lib/pg/schema";
import { withTransaction } from "@/lib/pg/transaction";
import { ConflictError, isUniqueViolation, NotFoundError } from "../../api/errors";
import { clean, failIf, idOrNotFound, isDay, optionalId, problemsBag, READ_GYM, requireAny, shopToday, textOrNull, WRITE_COMMITTEE, type GymViewer } from "../gym-access";
import { prepareMemberNumber } from "../members/member-profiles";
import { decideApplicationIn } from "./applications";

/**
 * BT G Gym & Club (D-779, 09 row 6): a club's committee for a term (president, secretary, treasurer, members: customers),
 * its meetings (agenda, minutes, held or cancelled) and the votes taken at them. A vote is a motion; each active committee
 * member casts one ballot (yes, no, abstain; changed until it closes); closing counts them: passed when yes beats no.
 * A vote on a membership application decides it on closing: approved when passed (the applicant must be a customer by
 * then, else the application stays pending for the committee to approve by hand), refused when failed. A term ends
 * (`ended`), nothing is deleted.
 */

export interface CommitteeMemberView {
  id: string;
  customerId: string;
  name: string;
  role: GymCommitteeRole;
  status: "active" | "removed";
}

export interface CommitteeView {
  id: string;
  name: string;
  termStartsOn: string;
  termEndsOn: string;
  status: GymPlanStatus;
  note: string | null;
  members: CommitteeMemberView[];
}

async function committeeViews(rows: ReadonlyArray<typeof gymCommittees.$inferSelect>): Promise<CommitteeView[]> {
  if (rows.length === 0) return [];
  const members = await db.select().from(gymCommitteeMembers).where(inArray(gymCommitteeMembers.committeeId, rows.map((row) => row._id))).orderBy(asc(gymCommitteeMembers.createdAt));
  const ids = [...new Set(members.map((row) => row.customerId))];
  const names = new Map((ids.length ? await db.select({ id: customers._id, name: customers.name }).from(customers).where(inArray(customers._id, ids)) : []).map((row) => [row.id, row.name]));
  const order = (role: GymCommitteeRole) => GYM_COMMITTEE_ROLES.indexOf(role);
  return rows.map((row) => ({
    id: row._id,
    name: row.name,
    termStartsOn: row.termStartsOn,
    termEndsOn: row.termEndsOn,
    status: row.status,
    note: row.note ?? null,
    members: members
      .filter((member) => member.committeeId === row._id)
      .sort((a, b) => order(a.role) - order(b.role))
      .map((member) => ({ id: member._id, customerId: member.customerId, name: names.get(member.customerId) ?? "Member", role: member.role, status: member.status })),
  }));
}

export async function listCommittees(viewer: GymViewer): Promise<CommitteeView[]> {
  requireAny(viewer, READ_GYM);
  return committeeViews(await db.select().from(gymCommittees).orderBy(asc(gymCommittees.status), desc(gymCommittees.termStartsOn)));
}

async function readCommittee(id: string): Promise<CommitteeView> {
  const [row] = await db.select().from(gymCommittees).where(eq(gymCommittees._id, id)).limit(1);
  if (!row) throw new NotFoundError("Committee");
  return (await committeeViews([row]))[0]!;
}

export async function saveCommittee(id: string | null, input: { name: string; termStartsOn: string; termEndsOn: string; note?: string | null }, viewer: GymViewer): Promise<CommitteeView> {
  requireAny(viewer, WRITE_COMMITTEE);
  const { problems, add } = problemsBag();
  const name = clean(input.name).slice(0, 160);
  if (!name) add("name", "A name");
  if (!isDay(input.termStartsOn)) add("termStartsOn", "A day as YYYY-MM-DD");
  if (!isDay(input.termEndsOn) || input.termEndsOn <= input.termStartsOn) add("termEndsOn", "After the term starts");
  failIf(problems);
  const values = { name, termStartsOn: input.termStartsOn, termEndsOn: input.termEndsOn, note: textOrNull(input.note, 500) };
  if (!id) {
    const [row] = await db.insert(gymCommittees).values(values).returning({ id: gymCommittees._id });
    return readCommittee(row!.id);
  }
  const [row] = await db.update(gymCommittees).set({ ...values, updatedAt: new Date() }).where(eq(gymCommittees._id, idOrNotFound(id, "Committee"))).returning({ id: gymCommittees._id });
  if (!row) throw new NotFoundError("Committee");
  return readCommittee(row.id);
}

export async function endCommittee(id: string, viewer: GymViewer): Promise<CommitteeView> {
  requireAny(viewer, WRITE_COMMITTEE);
  const [row] = await db.update(gymCommittees).set({ status: "ended", updatedAt: new Date() }).where(eq(gymCommittees._id, idOrNotFound(id, "Committee"))).returning({ id: gymCommittees._id });
  if (!row) throw new NotFoundError("Committee");
  return readCommittee(row.id);
}

export async function addCommitteeMember(committeeId: string, input: { customerId: string; role?: GymCommitteeRole }, viewer: GymViewer): Promise<CommitteeView> {
  requireAny(viewer, WRITE_COMMITTEE);
  const id = idOrNotFound(committeeId, "Committee");
  const customerId = idOrNotFound(input.customerId, "Customer");
  const role = input.role ?? "member";
  if (!(GYM_COMMITTEE_ROLES as readonly string[]).includes(role)) failIf({ role: ["Choose a role"] });
  const [committee] = await db.select({ status: gymCommittees.status }).from(gymCommittees).where(eq(gymCommittees._id, id)).limit(1);
  if (!committee) throw new NotFoundError("Committee");
  if (committee.status !== "active") throw new ConflictError("This committee's term has ended", { gymRefusal: "committee_ended" });
  const [customer] = await db.select({ id: customers._id }).from(customers).where(eq(customers._id, customerId)).limit(1);
  if (!customer) throw new NotFoundError("Customer");
  try {
    await db.insert(gymCommitteeMembers).values({ committeeId: id, customerId, role });
  } catch (error) {
    if (isUniqueViolation(error)) throw new ConflictError("Already on this committee", { gymRefusal: "already_member" });
    throw error;
  }
  return readCommittee(id);
}

export async function removeCommitteeMember(committeeMemberId: string, viewer: GymViewer): Promise<CommitteeView> {
  requireAny(viewer, WRITE_COMMITTEE);
  const [row] = await db
    .update(gymCommitteeMembers)
    .set({ status: "removed", updatedAt: new Date() })
    .where(and(eq(gymCommitteeMembers._id, idOrNotFound(committeeMemberId, "Committee member")), eq(gymCommitteeMembers.status, "active")))
    .returning({ committeeId: gymCommitteeMembers.committeeId });
  if (!row) throw new NotFoundError("Committee member");
  return readCommittee(row.committeeId);
}

// ------------------------------------------------------------------ meetings and votes

export interface VoteView {
  id: string;
  motion: string;
  applicationId: string | null;
  status: GymVoteStatus;
  yes: number;
  no: number;
  abstain: number;
  ballots: Array<{ committeeMemberId: string; choice: GymBallotChoice }>;
  closedAt: string | null;
}

export interface MeetingView {
  id: string;
  committeeId: string;
  title: string;
  heldOn: string;
  agenda: string | null;
  minutes: string | null;
  status: GymMeetingStatus;
  votes: VoteView[];
}

async function meetingViews(rows: ReadonlyArray<typeof gymMeetings.$inferSelect>): Promise<MeetingView[]> {
  if (rows.length === 0) return [];
  const votes = await db.select().from(gymVotes).where(inArray(gymVotes.meetingId, rows.map((row) => row._id))).orderBy(asc(gymVotes.createdAt));
  const ballots = votes.length ? await db.select().from(gymVoteBallots).where(inArray(gymVoteBallots.voteId, votes.map((vote) => vote._id))) : [];
  return rows.map((row) => ({
    id: row._id,
    committeeId: row.committeeId,
    title: row.title,
    heldOn: row.heldOn,
    agenda: row.agenda ?? null,
    minutes: row.minutes ?? null,
    status: row.status,
    votes: votes
      .filter((vote) => vote.meetingId === row._id)
      .map((vote) => {
        const mine = ballots.filter((ballot) => ballot.voteId === vote._id);
        const count = (choice: GymBallotChoice) => mine.filter((ballot) => ballot.choice === choice).length;
        return {
          id: vote._id,
          motion: vote.motion,
          applicationId: vote.applicationId ?? null,
          status: vote.status,
          yes: vote.status === "open" ? count("yes") : vote.yesCount,
          no: vote.status === "open" ? count("no") : vote.noCount,
          abstain: vote.status === "open" ? count("abstain") : vote.abstainCount,
          ballots: mine.map((ballot) => ({ committeeMemberId: ballot.committeeMemberId, choice: ballot.choice })),
          closedAt: vote.closedAt?.toISOString() ?? null,
        };
      }),
  }));
}

export async function listMeetings(committeeId: string, viewer: GymViewer): Promise<MeetingView[]> {
  requireAny(viewer, READ_GYM);
  return meetingViews(await db.select().from(gymMeetings).where(eq(gymMeetings.committeeId, idOrNotFound(committeeId, "Committee"))).orderBy(desc(gymMeetings.heldOn)));
}

async function readMeeting(id: string): Promise<MeetingView> {
  const [row] = await db.select().from(gymMeetings).where(eq(gymMeetings._id, id)).limit(1);
  if (!row) throw new NotFoundError("Meeting");
  return (await meetingViews([row]))[0]!;
}

export async function saveMeeting(id: string | null, input: { committeeId?: string; title: string; heldOn: string; agenda?: string | null; minutes?: string | null; status?: GymMeetingStatus }, viewer: GymViewer): Promise<MeetingView> {
  requireAny(viewer, WRITE_COMMITTEE);
  const { problems, add } = problemsBag();
  const title = clean(input.title).slice(0, 200);
  if (!title) add("title", "A title");
  if (!isDay(input.heldOn)) add("heldOn", "A day as YYYY-MM-DD");
  if (input.status && !(GYM_MEETING_STATUSES as readonly string[]).includes(input.status)) add("status", "scheduled, held or cancelled");
  const committeeId = id ? null : optionalId(input.committeeId, "committeeId", add);
  if (!id && !committeeId) add("committeeId", "The committee");
  failIf(problems);
  const values = { title, heldOn: input.heldOn, agenda: textOrNull(input.agenda, 2000), minutes: textOrNull(input.minutes, 8000), ...(input.status ? { status: input.status } : {}) };
  if (!id) {
    const [committee] = await db.select({ id: gymCommittees._id }).from(gymCommittees).where(eq(gymCommittees._id, committeeId!)).limit(1);
    if (!committee) throw new NotFoundError("Committee");
    const [row] = await db.insert(gymMeetings).values({ committeeId: committeeId!, ...values }).returning({ id: gymMeetings._id });
    return readMeeting(row!.id);
  }
  const [row] = await db.update(gymMeetings).set({ ...values, updatedAt: new Date() }).where(eq(gymMeetings._id, idOrNotFound(id, "Meeting"))).returning({ id: gymMeetings._id });
  if (!row) throw new NotFoundError("Meeting");
  return readMeeting(row.id);
}

/** Put a motion to the vote at a meeting (on an application: one open vote per application). */
export async function openVote(meetingId: string, input: { motion: string; applicationId?: string | null }, viewer: GymViewer): Promise<MeetingView> {
  requireAny(viewer, WRITE_COMMITTEE);
  const id = idOrNotFound(meetingId, "Meeting");
  const { problems, add } = problemsBag();
  const motion = clean(input.motion).slice(0, 500);
  if (!motion) add("motion", "The motion");
  const applicationId = optionalId(input.applicationId, "applicationId", add);
  failIf(problems);
  const [meeting] = await db.select({ id: gymMeetings._id, status: gymMeetings.status }).from(gymMeetings).where(eq(gymMeetings._id, id)).limit(1);
  if (!meeting) throw new NotFoundError("Meeting");
  if (meeting.status === "cancelled") throw new ConflictError("The meeting is cancelled", { gymRefusal: "meeting_cancelled" });
  if (applicationId) {
    const [application] = await db.select({ status: gymMemberApplications.status }).from(gymMemberApplications).where(eq(gymMemberApplications._id, applicationId)).limit(1);
    if (!application) throw new NotFoundError("Application");
    if (application.status !== "pending") throw new ConflictError("This application is decided", { gymRefusal: "decided" });
    const [open] = await db.select({ id: gymVotes._id }).from(gymVotes).where(and(eq(gymVotes.applicationId, applicationId), eq(gymVotes.status, "open"))).limit(1);
    if (open) throw new ConflictError("A vote on this application is open", { gymRefusal: "vote_open" });
  }
  await db.insert(gymVotes).values({ meetingId: id, motion, applicationId });
  return readMeeting(id);
}

/** A committee member's ballot (changed until the vote closes). Only an active member of the meeting's committee votes. */
export async function castBallot(voteId: string, input: { committeeMemberId: string; choice: GymBallotChoice }, viewer: GymViewer): Promise<MeetingView> {
  requireAny(viewer, WRITE_COMMITTEE);
  const id = idOrNotFound(voteId, "Vote");
  const memberId = idOrNotFound(input.committeeMemberId, "Committee member");
  if (!(GYM_BALLOT_CHOICES as readonly string[]).includes(input.choice)) failIf({ choice: ["yes, no or abstain"] });
  const meetingId = await withTransaction("gym.votes.ballot", async (tx) => {
    const [vote] = await tx.select().from(gymVotes).where(eq(gymVotes._id, id)).for("update").limit(1);
    if (!vote) throw new NotFoundError("Vote");
    if (vote.status !== "open") throw new ConflictError("The vote is closed", { gymRefusal: "vote_closed" });
    const [meeting] = await tx.select({ committeeId: gymMeetings.committeeId }).from(gymMeetings).where(eq(gymMeetings._id, vote.meetingId)).limit(1);
    const [member] = await tx
      .select({ id: gymCommitteeMembers._id })
      .from(gymCommitteeMembers)
      .where(and(eq(gymCommitteeMembers._id, memberId), eq(gymCommitteeMembers.committeeId, meeting!.committeeId), eq(gymCommitteeMembers.status, "active")))
      .limit(1);
    if (!member) throw new ConflictError("Only a member of this committee votes", { gymRefusal: "not_on_committee" });
    await tx
      .insert(gymVoteBallots)
      .values({ voteId: id, committeeMemberId: memberId, choice: input.choice })
      .onConflictDoUpdate({ target: [gymVoteBallots.voteId, gymVoteBallots.committeeMemberId], set: { choice: input.choice } });
    return vote.meetingId;
  });
  return readMeeting(meetingId);
}

/** Close the vote: the counts are kept; passed when yes beats no. An application's vote decides it. */
export async function closeVote(voteId: string, viewer: GymViewer): Promise<MeetingView> {
  requireAny(viewer, WRITE_COMMITTEE);
  const id = idOrNotFound(voteId, "Vote");
  const today = await shopToday();
  await prepareMemberNumber();
  const meetingId = await withTransaction("gym.votes.close", async (tx) => {
    const [vote] = await tx.select().from(gymVotes).where(eq(gymVotes._id, id)).for("update").limit(1);
    if (!vote) throw new NotFoundError("Vote");
    if (vote.status !== "open") throw new ConflictError("The vote is closed", { gymRefusal: "vote_closed" });
    const counts = await tx.select({ choice: gymVoteBallots.choice, count: sql<number>`count(*)::int` }).from(gymVoteBallots).where(eq(gymVoteBallots.voteId, id)).groupBy(gymVoteBallots.choice);
    const of = (choice: GymBallotChoice) => Number(counts.find((row) => row.choice === choice)?.count ?? 0);
    const passed = of("yes") > of("no");
    await tx.update(gymVotes).set({ status: passed ? "passed" : "failed", yesCount: of("yes"), noCount: of("no"), abstainCount: of("abstain"), closedAt: new Date(), updatedAt: new Date() }).where(eq(gymVotes._id, id));
    if (vote.applicationId) {
      const [application] = await tx.select({ status: gymMemberApplications.status, customerId: gymMemberApplications.customerId }).from(gymMemberApplications).where(eq(gymMemberApplications._id, vote.applicationId)).limit(1);
      if (application?.status === "pending" && (!passed || application.customerId)) {
        await decideApplicationIn(tx, vote.applicationId, { decision: passed ? "approve" : "reject", note: `Committee vote: ${of("yes")} yes, ${of("no")} no, ${of("abstain")} abstain` }, viewer, today);
      }
    }
    return vote.meetingId;
  });
  return readMeeting(meetingId);
}
