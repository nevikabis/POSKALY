import "server-only";

import { createHash } from "node:crypto";
import { and, asc, count, desc, eq, exists, gt, inArray, isNotNull, isNull, lte, ne, or, sql } from "drizzle-orm";
import { alias } from "drizzle-orm/pg-core";
import { AuthorizationError, ConflictError, NotFoundError, ValidationError } from "@/lib/api/errors";
import { audit } from "@/lib/audit";
import { addDays, businessDay } from "@/lib/dates/business-time";
import { formatDay } from "@/lib/exports/report-html";
import { EMPLOYEE_DOCUMENT_LIMIT } from "@/lib/hr/employee-document-rules";
import { checkDocumentFile, deleteDocumentFile, storeDocumentFile, type DocumentFile } from "@/lib/hr/employee-document-files";
import { loadVisibleEmployee } from "@/lib/hr/employees";
import { TrainingSchema, type TrainingInput, type TrainingRecordInput, type TrainingUpdate } from "@/lib/hr/appraisal-schemas";
import { groupOptions, groupPeople, inGroup, type GroupOptions } from "@/lib/hr/hr-groups";
import { hrCan, type HrActor } from "@/lib/hr/hr-actor";
import { hrFeatureOn } from "@/lib/hr/hr-features";
import type { HrAppliesTo } from "@/lib/hr/hr-values";
import { branchTimeZone, branchTimeZones } from "@/lib/hr/hr-time-server";
// Type only: the job calls `announceTrainingsExpiring`, never the other way round.
import type { HrNoticesContext } from "@/lib/hr/jobs/notices-job";
import { employeeInScope } from "@/lib/hr/pay-access";
import { latestRecords, trainingExpiry, trainingNoticeDue, trainingState, type TrainingState } from "@/lib/hr/training-rules";
import { isValidId } from "@/lib/ids";
import { dispatchNotification, staffRecipients, type NotificationRecipient } from "@/lib/notifications/dispatch";
import { getDb } from "@/lib/pg/client";
import { employeeDocuments, employeeTrainings, employees, hrTrainings, users } from "@/lib/pg/schema";
import { withTransaction } from "@/lib/pg/transaction";
import { normalizeHrSettings } from "@/lib/settings/sections/hr";
import { getSettingsLean } from "@/lib/settings/settings-store";
import { USER_ACCOUNT_STATUS } from "@/config/app.config";

/**
 * Training (docs/HRM2_PLAN.md §4.14), while Settings → HR switches it on.
 *
 * - **Trainings** (`hr_trainings`): a name, how many months it holds (none:
 *   it never runs out), and who must have it (departments, job titles,
 *   roles or people). Switched off rather than deleted.
 * - **Records** (`employee_trainings`): who did it and when; it runs out the
 *   day done plus the months (lib/hr/training-rules.ts), or on a day typed.
 *   A certificate goes to private storage as a `training` document on the
 *   HR file, opened from Documents with the private tier.
 * - **Where people stand**: each training they must have, by their latest
 *   record: good, running out within Settings → HR's notice days, run out,
 *   or missing. HR → Performance lists everyone who is not good.
 * - **The reminder** (the notices job, in the day's digest): a record
 *   running out within the notice days tells the person and the people who
 *   manage training at their branch, once per expiry date.
 *
 * Who: `hr.view` reads; `hr.manage_training` keeps the list and the records.
 */

const MANAGE = "hr.manage_training";
/** The bell only: training has no Settings → Notifications row. */
const IN_APP_ONLY = { inApp: true, email: false, sms: false } as const;

function assertManage(actor: Pick<HrActor, "isOwner" | "permissions">): void {
  if (!hrCan(actor, MANAGE)) throw new AuthorizationError("Training records take the permission to manage training");
}

// ---------------------------------------------------------------------------
// Trainings

export interface TrainingView {
  id: string;
  name: string;
  validMonths: number | null;
  requiredFor: HrAppliesTo;
  isActive: boolean;
  /** People with a record of it. */
  people: number;
}

type TrainingRow = typeof hrTrainings.$inferSelect;

function cleanGroup(group: HrAppliesTo): HrAppliesTo {
  const unique = (values: readonly string[] | undefined) => [...new Set((values ?? []).map((value) => value.trim()).filter(Boolean))];
  if (group.everyone) return { everyone: true };
  return {
    everyone: false,
    departmentIds: unique(group.departmentIds).filter(isValidId),
    jobTitles: unique(group.jobTitles),
    roleIds: unique(group.roleIds).filter(isValidId),
    employeeIds: unique(group.employeeIds).filter(isValidId),
  };
}

async function trainingViews(rows: readonly TrainingRow[]): Promise<TrainingView[]> {
  if (rows.length === 0) return [];
  const tallies = await getDb()
    .select({ trainingId: employeeTrainings.trainingId, people: sql<number>`count(distinct ${employeeTrainings.employeeId})::int` })
    .from(employeeTrainings)
    .where(inArray(employeeTrainings.trainingId, rows.map((row) => row._id)))
    .groupBy(employeeTrainings.trainingId);
  return rows.map((row) => ({
    id: row._id,
    name: row.name,
    validMonths: row.validMonths,
    requiredFor: row.requiredFor,
    isActive: row.isActive,
    people: Number(tallies.find((tally) => tally.trainingId === row._id)?.people ?? 0),
  }));
}

/** Every training, switched on first, then by name. Anyone with `hr.view` reads the list. */
export async function listTrainings(): Promise<TrainingView[]> {
  const rows = await getDb().select().from(hrTrainings).orderBy(desc(hrTrainings.isActive), asc(hrTrainings.name));
  return trainingViews(rows);
}

async function loadTraining(id: string): Promise<TrainingRow> {
  if (!isValidId(id)) throw new NotFoundError("Training");
  const [row] = await getDb().select().from(hrTrainings).where(eq(hrTrainings._id, id)).limit(1);
  if (!row) throw new NotFoundError("Training");
  return row;
}

export async function createTraining(actor: HrActor, input: TrainingInput): Promise<TrainingView> {
  assertManage(actor);
  const data = TrainingSchema.parse(input);
  const [row] = await getDb()
    .insert(hrTrainings)
    .values({ name: data.name, validMonths: data.validMonths, requiredFor: cleanGroup(data.requiredFor), isActive: data.isActive })
    .returning();
  await audit(actor.audit, {
    action: "CREATE",
    resource: "training",
    resourceId: row!._id,
    resourceName: row!.name,
    changes: { after: { name: row!.name, validMonths: row!.validMonths, requiredFor: row!.requiredFor, isActive: row!.isActive }, summary: `Added the training "${row!.name}"` },
  });
  return (await trainingViews([row!]))[0]!;
}

export async function updateTraining(actor: HrActor, id: string, input: TrainingUpdate): Promise<TrainingView> {
  assertManage(actor);
  const before = await loadTraining(id);
  const set: Partial<typeof hrTrainings.$inferInsert> = {};
  if (input.name !== undefined && input.name !== before.name) set.name = input.name;
  if (input.validMonths !== undefined && input.validMonths !== before.validMonths) set.validMonths = input.validMonths;
  if (input.requiredFor !== undefined) set.requiredFor = cleanGroup(input.requiredFor);
  if (input.isActive !== undefined && input.isActive !== before.isActive) set.isActive = input.isActive;
  if (Object.keys(set).length === 0) return (await trainingViews([before]))[0]!;
  const [after] = await getDb().update(hrTrainings).set({ ...set, updatedAt: new Date() }).where(eq(hrTrainings._id, before._id)).returning();
  const pick = (row: TrainingRow) => ({ name: row.name, validMonths: row.validMonths, requiredFor: row.requiredFor, isActive: row.isActive });
  await audit(actor.audit, {
    action: Object.keys(set).length === 1 && set.isActive !== undefined ? "STATUS_CHANGE" : "UPDATE",
    resource: "training",
    resourceId: after!._id,
    resourceName: after!.name,
    changes: { before: pick(before), after: pick(after!), fields: Object.keys(set), summary: `Changed the training "${after!.name}"` },
  });
  return (await trainingViews([after!]))[0]!;
}

export interface TrainingFormOptions extends GroupOptions {
  canManage: boolean;
  noticeDays: number;
}

export async function trainingFormOptions(actor: HrActor): Promise<TrainingFormOptions> {
  const [groups, settings] = await Promise.all([groupOptions(), getSettingsLean()]);
  return { ...groups, canManage: hrCan(actor, MANAGE), noticeDays: normalizeHrSettings(settings.hr).training.expiryNoticeDays };
}

// ---------------------------------------------------------------------------
// Records

export interface TrainingRecordView {
  id: string;
  trainingId: string;
  trainingName: string;
  doneOn: string;
  expiresOn: string | null;
  state: Exclude<TrainingState, "missing">;
  /** Superseded by a later record of the same training. */
  replaced: boolean;
  note: string | null;
  /** The certificate, a `training` document on the file (opened from Documents, the private tier). */
  documentId: string | null;
  by: string | null;
  createdAt: string;
}

export interface RequiredTrainingView {
  trainingId: string;
  name: string;
  state: TrainingState;
  expiresOn: string | null;
  recordId: string | null;
}

export interface EmployeeTrainings {
  today: string;
  noticeDays: number;
  canManage: boolean;
  /** The trainings they must have (switched on), and where they stand on each. */
  required: RequiredTrainingView[];
  records: TrainingRecordView[];
}

/** The day on a person's home branch's clock. */
async function todayFor(homeLocationId: string, now: Date): Promise<string> {
  return businessDay(now, await branchTimeZone(homeLocationId));
}

export async function employeeTrainingRecords(actor: HrActor, employeeId: string, now = new Date()): Promise<EmployeeTrainings> {
  const employee = await loadVisibleEmployee(actor, employeeId);
  const settings = normalizeHrSettings((await getSettingsLean()).hr);
  const noticeDays = settings.training.expiryNoticeDays;
  const today = await todayFor(employee.homeLocationId, now);
  const [rows, trainings, [person]] = await Promise.all([
    getDb()
      .select({ row: employeeTrainings, trainingName: hrTrainings.name })
      .from(employeeTrainings)
      .innerJoin(hrTrainings, eq(hrTrainings._id, employeeTrainings.trainingId))
      .where(eq(employeeTrainings.employeeId, employee.id))
      .orderBy(desc(employeeTrainings.doneOn), desc(employeeTrainings.createdAt)),
    getDb().select().from(hrTrainings).where(eq(hrTrainings.isActive, true)).orderBy(asc(hrTrainings.name)),
    groupPeople(eq(employees._id, employee.id)),
  ]);
  const latest = latestRecords(rows.map((entry) => entry.row));
  const records: TrainingRecordView[] = rows.map(({ row, trainingName }) => ({
    id: row._id,
    trainingId: row.trainingId,
    trainingName,
    doneOn: row.doneOn,
    expiresOn: row.expiresOn,
    state: trainingState(row, today, noticeDays) as Exclude<TrainingState, "missing">,
    replaced: latest.get(row.trainingId)?._id !== row._id,
    note: row.note,
    documentId: row.documentId,
    by: row.byName,
    createdAt: row.createdAt.toISOString(),
  }));
  const required = person
    ? trainings
        .filter((training) => inGroup(training.requiredFor, person))
        .map((training) => {
          const record = latest.get(training._id) ?? null;
          return { trainingId: training._id, name: training.name, state: trainingState(record, today, noticeDays), expiresOn: record?.expiresOn ?? null, recordId: record?._id ?? null };
        })
    : [];
  return { today, noticeDays, canManage: hrCan(actor, MANAGE), required, records };
}

/** Keeps a training someone did, with its certificate if one is sent. */
export async function addTrainingRecord(actor: HrActor, employeeId: string, input: TrainingRecordInput, file?: DocumentFile | null, now = new Date()): Promise<TrainingRecordView> {
  assertManage(actor);
  const employee = await loadVisibleEmployee(actor, employeeId);
  if (employee.erasedAt) throw new ValidationError("This file's personal details were erased");
  const training = await loadTraining(input.trainingId);
  if (!training.isActive) throw new ValidationError({ trainingId: ["This training is switched off"] });
  const today = await todayFor(employee.homeLocationId, now);
  if (input.doneOn > today) throw new ValidationError({ doneOn: ["That day has not come yet"] });
  const expiresOn = input.expiresOn ?? trainingExpiry(input.doneOn, training.validMonths);
  if (expiresOn !== null && expiresOn < input.doneOn) throw new ValidationError({ expiresOn: ["It cannot run out before it was done"] });

  let key: string | null = null;
  let contentType = "";
  if (file) {
    contentType = checkDocumentFile(file);
    const [{ kept }] = await getDb()
      .select({ kept: count() })
      .from(employeeDocuments)
      .where(and(eq(employeeDocuments.employeeId, employee.id), isNull(employeeDocuments.deletedAt)));
    if (kept >= EMPLOYEE_DOCUMENT_LIMIT) throw new ConflictError(`A file keeps at most ${EMPLOYEE_DOCUMENT_LIMIT} documents: remove one first`);
    key = await storeDocumentFile(file, contentType);
  }
  let saved: typeof employeeTrainings.$inferSelect;
  try {
    saved = await withTransaction("hr.training-record.add", async (tx) => {
      let documentId: string | null = null;
      if (key && file) {
        const [document] = await tx
          .insert(employeeDocuments)
          .values({
            employeeId: employee.id,
            kind: "training",
            title: `${training.name} (${input.doneOn})`.slice(0, 120),
            fileKey: key,
            fileName: file.name.trim().slice(0, 255) || "certificate",
            contentType,
            size: file.bytes.length,
            expiresOn: null,
            uploadedByUserId: actor.id,
            uploadedByName: actor.name,
          })
          .returning({ _id: employeeDocuments._id });
        documentId = document!._id;
      }
      const [row] = await tx
        .insert(employeeTrainings)
        .values({
          employeeId: employee.id,
          trainingId: training._id,
          doneOn: input.doneOn,
          expiresOn,
          documentId,
          note: input.note?.trim() || null,
          byUserId: actor.id,
          byName: actor.name,
          createdAt: now,
        })
        .returning();
      return row!;
    });
  } catch (error) {
    // No row, no way to open the file: do not leave it behind.
    if (key) await deleteDocumentFile(key);
    throw error;
  }
  await audit(actor.audit, {
    action: "CREATE",
    resource: "employeeTraining",
    resourceId: saved._id,
    resourceName: `${employee.code} ${employee.name}: ${training.name}`.slice(0, 200),
    changes: {
      after: { training: training.name, doneOn: saved.doneOn, expiresOn: saved.expiresOn, certificate: Boolean(saved.documentId) },
      summary: `Recorded the training "${training.name}" of ${employee.code} ${employee.name}`,
    },
    metadata: { employeeId: employee.id, trainingId: training._id },
  });
  return {
    id: saved._id,
    trainingId: training._id,
    trainingName: training.name,
    doneOn: saved.doneOn,
    expiresOn: saved.expiresOn,
    state: trainingState(saved, today, normalizeHrSettings((await getSettingsLean()).hr).training.expiryNoticeDays) as Exclude<TrainingState, "missing">,
    replaced: false,
    note: saved.note,
    documentId: saved.documentId,
    by: saved.byName,
    createdAt: saved.createdAt.toISOString(),
  };
}

/** Removes a record typed in error; its certificate goes from the file with it. */
export async function removeTrainingRecord(actor: HrActor, employeeId: string, recordId: string): Promise<void> {
  assertManage(actor);
  const employee = await loadVisibleEmployee(actor, employeeId);
  if (!isValidId(recordId)) throw new NotFoundError("Training record");
  const [row] = await getDb()
    .select({ row: employeeTrainings, trainingName: hrTrainings.name, fileKey: employeeDocuments.fileKey, deletedAt: employeeDocuments.deletedAt })
    .from(employeeTrainings)
    .innerJoin(hrTrainings, eq(hrTrainings._id, employeeTrainings.trainingId))
    .leftJoin(employeeDocuments, eq(employeeDocuments._id, employeeTrainings.documentId))
    .where(and(eq(employeeTrainings._id, recordId), eq(employeeTrainings.employeeId, employee.id)))
    .limit(1);
  if (!row) throw new NotFoundError("Training record");
  await withTransaction("hr.training-record.remove", async (tx) => {
    await tx.delete(employeeTrainings).where(eq(employeeTrainings._id, row.row._id));
    if (row.row.documentId) await tx.update(employeeDocuments).set({ deletedAt: new Date() }).where(eq(employeeDocuments._id, row.row.documentId));
  });
  if (row.fileKey && !row.deletedAt) await deleteDocumentFile(row.fileKey);
  await audit(actor.audit, {
    action: "DELETE",
    resource: "employeeTraining",
    resourceId: row.row._id,
    resourceName: `${employee.code} ${employee.name}: ${row.trainingName}`.slice(0, 200),
    changes: { before: { training: row.trainingName, doneOn: row.row.doneOn, expiresOn: row.row.expiresOn }, summary: `Removed the training record "${row.trainingName}" of ${employee.code} ${employee.name}` },
    metadata: { employeeId: employee.id },
  });
}

// ---------------------------------------------------------------------------
// Where everyone stands (HR → Performance)

export interface TrainingGapRow {
  employee: { id: string; code: string; name: string; jobTitle: string | null };
  trainingId: string;
  trainingName: string;
  state: Exclude<TrainingState, "valid">;
  expiresOn: string | null;
}

export interface TrainingCompliance {
  noticeDays: number;
  /** People who must have at least one training. */
  people: number;
  missing: number;
  expired: number;
  expiring: number;
  rows: TrainingGapRow[];
}

/** Everyone still employed in the viewer's branches who misses a training they must have, or whose record has run out or soon will. */
export async function trainingCompliance(actor: HrActor, now = new Date()): Promise<TrainingCompliance> {
  const settings = await getSettingsLean();
  const noticeDays = normalizeHrSettings(settings.hr).training.expiryNoticeDays;
  const trainings = await getDb().select().from(hrTrainings).where(eq(hrTrainings.isActive, true)).orderBy(asc(hrTrainings.name));
  const result: TrainingCompliance = { noticeDays, people: 0, missing: 0, expired: 0, expiring: 0, rows: [] };
  if (trainings.length === 0) return result;
  const people = await groupPeople(and(eq(employees.status, "active"), employeeInScope(actor.scope)));
  if (people.length === 0) return result;
  const [records, titles, zones] = await Promise.all([
    getDb().select().from(employeeTrainings).where(inArray(employeeTrainings.employeeId, people.map((person) => person._id))),
    getDb().select({ id: employees._id, jobTitle: employees.jobTitle }).from(employees).where(inArray(employees._id, people.map((person) => person._id))),
    branchTimeZones(people.map((person) => person.homeLocationId), settings),
  ]);
  const titleOf = new Map(titles.map((row) => [row.id, row.jobTitle]));
  for (const person of people) {
    const theirs = trainings.filter((training) => inGroup(training.requiredFor, person));
    if (theirs.length === 0) continue;
    result.people += 1;
    const today = businessDay(now, zones.get(person.homeLocationId) ?? "UTC");
    const latest = latestRecords(records.filter((record) => record.employeeId === person._id));
    for (const training of theirs) {
      const record = latest.get(training._id) ?? null;
      const state = trainingState(record, today, noticeDays);
      if (state === "valid") continue;
      result[state] += 1;
      result.rows.push({
        employee: { id: person._id, code: person.code, name: person.name, jobTitle: titleOf.get(person._id) ?? null },
        trainingId: training._id,
        trainingName: training.name,
        state,
        expiresOn: record?.expiresOn ?? null,
      });
    }
  }
  const order: Record<TrainingGapRow["state"], number> = { expired: 0, missing: 1, expiring: 2 };
  result.rows.sort((a, b) => order[a.state] - order[b.state] || a.employee.name.localeCompare(b.employee.name) || a.trainingName.localeCompare(b.trainingName));
  return result;
}

// ---------------------------------------------------------------------------
// The reminder (the notices job, in the day's digest)

const newer = alias(employeeTrainings, "newer");

/** A short, stable key for a batch (the outbox keys hold 200 characters at most). */
function batchKey(parts: readonly string[]): string {
  return createHash("sha1").update([...parts].sort().join(",")).digest("hex").slice(0, 16);
}

/**
 * Records running out within Settings → HR's notice days (or run out), each
 * announced once per expiry date: claimed first (`expiry_warned_for`), so two
 * runs at once never announce one twice, and a record given a new date warns
 * again. Only each training's latest record of someone still employed; an
 * older one done again since is not a reminder. The person hears of their
 * own; the people who manage training at their branch get one list.
 * Returns how many records were announced.
 */
export async function announceTrainingsExpiring(context: HrNoticesContext): Promise<number> {
  if (!hrFeatureOn(context.hr, "training")) return 0;
  const noticeDays = context.hr.training.expiryNoticeDays;
  // A day of slack for branches ahead of the business's clock; each is checked on its own below.
  const horizon = addDays(businessDay(context.now, context.timeZone), noticeDays + 1);
  const candidates = await context.db
    .select({
      _id: employeeTrainings._id,
      expiresOn: employeeTrainings.expiresOn,
      employeeId: employees._id,
      name: employees.name,
      code: employees.code,
      homeLocationId: employees.homeLocationId,
      trainingName: hrTrainings.name,
    })
    .from(employeeTrainings)
    .innerJoin(employees, eq(employees._id, employeeTrainings.employeeId))
    .innerJoin(hrTrainings, eq(hrTrainings._id, employeeTrainings.trainingId))
    .where(
      and(
        eq(employees.status, "active"),
        eq(hrTrainings.isActive, true),
        isNotNull(employeeTrainings.expiresOn),
        lte(employeeTrainings.expiresOn, horizon),
        or(isNull(employeeTrainings.expiryWarnedFor), ne(employeeTrainings.expiryWarnedFor, employeeTrainings.expiresOn)),
        sql`not ${exists(
          context.db
            .select({ one: sql`1` })
            .from(newer)
            .where(
              and(
                eq(newer.employeeId, employeeTrainings.employeeId),
                eq(newer.trainingId, employeeTrainings.trainingId),
                ne(newer._id, employeeTrainings._id),
                or(gt(newer.doneOn, employeeTrainings.doneOn), and(eq(newer.doneOn, employeeTrainings.doneOn), gt(newer.createdAt, employeeTrainings.createdAt))),
              ),
            ),
        )}`,
      ),
    );
  if (candidates.length === 0) return 0;
  const zones = await branchTimeZones(candidates.map((row) => row.homeLocationId));
  const due = candidates.filter((row) => trainingNoticeDue(row.expiresOn, businessDay(context.now, zones.get(row.homeLocationId) ?? context.timeZone), noticeDays));
  if (due.length === 0) return 0;
  const claimed = await context.db
    .update(employeeTrainings)
    .set({ expiryWarnedFor: sql`${employeeTrainings.expiresOn}` })
    .where(
      and(
        inArray(employeeTrainings._id, due.map((row) => row._id)),
        or(isNull(employeeTrainings.expiryWarnedFor), ne(employeeTrainings.expiryWarnedFor, employeeTrainings.expiresOn)),
      ),
    )
    .returning({ _id: employeeTrainings._id });
  const claimedIds = new Set(claimed.map((row) => row._id));
  const rows = due.filter((row) => claimedIds.has(row._id));
  if (rows.length === 0) return 0;
  const settings = await getSettingsLean();

  // The person, about their own record.
  for (const row of rows) {
    try {
      const [login] = await getDb()
        .select({ userId: users.id, name: users.name, email: users.email, status: users.status, preferences: users.preferences })
        .from(employees)
        .innerJoin(users, eq(users.id, employees.userId))
        .where(eq(employees._id, row.employeeId))
        .limit(1);
      if (!login || login.status !== USER_ACCOUNT_STATUS.ACTIVE) continue;
      await dispatchNotification({
        type: "hr_training_expiring",
        channels: IN_APP_ONLY,
        recipients: [{ userId: login.userId, name: login.name, email: login.email ?? undefined, locale: login.preferences?.language || undefined }],
        settings,
        link: "/my-work",
        data: { recordId: row._id, expiresOn: row.expiresOn },
        dedupeKey: `hr_training_expiring:${row._id}:${row.expiresOn}`,
        render: (t) => {
          const values = { training: row.trainingName, date: formatDay(row.expiresOn!, t.locale) };
          return {
            title: t("hr.trainings.notice.ownTitle", "Your {training} runs out on {date}", values),
            message: t("hr.trainings.notice.ownMessage", "Ask HR when you can do it again.", values),
          };
        },
      });
    } catch (error) {
      // A notice never stops the job (lib/hr/hr-notices.ts).
      console.error("hr notice training expiring failed:", error);
    }
  }

  // The people who manage training: one list each, of the people at their branches.
  try {
    const managers: NotificationRecipient[] = await staffRecipients({ permission: MANAGE });
    for (const manager of managers) {
      const theirs = manager.branches ? rows.filter((row) => manager.branches!.includes(row.homeLocationId)) : rows;
      if (theirs.length === 0) continue;
      await dispatchNotification({
        type: "hr_training_expiring",
        channels: IN_APP_ONLY,
        recipients: [manager],
        settings,
        link: "/hr/performance",
        data: { recordIds: theirs.map((row) => row._id) },
        dedupeKey: `hr_training_expiring:list:${batchKey(theirs.map((row) => `${row._id}@${row.expiresOn}`))}`,
        render: (t) => {
          const values = {
            count: theirs.length,
            list: theirs
              .slice(0, 5)
              .map((row) => t("hr.trainings.notice.item", "{name}: {training} ({date})", { name: row.name, training: row.trainingName, date: formatDay(row.expiresOn!, t.locale) }))
              .join(", "),
          };
          return {
            title: t("hr.trainings.notice.listTitle", "{count, plural, one {# training runs out} other {# trainings run out}} soon", values),
            message: values.list,
            actionLabel: t("hr.appraisals.notice.reviewAction", "Open Performance"),
          };
        },
      });
    }
  } catch (error) {
    console.error("hr notice training expiring failed:", error);
  }
  return rows.length;
}
