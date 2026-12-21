import "server-only";

import { and, eq, inArray, isNotNull, lte, sql } from "drizzle-orm";
import * as z from "zod";
import { ALL_PERMISSIONS } from "@/config/permissions.config";
import type { AccountingActor } from "@/lib/accounting/accounting-actor";
import { ApiError, AuthorizationError, ConflictError, ValidationError } from "@/lib/api/errors";
import { audit } from "@/lib/audit";
import { addDays, businessDay, isDay } from "@/lib/dates/business-time";
import { formatDay } from "@/lib/exports/report-html";
import { loadVisibleEmployee } from "@/lib/hr/employees";
import { hrCan, type HrActor } from "@/lib/hr/hr-actor";
import { hrFeatureOn } from "@/lib/hr/hr-features";
import type { ProbationStatus } from "@/lib/hr/hr-values";
// Type only: the job calls `announceProbationsEnding`, never the other way round.
import { branchTimeZones } from "@/lib/hr/hr-time-server";
import type { HrNoticesContext } from "@/lib/hr/jobs/notices-job";
import { ensureLeaveGrants } from "@/lib/hr/leave-ledger";
import { PayChangeOnConfirmSchema, type PayChangeOnConfirmInput } from "@/lib/hr/pay-change-schemas";
import {
  ON_PROBATION,
  PROBATION_REASON_MAX,
  confirmProblem,
  extendProblem,
  leaveHeldByProbation,
  probationEndFor,
  probationNoticeDue,
  probationNoticeFrom,
  setProblem,
  type ProbationProblem,
} from "@/lib/hr/probation-rules";
import { dispatchNotification, staffRecipients, type NotificationRecipient } from "@/lib/notifications/dispatch";
import { getDb } from "@/lib/pg/client";
import { employees, users } from "@/lib/pg/schema";
import { withTransaction } from "@/lib/pg/transaction";
import { normalizeHrSettings } from "@/lib/settings/sections/hr";
import { getSettingsLean } from "@/lib/settings/settings-store";
import { USER_ACCOUNT_STATUS } from "@/config/app.config";

/**
 * Probation (docs/HRM2_PLAN.md §4.10), while Settings → HR switches it on.
 *
 * - A new HR file starts on probation until its first day plus the default
 *   months (lib/hr/employees.ts `createEmployee`, `probationStartValues`).
 *   A file from before the switch, or a date typed wrong, is set here.
 * - The notices job tells the person's manager and the people who manage
 *   employees `noticeDays` before it ends, once for each end date
 *   (`announceProbationsEnding`): an extension's new date tells them again.
 * - On the file: **Confirm** (a date; their leave, held meanwhile when
 *   "Leave builds up during probation" is off, is granted at once; W2-A's
 *   pay change proposal hooks in here), **Extend** (a later date and a
 *   reason), and **Did not pass**, which opens End employment
 *   (lib/hr/employment.ts `probationFailed`).
 *
 * Who: `hr.view` sees it, `hr.manage_employees` decides it. The activity log
 * keeps every decision and its reason.
 */

const MANAGE = "hr.manage_employees";
/** The bell only: probation has no Settings → Notifications row. */
const IN_APP_ONLY = { inApp: true, email: false, sms: false } as const;

const day = z.string().refine(isDay, "Pick a date");

export const ProbationActionSchema = z.discriminatedUnion("action", [
  /** Put the file on probation, or move its end without calling it an extension. */
  z.object({ action: z.literal("set"), endsOn: day, version: z.number().int().min(0) }),
  z.object({
    action: z.literal("confirm"),
    confirmedOn: day,
    version: z.number().int().min(0),
    /** W2-A (§4.11): a new rate from the day they are confirmed, proposed for approval. */
    payChange: PayChangeOnConfirmSchema.nullish(),
  }),
  z.object({
    action: z.literal("extend"),
    endsOn: day,
    reason: z.string().trim().min(1, "Say why it is extended").max(PROBATION_REASON_MAX),
    version: z.number().int().min(0),
  }),
]);
export type ProbationAction = z.infer<typeof ProbationActionSchema>;

/** A file's probation, as the card shows it. */
export interface ProbationView {
  employeeId: string;
  status: ProbationStatus;
  endsOn: string | null;
  confirmedOn: string | null;
  hireDate: string;
  /** The day the reminder goes out, while they are still on probation. */
  noticeFrom: string | null;
  /** Their leave is held until they are confirmed (Settings → HR). */
  leaveHeld: boolean;
  /** What "Put on probation" suggests: the first day plus the default months. */
  suggestedEnd: string;
  employmentEnded: boolean;
  /** The HR file's version, sent back with a decision. */
  version: number;
  canManage: boolean;
}

interface ProbationRow {
  _id: string;
  code: string;
  name: string;
  hireDate: string;
  endDate: string | null;
  status: "active" | "ended";
  probationStatus: ProbationStatus;
  probationEndsOn: string | null;
  confirmedOn: string | null;
  version: number;
}

async function probationRow(employeeId: string): Promise<ProbationRow> {
  const [row] = await getDb()
    .select({
      _id: employees._id,
      code: employees.code,
      name: employees.name,
      hireDate: employees.hireDate,
      endDate: employees.endDate,
      status: employees.status,
      probationStatus: employees.probationStatus,
      probationEndsOn: employees.probationEndsOn,
      confirmedOn: employees.confirmedOn,
      version: employees.version,
    })
    .from(employees)
    .where(eq(employees._id, employeeId))
    .limit(1);
  return row!;
}

/** Leaving, or left: no probation decision any more but "Did not pass" through End employment. */
const employmentEnded = (row: Pick<ProbationRow, "status" | "endDate">) => row.status === "ended" || row.endDate !== null;

function toView(row: ProbationRow, hr: ReturnType<typeof normalizeHrSettings>, actor: HrActor): ProbationView {
  const on = (ON_PROBATION as readonly string[]).includes(row.probationStatus);
  return {
    employeeId: row._id,
    status: row.probationStatus,
    endsOn: row.probationEndsOn,
    confirmedOn: row.confirmedOn,
    hireDate: row.hireDate,
    noticeFrom: on && row.probationEndsOn ? probationNoticeFrom(row.probationEndsOn, hr.probation.noticeDays) : null,
    leaveHeld: leaveHeldByProbation(hr, row),
    suggestedEnd: probationEndFor(row.hireDate, hr.probation.defaultMonths),
    employmentEnded: employmentEnded(row),
    version: row.version,
    canManage: hrCan(actor, MANAGE),
  };
}

export async function getProbation(actor: HrActor, employeeId: string): Promise<ProbationView> {
  const employee = await loadVisibleEmployee(actor, employeeId);
  const hr = normalizeHrSettings((await getSettingsLean()).hr);
  return toView(await probationRow(employee.id), hr, actor);
}

const PROBLEM_WORDS: Record<ProbationProblem, { field: string; message: string; code?: string }> = {
  before_hire: { field: "date", message: "That is not after their first day" },
  not_later: { field: "endsOn", message: "Pick a day after the current end of their probation" },
  not_on_probation: { field: "status", message: "They are not on probation", code: "PROBATION_DECIDED" },
  ended: { field: "status", message: "Their employment is ending or has ended", code: "EMPLOYMENT_ENDED" },
};

function refuseProblem(problem: ProbationProblem, field: string): never {
  const words = PROBLEM_WORDS[problem];
  if (words.code) throw new ApiError(words.message, 409, words.code);
  throw new ValidationError({ [words.field === "date" ? field : words.field]: [words.message] });
}

/** The HR actor as the pay services take one (lib/hr/pay-changes.ts): the Owner holds every key. */
function payActorOf(actor: HrActor): AccountingActor {
  return { userId: actor.id, name: actor.name, scope: actor.scope, permissions: actor.isOwner ? ALL_PERMISSIONS : actor.permissions, audit: actor.audit };
}

/**
 * W2-A (docs/HRM2_PLAN.md §4.11): "Confirm" may come with a new rate from the
 * day they are confirmed, proposed as any pay change (lib/hr/pay-changes.ts).
 * `check` runs before the confirmation is saved, so a change that cannot be
 * proposed (pay changes off, no key, the same rate) stops it; `propose` after.
 */
export async function proposePayChangeOnConfirm(
  actor: HrActor,
  employeeId: string,
  confirmedOn: string,
  input: PayChangeOnConfirmInput | null | undefined,
  stage: "check" | "propose",
): Promise<void> {
  if (!input) return;
  const changes = await import("@/lib/hr/pay-changes");
  if (stage === "check") await changes.checkPayChangeOnConfirm(payActorOf(actor), employeeId, confirmedOn, input);
  else await changes.proposePayChangeOnConfirm(payActorOf(actor), employeeId, confirmedOn, input);
}

/** A decision on the file's probation: put on it, confirm, or extend (§4.10). */
export async function decideProbation(actor: HrActor, employeeId: string, input: ProbationAction, now = new Date()): Promise<ProbationView> {
  if (!hrCan(actor, MANAGE)) throw new AuthorizationError("You cannot change HR files");
  const employee = await loadVisibleEmployee(actor, employeeId);
  const settings = await getSettingsLean();
  const hr = normalizeHrSettings(settings.hr);
  const before = await probationRow(employee.id);
  if (before.version !== input.version) throw new ConflictError("This HR file changed meanwhile: reload it and try again");
  const facts = { hireDate: before.hireDate, status: before.probationStatus, employmentEnded: employmentEnded(before) };

  let set: Partial<typeof employees.$inferInsert>;
  let summary: string;
  let after: Record<string, unknown>;
  if (input.action === "confirm") {
    const problem = confirmProblem({ ...facts, confirmedOn: input.confirmedOn });
    if (problem) refuseProblem(problem, "confirmedOn");
    await proposePayChangeOnConfirm(actor, employee.id, input.confirmedOn, input.payChange, "check");
    set = { probationStatus: "confirmed", confirmedOn: input.confirmedOn };
    summary = `Confirmed ${employee.code} ${employee.name} after probation, from ${input.confirmedOn}`;
    after = { probationStatus: "confirmed", confirmedOn: input.confirmedOn };
  } else if (input.action === "extend") {
    const problem = extendProblem({ ...facts, endsOn: input.endsOn, currentEndsOn: before.probationEndsOn });
    if (problem) refuseProblem(problem, "endsOn");
    set = { probationStatus: "extended", probationEndsOn: input.endsOn };
    summary = `Extended the probation of ${employee.code} ${employee.name} to ${input.endsOn}: ${input.reason}`;
    after = { probationStatus: "extended", probationEndsOn: input.endsOn, reason: input.reason };
  } else {
    const problem = setProblem({ ...facts, endsOn: input.endsOn });
    if (problem) refuseProblem(problem, "endsOn");
    const status: ProbationStatus = before.probationStatus === "none" ? "on_probation" : before.probationStatus;
    set = { probationStatus: status, probationEndsOn: input.endsOn };
    summary =
      before.probationStatus === "none"
        ? `Put ${employee.code} ${employee.name} on probation until ${input.endsOn}`
        : `Changed the end of the probation of ${employee.code} ${employee.name} to ${input.endsOn}`;
    after = { probationStatus: status, probationEndsOn: input.endsOn };
  }

  await withTransaction("hr.probation", async (tx) => {
    const [row] = await tx
      .update(employees)
      .set({ ...set, version: sql`${employees.version} + 1`, updatedAt: now })
      .where(and(eq(employees._id, employee.id), eq(employees.version, input.version)))
      .returning({ _id: employees._id });
    if (!row) throw new ConflictError("This HR file changed meanwhile: reload it and try again");
  });

  if (input.action === "confirm") {
    // Leave held during probation is theirs now: granted at once rather than at the next read.
    if (!hr.probation.leaveDuring) await ensureLeaveGrants(employee.id, { now, settings });
    await proposePayChangeOnConfirm(actor, employee.id, input.confirmedOn, input.payChange, "propose");
  }

  await audit(actor.audit, {
    action: input.action === "set" ? "UPDATE" : "STATUS_CHANGE",
    resource: "employee",
    resourceId: employee.id,
    resourceName: `${employee.code} ${employee.name}`,
    changes: {
      before: { probationStatus: before.probationStatus, probationEndsOn: before.probationEndsOn, confirmedOn: before.confirmedOn },
      after,
      fields: Object.keys(set),
      summary,
    },
    metadata: { probation: input.action },
  });
  return toView(await probationRow(employee.id), hr, actor);
}

// ---------------------------------------------------------------------------
// The reminder (the notices job, in the day's digest)

/** The logins told of one person's probation: their manager's, and the people who manage employees at their branch. */
async function probationRecipients(person: { managerId: string | null; homeLocationId: string }): Promise<NotificationRecipient[]> {
  const managers = await staffRecipients({ permission: MANAGE, locationId: person.homeLocationId });
  const byId = new Map(managers.map((recipient) => [recipient.userId, recipient]));
  if (person.managerId) {
    const [manager] = await getDb()
      .select({ userId: users.id, name: users.name, email: users.email, phone: users.phone, status: users.status, preferences: users.preferences })
      .from(employees)
      .innerJoin(users, eq(users.id, employees.userId))
      .where(eq(employees._id, person.managerId))
      .limit(1);
    if (manager && manager.status === USER_ACCOUNT_STATUS.ACTIVE && !byId.has(manager.userId)) {
      byId.set(manager.userId, {
        userId: manager.userId,
        name: manager.name,
        email: manager.email ?? undefined,
        phone: manager.phone || undefined,
        locale: manager.preferences?.language || undefined,
      });
    }
  }
  return [...byId.values()];
}

/**
 * Probations ending within Settings → HR's notice days (or past their end
 * and still undecided), each announced once per end date: the outbox's
 * dedupe key carries the date, so an extension announces its new end again.
 * Returns how many people were announced to someone for the first time.
 */
export async function announceProbationsEnding(context: HrNoticesContext): Promise<number> {
  if (!hrFeatureOn(context.hr, "probation")) return 0;
  const { noticeDays } = context.hr.probation;
  // A day of slack for branches ahead of the business's clock; each is checked on its own below.
  const horizon = addDays(businessDay(context.now, context.timeZone), noticeDays + 1);
  const due = await context.db
    .select({
      _id: employees._id,
      code: employees.code,
      name: employees.name,
      managerId: employees.managerId,
      homeLocationId: employees.homeLocationId,
      probationEndsOn: employees.probationEndsOn,
    })
    .from(employees)
    .where(
      and(
        eq(employees.status, "active"),
        inArray(employees.probationStatus, [...ON_PROBATION]),
        isNotNull(employees.probationEndsOn),
        lte(employees.probationEndsOn, horizon),
      ),
    );
  if (due.length === 0) return 0;
  const zones = await branchTimeZones(due.map((row) => row.homeLocationId));
  const settings = await getSettingsLean();
  let announced = 0;
  for (const person of due) {
    const endsOn = person.probationEndsOn!;
    const today = businessDay(context.now, zones.get(person.homeLocationId) ?? context.timeZone);
    if (!probationNoticeDue(endsOn, today, noticeDays)) continue;
    try {
      const recipients = await probationRecipients(person);
      if (recipients.length === 0) continue;
      const result = await dispatchNotification({
        type: "hr_probation_ending",
        channels: IN_APP_ONLY,
        recipients,
        settings,
        link: `/hr/employees/${person._id}`,
        data: { employeeId: person._id, endsOn },
        dedupeKey: `hr_probation_ending:${person._id}:${endsOn}`,
        render: (t) => {
          const values = { name: person.name, code: person.code, date: formatDay(endsOn, t.locale) };
          return {
            title:
              endsOn < today
                ? t("hr.probation.notice.overdueTitle", "{name}'s probation ended on {date}", values)
                : t("hr.probation.notice.title", "{name}'s probation ends on {date}", values),
            message: t("hr.probation.notice.message", "Confirm {name} ({code}), extend the probation or end the employment.", values),
            actionLabel: t("hr.probation.notice.action", "Open the HR file"),
          };
        },
      });
      if (result.created > 0) announced += 1;
    } catch (error) {
      // A notice never stops the job (lib/hr/hr-notices.ts).
      console.error("hr notice probation ending failed:", error);
    }
  }
  return announced;
}
