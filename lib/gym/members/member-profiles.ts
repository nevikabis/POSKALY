import { and, asc, desc, eq, ilike, inArray, or, sql, type SQL } from "drizzle-orm";
import { db } from "@/lib/pg/client";
import { BLOOD_GROUPS, customers, GYM_GENDERS, GYM_MEMBER_STATUSES, GYM_MEMBER_TYPES, GYM_PAPER_KINDS, gymMemberPapers, gymMembers, roles, users, type BloodGroup, type GymGender, type GymMemberStatus, type GymMemberType, type GymPaperKind } from "@/lib/pg/schema";
import { withTransaction, type Tx } from "@/lib/pg/transaction";
import { ConflictError, isUniqueViolation, NotFoundError } from "../../api/errors";
import { isValidId } from "../../ids";
import { nextDocumentNumber, prepareDocumentNumber } from "../../numbering";
import { actorId, clean, failIf, idOrNotFound, isDay, problemsBag, READ_GYM, requireAny, shopToday, textOrNull, WRITE_MEMBERS, type GymViewer } from "../gym-access";

/**
 * BT G Gym & Club (D-779, 09 row 1): the member record. A customer becomes a member once (`gym_members`, one per customer):
 * a member no. taken inside the transaction (`M00001`, or one typed by hand: unique, any case), a photo, emergency contact,
 * blood group, occupation, birth date, the membership type (student, corporate, VIP, trial, …) and the nominee (row 6).
 * Papers (NID, medical, forms) are files with an expiry; one removed is kept as `removed`. A member who leaves is `left`
 * (the day kept), never deleted. The customer stays the customer: sales, holdings and dues are the customer's.
 */

export const MEMBER_NO_PREFIX = "M";
const MEMBER_NO_WIDTH = 5;
const MEMBER_NUMBER = { kind: "gym-member", prefix: MEMBER_NO_PREFIX, seedFrom: { column: gymMembers.memberNo } } as const;

/** Seeds the member no. counter before a transaction that may take one (`createMemberIn`). */
export const prepareMemberNumber = () => prepareDocumentNumber(MEMBER_NUMBER);

export interface MemberPaperView {
  id: string;
  kind: GymPaperKind;
  title: string;
  fileUrl: string | null;
  number: string | null;
  expiresOn: string | null;
  expired: boolean;
  status: "active" | "removed";
}

export interface MemberView {
  id: string;
  memberNo: string;
  customer: { id: string; name: string; phone: string | null; email: string | null };
  memberType: GymMemberType;
  photoUrl: string | null;
  bloodGroup: BloodGroup | null;
  occupation: string | null;
  birthDate: string | null;
  /** Gym & Club fixes (C12, C16). */
  gender: GymGender | null;
  trainer: { id: string; name: string } | null;
  emergency: { name: string | null; phone: string | null; relation: string | null };
  nominee: { name: string | null; relation: string | null; phone: string | null };
  joinedOn: string;
  medicalNote: string | null;
  note: string | null;
  status: GymMemberStatus;
  leftOn: string | null;
  updatedAt: string;
}

export interface MemberDetail extends MemberView {
  papers: MemberPaperView[];
}

type MemberRow = typeof gymMembers.$inferSelect;

function memberView(row: MemberRow, customer: { name: string; phone: string | null; email: string | null } | undefined, trainerName: string | null = null): MemberView {
  return {
    id: row._id,
    memberNo: row.memberNo,
    customer: { id: row.customerId, name: customer?.name ?? "Customer", phone: customer?.phone ?? null, email: customer?.email ?? null },
    memberType: row.memberType,
    photoUrl: row.photoUrl ?? null,
    bloodGroup: row.bloodGroup ?? null,
    occupation: row.occupation ?? null,
    birthDate: row.birthDate ?? null,
    gender: row.gender ?? null,
    trainer: row.trainerUserId ? { id: row.trainerUserId, name: trainerName ?? "Staff member" } : null,
    emergency: { name: row.emergencyName ?? null, phone: row.emergencyPhone ?? null, relation: row.emergencyRelation ?? null },
    nominee: { name: row.nomineeName ?? null, relation: row.nomineeRelation ?? null, phone: row.nomineePhone ?? null },
    joinedOn: row.joinedOn,
    medicalNote: row.medicalNote ?? null,
    note: row.note ?? null,
    status: row.status,
    leftOn: row.leftOn ?? null,
    updatedAt: row.updatedAt.toISOString(),
  };
}

export async function customersOf(ids: readonly string[]) {
  if (ids.length === 0) return new Map<string, { name: string; phone: string | null; email: string | null }>();
  const rows = await db.select({ id: customers._id, name: customers.name, phone: customers.phone, email: customers.email }).from(customers).where(inArray(customers._id, [...new Set(ids)]));
  return new Map(rows.map((row) => [row.id, { name: row.name, phone: row.phone ?? null, email: row.email ?? null }]));
}

export interface MemberQuery {
  q?: string;
  status?: GymMemberStatus | "all";
  memberType?: GymMemberType;
  /** Gym & Club fixes (C12): ladies' hours. */
  gender?: GymGender;
  /** Gym & Club fixes (C16): one trainer's members. */
  trainerUserId?: string;
  limit?: number;
}

/** The trainers' names, by user id. */
async function trainerNames(ids: ReadonlyArray<string | null>): Promise<Map<string, string>> {
  const wanted = [...new Set(ids.filter((id): id is string => Boolean(id)))];
  if (wanted.length === 0) return new Map();
  const rows = await db.select({ id: users.id, name: users.name, email: users.email }).from(users).where(inArray(users.id, wanted));
  return new Map(rows.map((row) => [row.id, row.name || row.email]));
}

/** Members by name, phone, member no.; active ones unless asked. */
export async function findMembers(query: MemberQuery, viewer: GymViewer): Promise<MemberView[]> {
  requireAny(viewer, READ_GYM);
  const where: SQL[] = [];
  const status = query.status ?? "active";
  if (status !== "all") where.push(eq(gymMembers.status, status));
  if (query.memberType) where.push(eq(gymMembers.memberType, query.memberType));
  if (query.gender) where.push(eq(gymMembers.gender, query.gender));
  if (query.trainerUserId) where.push(eq(gymMembers.trainerUserId, query.trainerUserId));
  const q = clean(query.q);
  if (q) {
    const like = `%${q.replace(/[%_\\]/g, (char) => `\\${char}`)}%`;
    where.push(or(ilike(gymMembers.memberNo, like), ilike(customers.name, like), ilike(customers.phone, like)) as SQL);
  }
  const rows = await db
    .select({ member: gymMembers, name: customers.name, phone: customers.phone, email: customers.email })
    .from(gymMembers)
    .innerJoin(customers, eq(customers._id, gymMembers.customerId))
    .where(where.length ? and(...where) : undefined)
    // Gym & Club fixes (C16): a trainer sees their own members first.
    .orderBy(...ownFirst(actorId(viewer)), asc(customers.name))
    .limit(Math.min(Math.max(query.limit ?? 100, 1), 500));
  const trainers = await trainerNames(rows.map((row) => row.member.trainerUserId));
  return rows.map((row) => memberView(row.member, { name: row.name, phone: row.phone ?? null, email: row.email ?? null }, row.member.trainerUserId ? (trainers.get(row.member.trainerUserId) ?? null) : null));
}

function ownFirst(userId: string | null): SQL[] {
  return userId ? [desc(sql`(${gymMembers.trainerUserId} = ${userId})`)] : [];
}

/** Gym & Club fixes (C16): the active staff whose role holds `gym.fitness`, by name: whom a member's trainer is picked from. */
export async function listTrainers(viewer: GymViewer): Promise<Array<{ id: string; name: string }>> {
  requireAny(viewer, READ_GYM);
  const rows = await db
    .select({ id: users.id, name: users.name, email: users.email })
    .from(users)
    .innerJoin(roles, eq(roles._id, users.roleId))
    .where(and(eq(users.status, "active"), sql`'gym.fitness' = any(${roles.permissions})`))
    .orderBy(asc(users.name))
    .limit(500);
  return rows.map((row) => ({ id: row.id, name: row.name || row.email }));
}

async function papersOf(memberId: string, today: string): Promise<MemberPaperView[]> {
  const rows = await db.select().from(gymMemberPapers).where(eq(gymMemberPapers.memberId, memberId)).orderBy(desc(gymMemberPapers.createdAt));
  return rows.map((row) => ({
    id: row._id,
    kind: row.kind,
    title: row.title,
    fileUrl: row.fileUrl ?? null,
    number: row.number ?? null,
    expiresOn: row.expiresOn ?? null,
    expired: Boolean(row.expiresOn && row.expiresOn < today),
    status: row.status,
  }));
}

export async function readMember(id: string, viewer: GymViewer): Promise<MemberDetail> {
  requireAny(viewer, READ_GYM);
  const [row] = await db.select().from(gymMembers).where(eq(gymMembers._id, idOrNotFound(id, "Member"))).limit(1);
  if (!row) throw new NotFoundError("Member");
  const names = await customersOf([row.customerId]);
  const trainers = await trainerNames([row.trainerUserId]);
  return { ...memberView(row, names.get(row.customerId), row.trainerUserId ? (trainers.get(row.trainerUserId) ?? null) : null), papers: await papersOf(row._id, await shopToday()) };
}

/** The member a customer is (null: not a member). */
export async function memberOfCustomer(customerId: string, viewer: GymViewer): Promise<MemberDetail | null> {
  requireAny(viewer, [...READ_GYM, "pos.access"]);
  const [row] = await db.select({ id: gymMembers._id }).from(gymMembers).where(eq(gymMembers.customerId, idOrNotFound(customerId, "Customer"))).limit(1);
  return row ? readMember(row.id, { ...viewer, permissions: [...viewer.permissions, "gym.view"] }) : null;
}

export interface MemberInput {
  customerId?: string;
  memberNo?: string | null;
  memberType?: GymMemberType;
  photoUrl?: string | null;
  bloodGroup?: BloodGroup | null;
  occupation?: string | null;
  birthDate?: string | null;
  gender?: GymGender | null;
  trainerUserId?: string | null;
  emergencyName?: string | null;
  emergencyPhone?: string | null;
  emergencyRelation?: string | null;
  nomineeName?: string | null;
  nomineeRelation?: string | null;
  nomineePhone?: string | null;
  joinedOn?: string | null;
  medicalNote?: string | null;
  note?: string | null;
}

function fieldsOf(input: MemberInput, add: (field: string, message: string) => void) {
  if (input.memberType !== undefined && !(GYM_MEMBER_TYPES as readonly string[]).includes(input.memberType)) add("memberType", "Choose a membership type");
  if (input.bloodGroup !== undefined && input.bloodGroup !== null && !(BLOOD_GROUPS as readonly string[]).includes(input.bloodGroup)) add("bloodGroup", "Choose a blood group");
  if (input.birthDate && !isDay(input.birthDate)) add("birthDate", "A day as YYYY-MM-DD");
  if (input.gender !== undefined && input.gender !== null && !(GYM_GENDERS as readonly string[]).includes(input.gender)) add("gender", "Choose female, male, other or not said");
  if (input.trainerUserId && !isValidId(input.trainerUserId)) add("trainerUserId", "Choose a staff member");
  if (input.joinedOn && !isDay(input.joinedOn)) add("joinedOn", "A day as YYYY-MM-DD");
  if (input.photoUrl && !/^(https?:\/\/|\/)/.test(input.photoUrl)) add("photoUrl", "An uploaded photo's address");
  return {
    ...(input.memberType !== undefined ? { memberType: input.memberType } : {}),
    ...(input.photoUrl !== undefined ? { photoUrl: textOrNull(input.photoUrl, 1000) } : {}),
    ...(input.bloodGroup !== undefined ? { bloodGroup: input.bloodGroup ?? null } : {}),
    ...(input.occupation !== undefined ? { occupation: textOrNull(input.occupation, 120) } : {}),
    ...(input.birthDate !== undefined ? { birthDate: input.birthDate || null } : {}),
    ...(input.gender !== undefined ? { gender: input.gender ?? null } : {}),
    ...(input.trainerUserId !== undefined ? { trainerUserId: input.trainerUserId ? input.trainerUserId.toLowerCase() : null } : {}),
    ...(input.emergencyName !== undefined ? { emergencyName: textOrNull(input.emergencyName, 200) } : {}),
    ...(input.emergencyPhone !== undefined ? { emergencyPhone: textOrNull(input.emergencyPhone, 40) } : {}),
    ...(input.emergencyRelation !== undefined ? { emergencyRelation: textOrNull(input.emergencyRelation, 60) } : {}),
    ...(input.nomineeName !== undefined ? { nomineeName: textOrNull(input.nomineeName, 200) } : {}),
    ...(input.nomineeRelation !== undefined ? { nomineeRelation: textOrNull(input.nomineeRelation, 60) } : {}),
    ...(input.nomineePhone !== undefined ? { nomineePhone: textOrNull(input.nomineePhone, 40) } : {}),
    ...(input.medicalNote !== undefined ? { medicalNote: textOrNull(input.medicalNote, 500) } : {}),
    ...(input.note !== undefined ? { note: textOrNull(input.note, 500) } : {}),
  };
}

/**
 * Make a customer a member, inside the caller's transaction (an approved application does it too). The member no. is
 * typed or taken from the counter in `tx`. 409 when the customer is a member already.
 */
export async function createMemberIn(tx: Tx, input: MemberInput & { customerId: string }, viewer: GymViewer, today: string): Promise<string> {
  const { problems, add } = problemsBag();
  const fields = fieldsOf(input, add);
  const typed = clean(input.memberNo).slice(0, 40);
  failIf(problems);
  const [customer] = await tx.select({ id: customers._id }).from(customers).where(eq(customers._id, input.customerId)).limit(1);
  if (!customer) throw new NotFoundError("Customer");
  const [existing] = await tx.select({ id: gymMembers._id }).from(gymMembers).where(eq(gymMembers.customerId, input.customerId)).limit(1);
  if (existing) throw new ConflictError("This customer is a member already", { memberId: existing.id });
  const memberNo = typed || (await nextDocumentNumber({ ...MEMBER_NUMBER, width: MEMBER_NO_WIDTH, tx }));
  try {
    const [row] = await tx
      .insert(gymMembers)
      .values({ customerId: input.customerId, memberNo, joinedOn: input.joinedOn || today, createdBy: actorId(viewer), ...fields })
      .returning({ id: gymMembers._id });
    return row!.id;
  } catch (error) {
    if (isUniqueViolation(error)) throw new ConflictError("That member no. is taken", { field: "memberNo" });
    throw error;
  }
}

/** Create (`id` null: needs `customerId`) or change a member's record. */
export async function saveMember(id: string | null, input: MemberInput, viewer: GymViewer): Promise<MemberDetail> {
  requireAny(viewer, WRITE_MEMBERS);
  const today = await shopToday();
  if (!id) {
    const customerId = idOrNotFound(input.customerId, "Customer");
    await prepareMemberNumber();
    const memberId = await withTransaction("gym.members.create", (tx) => createMemberIn(tx, { ...input, customerId }, viewer, today));
    return readMember(memberId, viewer);
  }
  const memberId = idOrNotFound(id, "Member");
  const { problems, add } = problemsBag();
  const fields = fieldsOf(input, add);
  const typed = input.memberNo !== undefined ? clean(input.memberNo).slice(0, 40) : undefined;
  if (typed === "") add("memberNo", "A member no.");
  failIf(problems);
  try {
    const updated = await db
      .update(gymMembers)
      .set({ ...fields, ...(typed ? { memberNo: typed } : {}), ...(input.joinedOn ? { joinedOn: input.joinedOn } : {}), updatedAt: new Date() })
      .where(eq(gymMembers._id, memberId))
      .returning({ id: gymMembers._id });
    if (updated.length === 0) throw new NotFoundError("Member");
  } catch (error) {
    if (isUniqueViolation(error)) throw new ConflictError("That member no. is taken", { field: "memberNo" });
    throw error;
  }
  return readMember(memberId, viewer);
}

/** Suspend, bring back or mark left (the day kept). */
export async function setMemberStatus(id: string, status: GymMemberStatus, viewer: GymViewer): Promise<MemberDetail> {
  requireAny(viewer, WRITE_MEMBERS);
  if (!(GYM_MEMBER_STATUSES as readonly string[]).includes(status)) failIf({ status: ["active, suspended or left"] });
  const memberId = idOrNotFound(id, "Member");
  const today = await shopToday();
  const updated = await db
    .update(gymMembers)
    .set({ status, leftOn: status === "left" ? sql`coalesce(${gymMembers.leftOn}, ${today}::date)` : null, updatedAt: new Date() })
    .where(eq(gymMembers._id, memberId))
    .returning({ id: gymMembers._id });
  if (updated.length === 0) throw new NotFoundError("Member");
  return readMember(memberId, viewer);
}

export interface PaperInput {
  kind: GymPaperKind;
  title: string;
  fileUrl?: string | null;
  number?: string | null;
  expiresOn?: string | null;
}

export async function addMemberPaper(memberId: string, input: PaperInput, viewer: GymViewer): Promise<MemberDetail> {
  requireAny(viewer, WRITE_MEMBERS);
  const id = idOrNotFound(memberId, "Member");
  const { problems, add } = problemsBag();
  if (!(GYM_PAPER_KINDS as readonly string[]).includes(input.kind)) add("kind", "Choose what the paper is");
  const title = clean(input.title).slice(0, 160);
  if (!title) add("title", "A title");
  if (input.expiresOn && !isDay(input.expiresOn)) add("expiresOn", "A day as YYYY-MM-DD");
  if (input.fileUrl && !/^(https?:\/\/|\/)/.test(input.fileUrl)) add("fileUrl", "An uploaded file's address");
  failIf(problems);
  const [member] = await db.select({ id: gymMembers._id }).from(gymMembers).where(eq(gymMembers._id, id)).limit(1);
  if (!member) throw new NotFoundError("Member");
  await db.insert(gymMemberPapers).values({ memberId: id, kind: input.kind, title, fileUrl: textOrNull(input.fileUrl, 1000), number: textOrNull(input.number, 80), expiresOn: input.expiresOn || null, createdBy: actorId(viewer) });
  return readMember(id, viewer);
}

export async function removeMemberPaper(paperId: string, viewer: GymViewer): Promise<MemberDetail> {
  requireAny(viewer, WRITE_MEMBERS);
  const [row] = await db.update(gymMemberPapers).set({ status: "removed", updatedAt: new Date() }).where(eq(gymMemberPapers._id, idOrNotFound(paperId, "Paper"))).returning({ memberId: gymMemberPapers.memberId });
  if (!row) throw new NotFoundError("Paper");
  return readMember(row.memberId, viewer);
}
