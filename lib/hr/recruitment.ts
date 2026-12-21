import "server-only";

import { and, asc, count, desc, eq, ilike, inArray, isNotNull, isNull, or, sql, type SQL } from "drizzle-orm";
import { ApiError, AuthorizationError, ConflictError, NotFoundError, ValidationError } from "@/lib/api/errors";
import { canAccessLocation } from "@/lib/access/scope";
import { audit, createSystemAuditContext } from "@/lib/audit";
import { checkDocumentFile, deleteDocumentFile, documentDownload, storeDocumentFile, type DocumentFile } from "@/lib/hr/employee-document-files";
import { createEmployee } from "@/lib/hr/employees";
import type { EmployeeView } from "@/lib/hr/employee-view";
import { hrCan, type HrActor } from "@/lib/hr/hr-actor";
import { hrOn } from "@/lib/hr/hr-switch";
import { hrDay } from "@/lib/hr/hr-time";
import { businessTimeZone } from "@/lib/hr/hr-time-server";
import type { AppraisalCriterion, AppraisalScores, CandidateEventKind, EmploymentType, HrPrivateFile, JobOpeningStatus } from "@/lib/hr/hr-values";
import { makeCandidateLetter, previewCandidateLetter, type CandidateLetterFacts, type CandidateLetterInput } from "@/lib/hr/letters";
import type { LetterKind } from "@/lib/hr/hr-values";
import {
  FREE_SCALE_MAX,
  OFFER_NOTE_MARK,
  candidateStatus,
  emailKey,
  firstStage,
  interviewScore,
  isCandidateEraseDue,
  moveProblem,
  offerNoteTitle,
  phoneKey,
  scoresProblem,
  stageOfRole,
  stageRole,
  type CandidateStatus,
  type MoveProblem,
} from "@/lib/hr/recruitment-rules";
import type {
  CandidateCreateInput,
  CandidateEventInput,
  CandidateHireInput,
  CandidateListQuery,
  CandidateUpdateInput,
  OpeningInput,
  OpeningUpdate,
} from "@/lib/hr/recruitment-schemas";
import { CandidateCreateSchema, CandidateUpdateSchema, OpeningSchema } from "@/lib/hr/recruitment-schemas";
import { isValidId } from "@/lib/ids";
import { assertLocationsInScope } from "@/lib/locations/locations";
import { getDb } from "@/lib/pg/client";
import { employeeDocuments, employees, hrAppraisalForms, hrCandidateEvents, hrCandidates, hrDepartments, hrJobOpenings, locations } from "@/lib/pg/schema";
import { withTransaction, type Tx } from "@/lib/pg/transaction";
import { normalizeHrSettings } from "@/lib/settings/sections/hr";
import { getSettingsLean } from "@/lib/settings/settings-store";
import type { PrivateDownload } from "@/lib/storage";

/**
 * Recruitment (docs/HRM2_PLAN.md §4.15, E4, Q23), while Settings → HR
 * switches it on. From inside only: there is no public application page (E4).
 *
 * - **Openings** (`hr_job_openings`): a post to fill, at a branch or any.
 * - **Candidates** (`hr_candidates`), typed in by HR, warned when their phone
 *   or email matches someone kept already; their CV in private storage.
 * - **The board**: Settings → HR's stages as columns. Every move, note,
 *   interview (scores by criterion, an appraisal form's if one is picked)
 *   and offer letter is a row of `hr_candidate_events`.
 * - **Hire**: the Add employee path itself (`createEmployee`), so the new
 *   file gets the joining checklist and probation as any other; the CV moves
 *   onto the file's documents, and the candidate keeps the file's id.
 * - **Reject**, with a reason; Settings → HR "Erase rejected candidates
 *   after" months later, the housekeeping job erases all but the name.
 *
 * Who: `hr.manage_recruitment`; hiring takes `hr.manage_employees` too (the
 * Add employee path checks), an offer letter `hr.manage_letters`. A
 * branch-bound person sees the openings of their branches, the openings for
 * any branch, and candidates for no opening. The activity log never carries a
 * candidate's details (§4.22): not their name, phone, email, notes, scores or
 * the reason they were rejected, only that a candidate was added or changed.
 */

const MANAGE = "hr.manage_recruitment";
const LIST_LIMIT = 500;

function assertManage(actor: Pick<HrActor, "isOwner" | "permissions">): void {
  if (!hrCan(actor, MANAGE)) throw new AuthorizationError("Recruitment takes the permission to manage recruitment");
}

const STALE = "Someone else changed this candidate since you opened it. Reload and make your change again.";
const ERASED = "This candidate's details were erased";

async function recruitmentSettings() {
  const settings = await getSettingsLean();
  return { settings, ...normalizeHrSettings(settings.hr).recruitment };
}

// ---------------------------------------------------------------------------
// Branch scope

function openingScopeSql(actor: Pick<HrActor, "scope">): SQL | undefined {
  const ids = actor.scope.locationIds;
  if (ids === null) return undefined;
  return ids.length > 0 ? or(isNull(hrJobOpenings.locationId), inArray(hrJobOpenings.locationId, [...ids])) : isNull(hrJobOpenings.locationId);
}

/** A candidate is in scope with no opening, or when their opening is. */
function candidateScopeSql(actor: Pick<HrActor, "scope">): SQL | undefined {
  const opening = openingScopeSql(actor);
  return opening ? or(isNull(hrCandidates.openingId), opening) : undefined;
}

// ---------------------------------------------------------------------------
// Openings

export interface OpeningView {
  id: string;
  title: string;
  locationId: string | null;
  locationName: string | null;
  departmentId: string | null;
  departmentName: string | null;
  headcount: number;
  employmentType: EmploymentType;
  description: string | null;
  status: JobOpeningStatus;
  /** Candidates still in the running, and those hired. */
  active: number;
  hired: number;
  createdBy: string | null;
  createdAt: string;
}

const OPENING_COLUMNS = {
  _id: hrJobOpenings._id,
  title: hrJobOpenings.title,
  locationId: hrJobOpenings.locationId,
  locationName: locations.name,
  departmentId: hrJobOpenings.departmentId,
  departmentName: hrDepartments.name,
  headcount: hrJobOpenings.headcount,
  employmentType: hrJobOpenings.employmentType,
  description: hrJobOpenings.description,
  status: hrJobOpenings.status,
  createdByName: hrJobOpenings.createdByName,
  createdAt: hrJobOpenings.createdAt,
};

async function openingRows(where: SQL | undefined) {
  return getDb()
    .select(OPENING_COLUMNS)
    .from(hrJobOpenings)
    .leftJoin(locations, eq(locations._id, hrJobOpenings.locationId))
    .leftJoin(hrDepartments, eq(hrDepartments._id, hrJobOpenings.departmentId))
    .where(where)
    .orderBy(sql`case ${hrJobOpenings.status} when 'open' then 0 when 'on_hold' then 1 else 2 end`, desc(hrJobOpenings.createdAt), desc(hrJobOpenings._id));
}

type OpeningRow = Awaited<ReturnType<typeof openingRows>>[number];

async function openingCounts(ids: readonly string[]): Promise<Map<string, { active: number; hired: number }>> {
  const counts = new Map<string, { active: number; hired: number }>();
  if (ids.length === 0) return counts;
  const rows = await getDb()
    .select({
      openingId: hrCandidates.openingId,
      active: sql<number>`count(*) filter (where ${hrCandidates.employeeId} is null and ${hrCandidates.rejectedReason} is null and ${hrCandidates.erasedAt} is null)`.mapWith(Number),
      hired: sql<number>`count(*) filter (where ${hrCandidates.employeeId} is not null)`.mapWith(Number),
    })
    .from(hrCandidates)
    .where(inArray(hrCandidates.openingId, [...ids]))
    .groupBy(hrCandidates.openingId);
  for (const row of rows) if (row.openingId) counts.set(row.openingId, { active: row.active, hired: row.hired });
  return counts;
}

function openingView(row: OpeningRow, counts: { active: number; hired: number } | undefined): OpeningView {
  return {
    id: row._id,
    title: row.title,
    locationId: row.locationId,
    locationName: row.locationName,
    departmentId: row.departmentId,
    departmentName: row.departmentName,
    headcount: row.headcount,
    employmentType: row.employmentType,
    description: row.description,
    status: row.status,
    active: counts?.active ?? 0,
    hired: counts?.hired ?? 0,
    createdBy: row.createdByName,
    createdAt: new Date(row.createdAt).toISOString(),
  };
}

export async function listOpenings(actor: HrActor): Promise<OpeningView[]> {
  assertManage(actor);
  const rows = await openingRows(openingScopeSql(actor));
  const counts = await openingCounts(rows.map((row) => row._id));
  return rows.map((row) => openingView(row, counts.get(row._id)));
}

async function loadOpening(actor: HrActor, id: string): Promise<OpeningRow> {
  if (!isValidId(id)) throw new NotFoundError("Job opening");
  const [row] = await openingRows(and(eq(hrJobOpenings._id, id), openingScopeSql(actor)));
  if (!row) throw new NotFoundError("Job opening");
  return row;
}

async function assertOpeningPlace(actor: HrActor, locationId: string | null | undefined, departmentId: string | null | undefined): Promise<void> {
  if (locationId) await assertLocationsInScope(actor.scope, [locationId]);
  else if (actor.scope.locationIds !== null) throw new AuthorizationError("Pick one of your branches");
  if (departmentId) {
    const [department] = isValidId(departmentId) ? await getDb().select({ _id: hrDepartments._id }).from(hrDepartments).where(eq(hrDepartments._id, departmentId)).limit(1) : [];
    if (!department) throw new ValidationError({ departmentId: ["That department was not found"] });
  }
}

export async function createOpening(actor: HrActor, input: OpeningInput): Promise<OpeningView> {
  assertManage(actor);
  const data = OpeningSchema.parse(input);
  await assertOpeningPlace(actor, data.locationId, data.departmentId);
  const [row] = await getDb()
    .insert(hrJobOpenings)
    .values({
      title: data.title,
      locationId: data.locationId ?? null,
      departmentId: data.departmentId ?? null,
      headcount: data.headcount,
      employmentType: data.employmentType,
      description: data.description,
      createdByUserId: actor.id,
      createdByName: actor.name,
    })
    .returning({ _id: hrJobOpenings._id });
  const opening = await loadOpening(actor, row!._id);
  await audit(actor.audit, {
    action: "CREATE",
    resource: "jobOpening",
    resourceId: opening._id,
    resourceName: opening.title,
    changes: { after: { title: opening.title, headcount: opening.headcount, status: opening.status }, summary: `Opened the job "${opening.title}"` },
  });
  return openingView(opening, undefined);
}

export async function updateOpening(actor: HrActor, id: string, input: OpeningUpdate): Promise<OpeningView> {
  assertManage(actor);
  const before = await loadOpening(actor, id);
  const set: Partial<typeof hrJobOpenings.$inferInsert> = {};
  for (const key of ["title", "locationId", "departmentId", "headcount", "employmentType", "description", "status"] as const) {
    if (input[key] !== undefined && input[key] !== before[key]) (set as Record<string, unknown>)[key] = input[key];
  }
  if (Object.keys(set).length === 0) return openingView(before, (await openingCounts([before._id])).get(before._id));
  if (set.locationId !== undefined || set.departmentId !== undefined) {
    await assertOpeningPlace(actor, set.locationId === undefined ? before.locationId : set.locationId, set.departmentId === undefined ? null : set.departmentId);
  }
  await getDb().update(hrJobOpenings).set({ ...set, updatedAt: new Date() }).where(eq(hrJobOpenings._id, before._id));
  const after = await loadOpening(actor, before._id);
  const fields = Object.keys(set);
  const pick = (row: OpeningRow) => ({ title: row.title, headcount: row.headcount, status: row.status, employmentType: row.employmentType });
  const statusOnly = fields.length === 1 && set.status !== undefined;
  await audit(actor.audit, {
    action: statusOnly ? "STATUS_CHANGE" : "UPDATE",
    resource: "jobOpening",
    resourceId: after._id,
    resourceName: after.title,
    changes: {
      before: pick(before),
      after: pick(after),
      fields,
      summary: statusOnly ? `Set the job "${after.title}" to ${after.status.replace("_", " ")}` : `Changed the job "${after.title}"`,
    },
  });
  return openingView(after, (await openingCounts([after._id])).get(after._id));
}

// ---------------------------------------------------------------------------
// Candidates

export interface CandidateView {
  id: string;
  openingId: string | null;
  openingTitle: string | null;
  name: string;
  phone: string | null;
  email: string | null;
  source: string | null;
  stage: string;
  rating: number | null;
  status: CandidateStatus;
  rejectedReason: string | null;
  employeeId: string | null;
  employeeCode: string | null;
  cv: { name: string; contentType: string; size: number } | null;
  erased: boolean;
  /** Interviews held, and the average of their overall scores. */
  interviews: number;
  score: number | null;
  version: number;
  createdAt: string;
  updatedAt: string;
}

export interface CandidateEventView {
  id: string;
  kind: CandidateEventKind;
  fromStage: string | null;
  toStage: string | null;
  scores: AppraisalScores | null;
  /** The interview's overall score: the average of its criteria. */
  score: number | null;
  note: string | null;
  /** Set when the event is an offer letter made: its title. */
  offerTitle: string | null;
  by: string | null;
  createdAt: string;
}

export interface CandidateDetail extends CandidateView {
  opening: { id: string; title: string; locationId: string | null; departmentId: string | null; departmentName: string | null; employmentType: EmploymentType } | null;
  events: CandidateEventView[];
}

const CANDIDATE_COLUMNS = {
  _id: hrCandidates._id,
  openingId: hrCandidates.openingId,
  openingTitle: hrJobOpenings.title,
  openingLocationId: hrJobOpenings.locationId,
  openingDepartmentId: hrJobOpenings.departmentId,
  openingEmploymentType: hrJobOpenings.employmentType,
  openingStatus: hrJobOpenings.status,
  name: hrCandidates.name,
  phone: hrCandidates.phone,
  email: hrCandidates.email,
  source: hrCandidates.source,
  stage: hrCandidates.stage,
  rating: hrCandidates.rating,
  cvDocument: hrCandidates.cvDocument,
  rejectedReason: hrCandidates.rejectedReason,
  employeeId: hrCandidates.employeeId,
  employeeCode: employees.code,
  erasedAt: hrCandidates.erasedAt,
  version: hrCandidates.version,
  createdAt: hrCandidates.createdAt,
  updatedAt: hrCandidates.updatedAt,
};

async function candidateRows(where: SQL | undefined, limit = LIST_LIMIT) {
  return getDb()
    .select(CANDIDATE_COLUMNS)
    .from(hrCandidates)
    .leftJoin(hrJobOpenings, eq(hrJobOpenings._id, hrCandidates.openingId))
    .leftJoin(employees, eq(employees._id, hrCandidates.employeeId))
    .where(where)
    .orderBy(desc(hrCandidates.updatedAt), desc(hrCandidates._id))
    .limit(limit);
}

type CandidateRow = Awaited<ReturnType<typeof candidateRows>>[number];

/** The interviews of some candidates: how many, and the average overall score. */
async function interviewSummaries(ids: readonly string[]): Promise<Map<string, { interviews: number; score: number | null }>> {
  const summaries = new Map<string, { interviews: number; score: number | null }>();
  if (ids.length === 0) return summaries;
  const rows = await getDb()
    .select({ candidateId: hrCandidateEvents.candidateId, scores: hrCandidateEvents.scores })
    .from(hrCandidateEvents)
    .where(and(inArray(hrCandidateEvents.candidateId, [...ids]), eq(hrCandidateEvents.kind, "interview")));
  const grouped = new Map<string, number[]>();
  const held = new Map<string, number>();
  for (const row of rows) {
    held.set(row.candidateId, (held.get(row.candidateId) ?? 0) + 1);
    const score = row.scores ? interviewScore(row.scores) : null;
    if (score !== null) grouped.set(row.candidateId, [...(grouped.get(row.candidateId) ?? []), score]);
  }
  for (const [id, interviews] of held) {
    const scores = grouped.get(id) ?? [];
    summaries.set(id, { interviews, score: scores.length ? Math.round((scores.reduce((a, b) => a + b, 0) / scores.length) * 100) / 100 : null });
  }
  return summaries;
}

function candidateView(row: CandidateRow, summary: { interviews: number; score: number | null } | undefined): CandidateView {
  return {
    id: row._id,
    openingId: row.openingId,
    openingTitle: row.openingTitle,
    name: row.name,
    phone: row.phone,
    email: row.email,
    source: row.source,
    stage: row.stage,
    rating: row.rating,
    status: candidateStatus(row),
    rejectedReason: row.rejectedReason,
    employeeId: row.employeeId,
    employeeCode: row.employeeCode,
    cv: row.cvDocument ? { name: row.cvDocument.name, contentType: row.cvDocument.contentType, size: row.cvDocument.size } : null,
    erased: row.erasedAt !== null,
    interviews: summary?.interviews ?? 0,
    score: summary?.score ?? null,
    version: row.version,
    createdAt: new Date(row.createdAt).toISOString(),
    updatedAt: new Date(row.updatedAt).toISOString(),
  };
}

function statusSql(status: CandidateListQuery["status"]): SQL | undefined {
  if (status === "hired") return isNotNull(hrCandidates.employeeId);
  if (status === "rejected") return and(isNull(hrCandidates.employeeId), or(isNotNull(hrCandidates.rejectedReason), isNotNull(hrCandidates.erasedAt)));
  if (status === "active") return and(isNull(hrCandidates.employeeId), isNull(hrCandidates.rejectedReason), isNull(hrCandidates.erasedAt));
  return undefined;
}

export async function listCandidates(actor: HrActor, query: Partial<CandidateListQuery> = {}): Promise<CandidateView[]> {
  assertManage(actor);
  const search = query.q?.trim();
  const pattern = search ? `%${search.replace(/[\\%_]/g, (char) => `\\${char}`)}%` : null;
  const rows = await candidateRows(
    and(
      candidateScopeSql(actor),
      query.openingId ? (isValidId(query.openingId) ? eq(hrCandidates.openingId, query.openingId) : sql`false`) : undefined,
      statusSql(query.status ?? "all"),
      pattern ? or(ilike(hrCandidates.name, pattern), ilike(hrCandidates.phone, pattern), ilike(hrCandidates.email, pattern), ilike(hrCandidates.source, pattern)) : undefined,
    ),
  );
  const summaries = await interviewSummaries(rows.map((row) => row._id));
  return rows.map((row) => candidateView(row, summaries.get(row._id)));
}

async function loadCandidate(actor: HrActor, id: string): Promise<CandidateRow> {
  if (!isValidId(id)) throw new NotFoundError("Candidate");
  const [row] = await candidateRows(and(eq(hrCandidates._id, id), candidateScopeSql(actor)), 1);
  if (!row) throw new NotFoundError("Candidate");
  return row;
}

function eventView(row: typeof hrCandidateEvents.$inferSelect): CandidateEventView {
  return {
    id: row._id,
    kind: row.kind,
    fromStage: row.fromStage,
    toStage: row.toStage,
    scores: row.scores ?? null,
    score: row.scores ? interviewScore(row.scores) : null,
    note: row.note,
    offerTitle: offerNoteTitle(row.note),
    by: row.byName,
    createdAt: new Date(row.createdAt).toISOString(),
  };
}

export async function getCandidate(actor: HrActor, id: string): Promise<CandidateDetail> {
  assertManage(actor);
  const row = await loadCandidate(actor, id);
  const events = await getDb()
    .select()
    .from(hrCandidateEvents)
    .where(eq(hrCandidateEvents.candidateId, row._id))
    .orderBy(desc(hrCandidateEvents.createdAt), desc(hrCandidateEvents._id));
  let opening: CandidateDetail["opening"] = null;
  if (row.openingId) {
    const [department] = row.openingDepartmentId
      ? await getDb().select({ name: hrDepartments.name }).from(hrDepartments).where(eq(hrDepartments._id, row.openingDepartmentId)).limit(1)
      : [];
    opening = {
      id: row.openingId,
      title: row.openingTitle ?? "",
      locationId: row.openingLocationId,
      departmentId: row.openingDepartmentId,
      departmentName: department?.name ?? null,
      employmentType: row.openingEmploymentType ?? "full_time",
    };
  }
  const summary = await interviewSummaries([row._id]);
  return { ...candidateView(row, summary.get(row._id)), opening, events: events.map(eventView) };
}

// ---------------------------------------------------------------------------
// The duplicate warning

export interface CandidateDuplicate {
  kind: "candidate" | "employee";
  id: string;
  name: string;
  /** A candidate's stage and opening, or an employee's number. */
  detail: string | null;
  match: "phone" | "email";
}

/** Who else is kept with the same phone or email: other candidates (not erased) and HR files. */
export async function findDuplicates(actor: HrActor, phone: string | null | undefined, email: string | null | undefined, exceptId?: string): Promise<CandidateDuplicate[]> {
  const phoneMatch = phoneKey(phone);
  const emailMatch = emailKey(email);
  if (!phoneMatch && !emailMatch) return [];
  const phoneSql = (column: typeof hrCandidates.phone | typeof employees.phone) => sql`right(regexp_replace(coalesce(${column}, ''), '\\D', '', 'g'), 10) = ${phoneMatch}`;
  const emailSql = (column: typeof hrCandidates.email | typeof employees.email) => sql`lower(trim(${column})) = ${emailMatch}`;
  const matchOf = (row: { phone: string | null; email: string | null }): "phone" | "email" => (phoneMatch && phoneKey(row.phone) === phoneMatch ? "phone" : "email");

  const candidateMatch = or(phoneMatch ? phoneSql(hrCandidates.phone) : undefined, emailMatch ? emailSql(hrCandidates.email) : undefined);
  const candidates = await candidateRows(and(candidateMatch, isNull(hrCandidates.erasedAt), exceptId ? sql`${hrCandidates._id} <> ${exceptId}` : undefined, candidateScopeSql(actor)), 10);
  const employeeMatch = or(phoneMatch ? phoneSql(employees.phone) : undefined, emailMatch ? emailSql(employees.email) : undefined);
  const people = await getDb()
    .select({ _id: employees._id, name: employees.name, code: employees.code, phone: employees.phone, email: employees.email, homeLocationId: employees.homeLocationId })
    .from(employees)
    .where(and(employeeMatch, isNull(employees.erasedAt)))
    .limit(10);
  return [
    ...candidates
      .filter((row) => row._id !== exceptId)
      .map((row) => ({ kind: "candidate" as const, id: row._id, name: row.name, detail: [row.openingTitle, row.stage].filter(Boolean).join(" · ") || null, match: matchOf(row) })),
    ...people
      .filter((row) => canAccessLocation(actor.scope, row.homeLocationId))
      .map((row) => ({ kind: "employee" as const, id: row._id, name: row.name, detail: row.code, match: matchOf(row) })),
  ];
}

function duplicateRefusal(duplicates: CandidateDuplicate[]): ApiError {
  const error = new ApiError("Someone with this phone or email is kept already", 409, "CANDIDATE_DUPLICATE");
  error.details = { duplicates };
  return error;
}

// ---------------------------------------------------------------------------
// Adding and changing a candidate

/** The activity log's row of a candidate: that it happened, never who they are (§4.22). */
async function auditCandidate(
  actor: { audit: HrActor["audit"] },
  candidateId: string,
  action: "CREATE" | "UPDATE" | "STATUS_CHANGE" | "DELETE" | "EXPORT",
  summary: string,
  extra: { fields?: string[]; metadata?: Record<string, unknown> } = {},
): Promise<void> {
  await audit(actor.audit, {
    action,
    resource: "candidate",
    resourceId: candidateId,
    resourceName: "Candidate",
    changes: { fields: extra.fields, summary },
    metadata: extra.metadata,
  });
}

async function openingForCandidate(actor: HrActor, openingId: string | null | undefined): Promise<OpeningRow | null> {
  if (!openingId) return null;
  const opening = await loadOpening(actor, openingId);
  if (opening.status === "closed") throw new ApiError("This opening is closed: open it again first", 409, "OPENING_CLOSED");
  return opening;
}

export async function createCandidate(actor: HrActor, input: CandidateCreateInput): Promise<CandidateView> {
  assertManage(actor);
  const data = CandidateCreateSchema.parse(input);
  const { stages } = await recruitmentSettings();
  const opening = await openingForCandidate(actor, data.openingId);
  const stage = data.stage ?? firstStage(stages);
  if (!stages.includes(stage)) throw new ValidationError({ stage: ["Pick one of your stages"] });
  if (stageRole(stage)) throw new ValidationError({ stage: ["Add them to a step first: hire and reject have their own buttons"] });
  if (!data.allowDuplicate) {
    const duplicates = await findDuplicates(actor, data.phone, data.email);
    if (duplicates.length > 0) throw duplicateRefusal(duplicates);
  }
  const id = await withTransaction("hr.candidate.create", async (tx) => {
    const [row] = await tx
      .insert(hrCandidates)
      .values({
        openingId: opening?._id ?? null,
        name: data.name,
        phone: data.phone,
        email: data.email,
        source: data.source,
        stage,
        rating: data.rating ?? null,
        createdByUserId: actor.id,
        createdByName: actor.name,
      })
      .returning({ _id: hrCandidates._id });
    await tx.insert(hrCandidateEvents).values({ candidateId: row!._id, kind: "stage", fromStage: null, toStage: stage, byUserId: actor.id, byName: actor.name });
    return row!._id;
  });
  await auditCandidate(actor, id, "CREATE", opening ? `Added a candidate for the job "${opening.title}"` : "Added a candidate", {
    metadata: { openingId: opening?._id ?? null, stage },
  });
  return candidateView(await loadCandidate(actor, id), undefined);
}

/** Locks a candidate in the transaction and checks it is the version the change was read at. */
async function lockCandidate(tx: Tx, id: string, version: number | undefined) {
  const [locked] = await tx.select().from(hrCandidates).where(eq(hrCandidates._id, id)).for("update");
  if (!locked) throw new NotFoundError("Candidate");
  if (version !== undefined && locked.version !== version) throw new ConflictError(STALE);
  return locked;
}

export async function updateCandidate(actor: HrActor, id: string, input: CandidateUpdateInput): Promise<CandidateView> {
  assertManage(actor);
  const data = CandidateUpdateSchema.parse(input);
  const before = await loadCandidate(actor, id);
  if (before.erasedAt) throw new ValidationError(ERASED);
  const set: Partial<typeof hrCandidates.$inferInsert> = {};
  for (const key of ["name", "phone", "email", "source", "rating"] as const) {
    if (data[key] !== undefined && data[key] !== before[key]) (set as Record<string, unknown>)[key] = data[key];
  }
  if (data.openingId !== undefined && data.openingId !== before.openingId) {
    set.openingId = (await openingForCandidate(actor, data.openingId))?._id ?? null;
  }
  if (Object.keys(set).length === 0) return candidateView(before, (await interviewSummaries([before._id])).get(before._id));
  if (!data.allowDuplicate && (set.phone !== undefined || set.email !== undefined)) {
    const duplicates = await findDuplicates(actor, set.phone ?? null, set.email ?? null, before._id);
    if (duplicates.length > 0) throw duplicateRefusal(duplicates);
  }
  await withTransaction("hr.candidate.update", async (tx) => {
    await lockCandidate(tx, before._id, data.version);
    await tx
      .update(hrCandidates)
      .set({ ...set, version: sql`${hrCandidates.version} + 1`, updatedAt: new Date() })
      .where(eq(hrCandidates._id, before._id));
  });
  // The names of the fields changed, never their values.
  const fields = Object.keys(set);
  await auditCandidate(actor, before._id, "UPDATE", "Changed a candidate's details", { fields });
  return candidateView(await loadCandidate(actor, before._id), (await interviewSummaries([before._id])).get(before._id));
}

const MOVE_MESSAGES: Record<MoveProblem, string> = {
  same: "They are in that stage already",
  unknown_stage: "Pick one of your stages",
  hired: "They were hired: their HR file is where their story goes on",
  erased: ERASED,
  use_hire: "Use Hire: it makes their HR file",
  use_reject: "Use Reject: it asks for the reason",
};

function refuseMove(problem: MoveProblem): never {
  if (problem === "unknown_stage") throw new ValidationError({ stage: [MOVE_MESSAGES[problem]] });
  throw new ApiError(MOVE_MESSAGES[problem], 409, `CANDIDATE_MOVE_${problem.toUpperCase()}`);
}

/** Moves a candidate to another step of the board; a rejected candidate moved to a step is back in the running. */
export async function moveCandidate(actor: HrActor, id: string, input: { stage: string; version: number }): Promise<CandidateView> {
  assertManage(actor);
  const before = await loadCandidate(actor, id);
  const { stages } = await recruitmentSettings();
  const reopened = await withTransaction("hr.candidate.move", async (tx) => {
    const locked = await lockCandidate(tx, before._id, input.version);
    const problem = moveProblem(locked, input.stage, stages);
    if (problem) refuseMove(problem);
    await tx
      .update(hrCandidates)
      .set({ stage: input.stage, rejectedReason: null, version: sql`${hrCandidates.version} + 1`, updatedAt: new Date() })
      .where(eq(hrCandidates._id, locked._id));
    await tx.insert(hrCandidateEvents).values({ candidateId: locked._id, kind: "stage", fromStage: locked.stage, toStage: input.stage, byUserId: actor.id, byName: actor.name });
    return { from: locked.stage, wasRejected: locked.rejectedReason !== null };
  });
  await auditCandidate(
    actor,
    before._id,
    "STATUS_CHANGE",
    reopened.wasRejected ? `Took a rejected candidate back, to "${input.stage}"` : `Moved a candidate from "${reopened.from}" to "${input.stage}"`,
    { metadata: { from: reopened.from, to: input.stage } },
  );
  return candidateView(await loadCandidate(actor, before._id), (await interviewSummaries([before._id])).get(before._id));
}

/** Checks an interview's scores (§4.15): a form's criteria on its scale, or criteria typed in, scored 1 to 5. */
async function checkInterview(input: Extract<CandidateEventInput, { kind: "interview" }>): Promise<void> {
  let scaleMax = FREE_SCALE_MAX;
  if (input.formId) {
    const [form] = isValidId(input.formId) ? await getDb().select().from(hrAppraisalForms).where(eq(hrAppraisalForms._id, input.formId)).limit(1) : [];
    if (!form) throw new ValidationError({ formId: ["That form was not found"] });
    scaleMax = form.scaleMax;
    const names = new Set(form.criteria.map((criterion) => criterion.name));
    if (Object.keys(input.scores).some((name) => !names.has(name))) throw new ValidationError({ scores: ["Score the form's own criteria"] });
  }
  if (Object.keys(input.scores).length === 0 && !input.note) throw new ValidationError({ scores: ["Score at least one criterion, or write a note"] });
  const problem = scoresProblem(input.scores, scaleMax);
  if (problem) throw new ValidationError({ scores: [problem] });
}

/** A note on a candidate, or an interview with its scores. */
export async function addCandidateEvent(actor: HrActor, id: string, input: CandidateEventInput): Promise<CandidateEventView> {
  assertManage(actor);
  const candidate = await loadCandidate(actor, id);
  if (candidate.erasedAt) throw new ValidationError(ERASED);
  if (input.kind === "interview") await checkInterview(input);
  const [row] = await getDb()
    .insert(hrCandidateEvents)
    .values({
      candidateId: candidate._id,
      kind: input.kind,
      note: input.note ?? null,
      scores: input.kind === "interview" ? input.scores : null,
      byUserId: actor.id,
      byName: actor.name,
    })
    .returning();
  await getDb().update(hrCandidates).set({ updatedAt: new Date() }).where(eq(hrCandidates._id, candidate._id));
  // Neither the note nor the scores: only that there is one.
  await auditCandidate(actor, candidate._id, "UPDATE", input.kind === "interview" ? "Recorded an interview with a candidate" : "Added a note to a candidate");
  return eventView(row!);
}

/** Rejects a candidate, with the reason (kept on the candidate, never in the activity log). */
export async function rejectCandidate(actor: HrActor, id: string, input: { reason: string; version: number }): Promise<CandidateView> {
  assertManage(actor);
  const before = await loadCandidate(actor, id);
  const { stages } = await recruitmentSettings();
  await withTransaction("hr.candidate.reject", async (tx) => {
    const locked = await lockCandidate(tx, before._id, input.version);
    if (locked.erasedAt) throw new ValidationError(ERASED);
    if (locked.employeeId) refuseMove("hired");
    if (locked.rejectedReason) throw new ApiError("They were rejected already", 409, "CANDIDATE_REJECTED");
    const to = stageOfRole(stages, "rejected") ?? locked.stage;
    await tx
      .update(hrCandidates)
      .set({ stage: to, rejectedReason: input.reason, version: sql`${hrCandidates.version} + 1`, updatedAt: new Date() })
      .where(eq(hrCandidates._id, locked._id));
    await tx.insert(hrCandidateEvents).values({ candidateId: locked._id, kind: "stage", fromStage: locked.stage, toStage: to, note: input.reason, byUserId: actor.id, byName: actor.name });
  });
  await auditCandidate(actor, before._id, "STATUS_CHANGE", "Rejected a candidate");
  return candidateView(await loadCandidate(actor, before._id), (await interviewSummaries([before._id])).get(before._id));
}

// ---------------------------------------------------------------------------
// Hiring

export interface HireResult {
  candidate: CandidateView;
  employee: EmployeeView;
}

/**
 * "Hire" (§4.15): the Add employee path itself (`createEmployee`), so the new
 * file gets the joining checklist and, while probation is switched on, its
 * probation; then the CV moves onto the file's documents and the candidate
 * keeps the file's id, in the hired stage when the list has one.
 *
 * The candidate is claimed first (its version moves on), so two people
 * pressing Hire at once make one file.
 */
export async function hireCandidate(actor: HrActor, id: string, input: CandidateHireInput): Promise<HireResult> {
  assertManage(actor);
  const before = await loadCandidate(actor, id);
  if (before.erasedAt) throw new ValidationError(ERASED);
  if (before.employeeId) refuseMove("hired");
  if (before.rejectedReason) throw new ApiError("They were rejected: take them back into a stage first", 409, "CANDIDATE_REJECTED");
  const { stages } = await recruitmentSettings();
  const { version, ...employeeInput } = input;
  const [claimed] = await getDb()
    .update(hrCandidates)
    .set({ version: sql`${hrCandidates.version} + 1` })
    .where(and(eq(hrCandidates._id, before._id), eq(hrCandidates.version, version), isNull(hrCandidates.employeeId), isNull(hrCandidates.erasedAt), isNull(hrCandidates.rejectedReason)))
    .returning({ version: hrCandidates.version });
  if (!claimed) throw new ConflictError(STALE);

  let employee: EmployeeView;
  try {
    employee = await createEmployee(actor, employeeInput);
  } catch (error) {
    // Nothing was made: give the claim back, so the form can be put right and sent again.
    await getDb()
      .update(hrCandidates)
      .set({ version: sql`${hrCandidates.version} - 1` })
      .where(and(eq(hrCandidates._id, before._id), eq(hrCandidates.version, claimed.version), isNull(hrCandidates.employeeId)));
    throw error;
  }

  const moved = await withTransaction("hr.candidate.hire", async (tx) => {
    const locked = await lockCandidate(tx, before._id, claimed.version);
    const to = stageOfRole(stages, "hired") ?? locked.stage;
    const cv = locked.cvDocument;
    if (cv) {
      await tx.insert(employeeDocuments).values({
        employeeId: employee.id,
        kind: "other",
        title: "CV",
        fileKey: cv.key,
        fileName: cv.name,
        contentType: cv.contentType,
        size: cv.size,
        uploadedByUserId: actor.id,
        uploadedByName: actor.name,
      });
    }
    await tx
      .update(hrCandidates)
      .set({ employeeId: employee.id, stage: to, cvDocument: null, version: sql`${hrCandidates.version} + 1`, updatedAt: new Date() })
      .where(eq(hrCandidates._id, locked._id));
    await tx.insert(hrCandidateEvents).values({ candidateId: locked._id, kind: "stage", fromStage: locked.stage, toStage: to, byUserId: actor.id, byName: actor.name });
    return Boolean(cv);
  });
  await auditCandidate(actor, before._id, "STATUS_CHANGE", `Hired a candidate as ${employee.code}`, { metadata: { employeeId: employee.id, cvMoved: moved } });
  return { candidate: candidateView(await loadCandidate(actor, before._id), (await interviewSummaries([before._id])).get(before._id)), employee };
}

// ---------------------------------------------------------------------------
// The CV, in private storage

/** Keeps a candidate's CV (a PDF or an image), replacing the one kept before. */
export async function setCandidateCv(actor: HrActor, id: string, file: DocumentFile): Promise<CandidateView> {
  assertManage(actor);
  const candidate = await loadCandidate(actor, id);
  if (candidate.erasedAt) throw new ValidationError(ERASED);
  if (candidate.employeeId) throw new ApiError("They were hired: their CV is on their HR file", 409, "CANDIDATE_MOVE_HIRED");
  const contentType = checkDocumentFile(file);
  const key = await storeDocumentFile(file, contentType);
  const stored: HrPrivateFile = { key, name: file.name.trim().slice(0, 255) || "cv", contentType, size: file.bytes.length };
  let previous: HrPrivateFile | null;
  try {
    previous = await withTransaction("hr.candidate.cv", async (tx) => {
      const locked = await lockCandidate(tx, candidate._id, undefined);
      await tx
        .update(hrCandidates)
        .set({ cvDocument: stored, version: sql`${hrCandidates.version} + 1`, updatedAt: new Date() })
        .where(eq(hrCandidates._id, candidate._id));
      return locked.cvDocument;
    });
  } catch (error) {
    await deleteDocumentFile(key);
    throw error;
  }
  if (previous) await deleteDocumentFile(previous.key);
  await auditCandidate(actor, candidate._id, "UPDATE", "Kept a CV for a candidate", { fields: ["cvDocument"] });
  return candidateView(await loadCandidate(actor, candidate._id), (await interviewSummaries([candidate._id])).get(candidate._id));
}

export async function removeCandidateCv(actor: HrActor, id: string): Promise<CandidateView> {
  assertManage(actor);
  const candidate = await loadCandidate(actor, id);
  if (!candidate.cvDocument) throw new NotFoundError("CV");
  await getDb()
    .update(hrCandidates)
    .set({ cvDocument: null, version: sql`${hrCandidates.version} + 1`, updatedAt: new Date() })
    .where(eq(hrCandidates._id, candidate._id));
  await deleteDocumentFile(candidate.cvDocument.key);
  await auditCandidate(actor, candidate._id, "UPDATE", "Removed a candidate's CV", { fields: ["cvDocument"] });
  return candidateView(await loadCandidate(actor, candidate._id), (await interviewSummaries([candidate._id])).get(candidate._id));
}

/** Opens a candidate's CV: a five-minute link, found through the candidate. */
export async function openCandidateCv(actor: HrActor, id: string): Promise<PrivateDownload & { fileName: string; contentType: string }> {
  assertManage(actor);
  const candidate = await loadCandidate(actor, id);
  if (!candidate.cvDocument) throw new NotFoundError("CV");
  const download = await documentDownload(candidate.cvDocument.key, candidate.cvDocument.name);
  await auditCandidate(actor, candidate._id, "EXPORT", "Opened a candidate's CV");
  return { ...download, fileName: candidate.cvDocument.name, contentType: candidate.cvDocument.contentType };
}

// ---------------------------------------------------------------------------
// The offer letter (§4.12's templates, the candidate's details)

async function letterFacts(row: CandidateRow): Promise<CandidateLetterFacts> {
  let department: string | null = null;
  if (row.openingDepartmentId) {
    const [found] = await getDb().select({ name: hrDepartments.name }).from(hrDepartments).where(eq(hrDepartments._id, row.openingDepartmentId)).limit(1);
    department = found?.name ?? null;
  }
  return { name: row.name, jobTitle: row.openingTitle, department, locationId: row.openingLocationId };
}

export async function previewOfferLetter(
  actor: HrActor,
  id: string,
  templateId: string,
  startsOn: string | null = null,
): Promise<{ templateId: string; title: string; body: string; kind: LetterKind }> {
  assertManage(actor);
  const candidate = await loadCandidate(actor, id);
  if (candidate.erasedAt) throw new ValidationError(ERASED);
  return previewCandidateLetter(actor, { ...(await letterFacts(candidate)), startsOn }, templateId);
}

/**
 * Makes an offer letter for a candidate (lib/hr/letters.ts): its page and its
 * PDF (base64; null without Chromium, when the page is printed instead), and
 * a note on their history that it was made. A letter is filed with an LTR-
 * number on an HR file; once hired, the file's Letters tab issues one.
 */
export async function makeOfferLetter(actor: HrActor, id: string, input: CandidateLetterInput): Promise<{ title: string; html: string; pdf: string | null }> {
  assertManage(actor);
  const candidate = await loadCandidate(actor, id);
  if (candidate.erasedAt) throw new ValidationError(ERASED);
  if (candidate.employeeId) throw new ApiError("They were hired: issue letters from their HR file", 409, "CANDIDATE_MOVE_HIRED");
  const letter = await makeCandidateLetter(actor, await letterFacts(candidate), input);
  await getDb()
    .insert(hrCandidateEvents)
    .values({ candidateId: candidate._id, kind: "note", note: `${OFFER_NOTE_MARK}${letter.title}`.slice(0, 2000), byUserId: actor.id, byName: actor.name });
  await getDb().update(hrCandidates).set({ updatedAt: new Date() }).where(eq(hrCandidates._id, candidate._id));
  await auditCandidate(actor, candidate._id, "EXPORT", `Made an offer letter for a candidate from the template "${letter.templateName}"`, {
    metadata: { templateId: letter.templateId, kind: letter.kind, pdf: letter.pdf !== null },
  });
  return { title: letter.title, html: letter.html, pdf: letter.pdf ? letter.pdf.toString("base64") : null };
}

// ---------------------------------------------------------------------------
// What the screens need besides the candidates

export interface RecruitmentForm {
  id: string;
  name: string;
  criteria: AppraisalCriterion[];
  scaleMax: number;
}

/** The stages, the erase setting, and the appraisal forms an interview may be scored on. */
export async function recruitmentMeta(actor: HrActor): Promise<{ stages: string[]; eraseAfterMonths: number | null; forms: RecruitmentForm[] }> {
  assertManage(actor);
  const { stages, eraseAfterMonths } = await recruitmentSettings();
  const forms = await getDb()
    .select({ id: hrAppraisalForms._id, name: hrAppraisalForms.name, criteria: hrAppraisalForms.criteria, scaleMax: hrAppraisalForms.scaleMax })
    .from(hrAppraisalForms)
    .where(eq(hrAppraisalForms.isActive, true))
    .orderBy(asc(hrAppraisalForms.name));
  return { stages, eraseAfterMonths, forms: forms.filter((form) => form.criteria.length > 0) };
}

/** How many candidates each stage holds, for the settings card's warning before a stage is renamed or removed. */
export async function candidatesByStage(): Promise<Record<string, number>> {
  const rows = await getDb()
    .select({ stage: hrCandidates.stage, total: count() })
    .from(hrCandidates)
    .where(and(isNull(hrCandidates.employeeId), isNull(hrCandidates.erasedAt)))
    .groupBy(hrCandidates.stage);
  return Object.fromEntries(rows.map((row) => [row.stage, row.total]));
}

// ---------------------------------------------------------------------------
// Erasing rejected candidates (Q23, the housekeeping job)

/**
 * The `hr-housekeeping` job's part (Q23): every rejected candidate rejected
 * at least Settings → HR "Erase rejected candidates after" months ago loses
 * all but their name: phone, email, source, rating, the reason, the CV (from
 * storage too), and the words and scores of every note and interview. The
 * stage moves stay, without words, so the pipeline's counts still add up.
 *
 * Runs while HR is on and the setting is set, whether or not recruitment is
 * switched on: switching recruitment off hides it, it does not stop the
 * clock on the privacy promise.
 */
export async function eraseDueCandidates(now = new Date()): Promise<{ erased: number }> {
  const stored = await getSettingsLean();
  if (!(await hrOn(stored))) return { erased: 0 };
  const { eraseAfterMonths } = normalizeHrSettings(stored.hr).recruitment;
  if (eraseAfterMonths === null) return { erased: 0 };
  const zone = await businessTimeZone(stored);
  const today = hrDay(now, zone);
  const rejectedAt = sql<Date | null>`(select max(${hrCandidateEvents.createdAt}) from ${hrCandidateEvents} where ${hrCandidateEvents.candidateId} = ${hrCandidates._id} and ${hrCandidateEvents.kind} = 'stage')`;
  const rows = await getDb()
    .select({ _id: hrCandidates._id, stage: hrCandidates.stage, employeeId: hrCandidates.employeeId, rejectedReason: hrCandidates.rejectedReason, erasedAt: hrCandidates.erasedAt, updatedAt: hrCandidates.updatedAt, rejectedAt })
    .from(hrCandidates)
    .where(and(isNotNull(hrCandidates.rejectedReason), isNull(hrCandidates.employeeId), isNull(hrCandidates.erasedAt)))
    .orderBy(asc(hrCandidates.updatedAt), asc(hrCandidates._id));
  let erased = 0;
  for (const row of rows) {
    const rejectedOn = hrDay(new Date(row.rejectedAt ?? row.updatedAt), zone);
    if (!isCandidateEraseDue({ ...row, rejectedOn }, eraseAfterMonths, today)) continue;
    const key = await withTransaction("hr.candidate.erase", async (tx) => {
      const [locked] = await tx.select().from(hrCandidates).where(and(eq(hrCandidates._id, row._id), isNull(hrCandidates.erasedAt))).for("update");
      if (!locked || locked.employeeId || !locked.rejectedReason) return undefined;
      await tx
        .update(hrCandidates)
        .set({ phone: null, email: null, source: null, rating: null, cvDocument: null, rejectedReason: null, erasedAt: now, version: sql`${hrCandidates.version} + 1`, updatedAt: now })
        .where(eq(hrCandidates._id, locked._id));
      await tx.update(hrCandidateEvents).set({ note: null, scores: null }).where(eq(hrCandidateEvents.candidateId, locked._id));
      return locked.cvDocument?.key ?? null;
    });
    if (key === undefined) continue;
    if (key) await deleteDocumentFile(key);
    erased += 1;
    await auditCandidate({ audit: createSystemAuditContext() }, row._id, "DELETE", `Erased a rejected candidate's details under Settings → HR "Erase rejected candidates after" (${eraseAfterMonths} months); the name and the stage moves kept`, {
      fields: ["phone", "email", "source", "rating", "cvDocument", "rejectedReason", "notes", "scores"],
      metadata: { erasure: "retention", cv: Boolean(key) },
    });
  }
  return { erased };
}
