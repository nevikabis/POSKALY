import "server-only";

import { and, asc, eq, inArray, ne, or, sql } from "drizzle-orm";
import { USER_ACCOUNT_STATUS } from "@/config/app.config";
import type { StepRuleFacts } from "@/lib/hr/approvals-rules";
import { PAY_RUN_APPROVE_PERMISSION } from "@/lib/hr/approvals-rules";
import type { ApprovalSubjectKind } from "@/lib/hr/hr-values";
import { dispatchNotification, ownerRecipients, staffRecipients, type NotificationContent, type NotificationRecipient } from "@/lib/notifications/dispatch";
import type { NotificationTranslator } from "@/lib/notifications/notification-text";
import type { NotificationType } from "@/lib/notifications/notification-types";
import { getDb } from "@/lib/pg/client";
import { employees, hrApprovals, hrExpenseClaims, hrLeaveRequests, hrLeaveTypes, hrPayChanges, ledgerAccounts, payRunLines, payRuns, roles, userExtraRoles, users } from "@/lib/pg/schema";
import { normalizeHrSettings } from "@/lib/settings/sections/hr";
import { getSettingsLean } from "@/lib/settings/settings-store";

/**
 * What approvals tell people (docs/HRM2_PLAN.md §4.20), in the bell only:
 * a step waiting for them (`hr_approval_needed`), a reminder
 * (`hr_approval_reminder`), a step sent on to them (`hr_approval_escalated`),
 * a pay run sent back to its maker (`hr_pay_run_returned`) and a pay run
 * approved (`hr_approval_decided`); leave decided is told by
 * lib/hr/hr-notices.ts as before. Each reads what it needs itself, names no
 * amount, and never throws: a notice that fails never undoes a decision.
 */

async function safely(name: string, work: () => Promise<void>): Promise<void> {
  try {
    await work();
  } catch (error) {
    console.error(`hr approval notice ${name} failed:`, error);
  }
}

const dateText = (t: NotificationTranslator, day: string) =>
  new Intl.DateTimeFormat(t.locale, { dateStyle: "medium", timeZone: "UTC" }).format(new Date(`${day}T00:00:00Z`));
const rangeText = (t: NotificationTranslator, from: string, to: string) => (from === to ? dateText(t, from) : `${dateText(t, from)} – ${dateText(t, to)}`);

// ---------------------------------------------------------------------------
// Who

const toRecipient = (row: { id: string; name: string; email: string; phone: string | null; preferences: { language?: string } | null }): NotificationRecipient => ({
  userId: row.id,
  name: row.name,
  email: row.email,
  phone: row.phone || undefined,
  locale: row.preferences?.language || undefined,
});

/** The Owners and the Administrators: an `owner` step's people (Q10). */
async function ownersAndAdministrators(): Promise<NotificationRecipient[]> {
  const admins = await getDb()
    .select({ id: users.id, name: users.name, email: users.email, phone: users.phone, preferences: users.preferences })
    .from(users)
    .where(
      and(
        eq(users.status, USER_ACCOUNT_STATUS.ACTIVE),
        or(
          sql`${users.roleId} in (select ${roles._id} from ${roles} where ${roles.slug} = 'administrator' and ${roles.isSystem})`,
          sql`exists (select 1 from ${userExtraRoles} join ${roles} on ${roles._id} = ${userExtraRoles.roleId} where ${userExtraRoles.userId} = ${users.id} and ${roles.slug} = 'administrator' and ${roles.isSystem})`,
        ),
      ),
    )
    .orderBy(asc(users.id));
  return [...(await ownerRecipients()), ...admins.map(toRecipient)];
}

async function loginOfEmployee(employeeId: string | null): Promise<NotificationRecipient | null> {
  if (!employeeId) return null;
  const [row] = await getDb()
    .select({ id: users.id, name: users.name, email: users.email, phone: users.phone, preferences: users.preferences, status: users.status })
    .from(employees)
    .innerJoin(users, eq(users.id, employees.userId))
    .where(eq(employees._id, employeeId))
    .limit(1);
  return row && row.status === USER_ACCOUNT_STATUS.ACTIVE ? toRecipient(row) : null;
}

/** The logins holding `hr.approve_payroll` at a branch (null: every branch), the Owner included: who could approve a pay run (Q9). */
export async function payRunDeciders(locationId: string | null): Promise<string[]> {
  return (await staffRecipients({ permission: PAY_RUN_APPROVE_PERMISSION, locationId })).map((recipient) => recipient.userId!).filter(Boolean);
}

interface NoticeSubject {
  kind: ApprovalSubjectKind;
  id: string;
  /** The person it is about: never told to decide their own. */
  employeeLoginId: string | null;
  makerUserIds: string[];
  locationId: string | null;
  link: string;
  subject: (t: NotificationTranslator) => string;
  detail: (t: NotificationTranslator) => string;
}

async function noticeSubject(kind: ApprovalSubjectKind, id: string): Promise<NoticeSubject | null> {
  if (kind === "leave") {
    const [row] = await getDb()
      .select({
        employeeName: employees.name,
        userId: employees.userId,
        homeLocationId: employees.homeLocationId,
        typeName: hrLeaveTypes.name,
        fromDay: hrLeaveRequests.fromDay,
        toDay: hrLeaveRequests.toDay,
        days: hrLeaveRequests.days,
      })
      .from(hrLeaveRequests)
      .innerJoin(employees, eq(employees._id, hrLeaveRequests.employeeId))
      .innerJoin(hrLeaveTypes, eq(hrLeaveTypes._id, hrLeaveRequests.leaveTypeId))
      .where(eq(hrLeaveRequests._id, id))
      .limit(1);
    if (!row) return null;
    return {
      kind,
      id,
      employeeLoginId: row.userId ?? null,
      makerUserIds: [],
      locationId: row.homeLocationId,
      link: "/hr/approvals",
      subject: (t) => t("hr.approvals.notices.leaveSubject", "{name}'s leave", { name: row.employeeName }),
      detail: (t) => t("hr.approvals.notices.leaveDetail", "{type}, {dates} ({days, plural, one {# day} other {# days}}).", { type: row.typeName, dates: rangeText(t, row.fromDay, row.toDay), days: row.days }),
    };
  }
  if (kind === "pay_run") {
    const [row] = await getDb()
      .select({
        run: payRuns,
        people: sql<number>`(select count(*)::int from ${payRunLines} where ${payRunLines.payRunId} = ${payRuns._id})`,
      })
      .from(payRuns)
      .where(eq(payRuns._id, id))
      .limit(1);
    if (!row) return null;
    const { run } = row;
    return {
      kind,
      id,
      employeeLoginId: null,
      makerUserIds: [...new Set([run.createdByUserId, run.submittedByUserId].filter((value): value is string => Boolean(value)))],
      locationId: run.locationId ?? null,
      link: `/hr/payroll/${run._id}`,
      subject: (t) => t("hr.approvals.notices.payRunSubject", "pay run {number}", { number: run.number }),
      detail: (t) => t("hr.approvals.notices.payRunDetail", "{period}, {people, plural, one {# person} other {# people}}.", { period: rangeText(t, run.periodStart, run.periodEnd), people: Number(row.people) }),
    };
  }
  if (kind === "pay_change") {
    // W2-A (§4.11): names and the day only, never the rates.
    const [row] = await getDb()
      .select({ employeeName: employees.name, userId: employees.userId, homeLocationId: employees.homeLocationId, effectiveFrom: hrPayChanges.effectiveFrom, proposedByUserId: hrPayChanges.proposedByUserId })
      .from(hrPayChanges)
      .innerJoin(employees, eq(employees._id, hrPayChanges.employeeId))
      .where(eq(hrPayChanges._id, id))
      .limit(1);
    if (!row) return null;
    return {
      kind,
      id,
      employeeLoginId: row.userId ?? null,
      makerUserIds: row.proposedByUserId ? [row.proposedByUserId] : [],
      locationId: row.homeLocationId,
      link: "/hr/approvals",
      subject: (t) => t("hr.payChanges.notices.subject", "{name}'s pay change", { name: row.employeeName }),
      detail: (t) => t("hr.payChanges.notices.detail", "A new rate from {day}.", { day: dateText(t, row.effectiveFrom) }),
    };
  }
  if (kind === "expense_claim") {
    const [row] = await getDb()
      .select({ number: hrExpenseClaims.number, day: hrExpenseClaims.day, employeeName: employees.name, userId: employees.userId, homeLocationId: employees.homeLocationId, categoryName: ledgerAccounts.name })
      .from(hrExpenseClaims)
      .innerJoin(employees, eq(employees._id, hrExpenseClaims.employeeId))
      .innerJoin(ledgerAccounts, eq(ledgerAccounts._id, hrExpenseClaims.categoryAccountId))
      .where(eq(hrExpenseClaims._id, id))
      .limit(1);
    if (!row) return null;
    return {
      kind,
      id,
      employeeLoginId: row.userId ?? null,
      makerUserIds: [],
      locationId: row.homeLocationId,
      link: "/hr/approvals",
      subject: (t) => t("hr.claims.notices.subject", "{name}'s expense claim {number}", { name: row.employeeName, number: row.number }),
      detail: (t) => t("hr.claims.notices.detail", "{category}, spent on {date}.", { category: row.categoryName, date: dateText(t, row.day) }),
    };
  }
  return null;
}

/** The people who decide a step of a subject: never the person it is about, and a pay run's makers only when nobody else could. */
async function stepRecipients(step: StepRuleFacts, subject: NoticeSubject): Promise<NotificationRecipient[]> {
  let people: NotificationRecipient[];
  if (step.rule === "manager_of_record") {
    const login = await loginOfEmployee(step.assigneeEmployeeId);
    people = login ? [login] : [];
  } else if (step.rule === "permission" && step.permission) {
    people = await staffRecipients({ permission: step.permission, locationId: subject.locationId });
  } else {
    people = await ownersAndAdministrators();
  }
  const seen = new Set<string>();
  people = people.filter((person) => person.userId && person.userId !== subject.employeeLoginId && !seen.has(person.userId) && seen.add(person.userId));
  // A pay change's proposer never decides it, so is never asked to.
  if (subject.kind === "pay_change") return people.filter((person) => !subject.makerUserIds.includes(person.userId!));
  if (subject.kind !== "pay_run") return people;
  const separate = normalizeHrSettings((await getSettingsLean()).hr).approvals.payRun.separateApprover;
  if (!separate) return people;
  const others = people.filter((person) => !subject.makerUserIds.includes(person.userId!));
  return others.length > 0 ? others : people;
}

async function approvalRow(approvalId: string) {
  const [row] = await getDb().select().from(hrApprovals).where(eq(hrApprovals._id, approvalId)).limit(1);
  if (!row) return null;
  const [count] = await getDb()
    .select({ steps: sql<number>`count(*)::int` })
    .from(hrApprovals)
    .where(and(eq(hrApprovals.subjectKind, row.subjectKind), eq(hrApprovals.subjectId, row.subjectId), ne(hrApprovals.status, "cancelled")));
  return { row, steps: Number(count?.steps ?? 1) };
}

async function tell(type: NotificationType, recipients: NotificationRecipient[], subject: NoticeSubject, dedupeKey: string, render: (t: NotificationTranslator) => NotificationContent): Promise<void> {
  if (recipients.length === 0) return;
  await dispatchNotification({
    type,
    recipients,
    link: subject.link,
    data: { subjectKind: subject.kind, subjectId: subject.id },
    dedupeKey,
    render: (t) => render(t),
  });
}

// ---------------------------------------------------------------------------
// The notices

/** A step now pending: whoever decides it hears (`hr_approval_needed`). */
export async function notifyApprovalNeeded(notice: { approvalId: string }): Promise<void> {
  await safely("needed", async () => {
    const found = await approvalRow(notice.approvalId);
    if (!found || found.row.status !== "pending") return;
    const subject = await noticeSubject(found.row.subjectKind, found.row.subjectId);
    if (!subject) return;
    const recipients = await stepRecipients(found.row, subject);
    await tell("hr_approval_needed", recipients, subject, `hr_approval_needed:${found.row._id}`, (t) => ({
      title: t("hr.approvals.notices.needed.title", "Waiting for your approval: {subject}", { subject: subject.subject(t) }),
      message: `${subject.detail(t)} ${t("hr.approvals.notices.stepOf", "Step {step} of {steps}.", { step: found.row.step, steps: found.steps })}`,
      actionLabel: t("hr.approvals.notices.action", "Open approvals"),
    }));
  });
}

/** A step still waiting after Settings → HR's days: its people are reminded once (`hr_approval_reminder`). */
export async function notifyApprovalReminder(notice: { approvalId: string }): Promise<void> {
  await safely("reminder", async () => {
    const found = await approvalRow(notice.approvalId);
    if (!found || found.row.status !== "pending") return;
    const subject = await noticeSubject(found.row.subjectKind, found.row.subjectId);
    if (!subject) return;
    const recipients = await stepRecipients(found.row, subject);
    await tell("hr_approval_reminder", recipients, subject, `hr_approval_reminder:${found.row._id}`, (t) => ({
      title: t("hr.approvals.notices.reminder.title", "Still waiting for your approval: {subject}", { subject: subject.subject(t) }),
      message: `${subject.detail(t)} ${t("hr.approvals.notices.stepOf", "Step {step} of {steps}.", { step: found.row.step, steps: found.steps })}`,
      actionLabel: t("hr.approvals.notices.action", "Open approvals"),
    }));
  });
}

/** A step waiting too long, sent on: the people it was sent to hear, and may now decide it (`hr_approval_escalated`). */
export async function notifyApprovalEscalated(notice: { approvalId: string; target: StepRuleFacts; days: number }): Promise<void> {
  await safely("escalated", async () => {
    const found = await approvalRow(notice.approvalId);
    if (!found || found.row.status !== "pending") return;
    const subject = await noticeSubject(found.row.subjectKind, found.row.subjectId);
    if (!subject) return;
    const recipients = await stepRecipients(notice.target, subject);
    await tell("hr_approval_escalated", recipients, subject, `hr_approval_escalated:${found.row._id}`, (t) => ({
      title: t("hr.approvals.notices.escalated.title", "Sent on to you: {subject}", { subject: subject.subject(t) }),
      message: `${subject.detail(t)} ${t("hr.approvals.notices.escalated.message", "It has waited {days, plural, one {# day} other {# days}} at step {step}; you may decide it now.", { days: notice.days, step: found.row.step })}`,
      actionLabel: t("hr.approvals.notices.action", "Open approvals"),
    }));
  });
}

/** A pay run sent back: whoever made it and sent it hears, with the reason (`hr_pay_run_returned`). */
export async function notifyPayRunReturned(notice: { payRunId: string; byUserId: string; byName: string; note: string; round: string }): Promise<void> {
  await safely("pay run returned", async () => {
    const subject = await noticeSubject("pay_run", notice.payRunId);
    if (!subject) return;
    const [run] = await getDb().select({ number: payRuns.number }).from(payRuns).where(eq(payRuns._id, notice.payRunId)).limit(1);
    const recipients = await makerRecipients(subject, notice.byUserId);
    await tell("hr_pay_run_returned", recipients, subject, `hr_pay_run_returned:${notice.payRunId}:${notice.round}`, (t) => ({
      title: t("hr.approvals.notices.returned.title", "Pay run {number} was sent back", { number: run?.number ?? "" }),
      message: t("hr.approvals.notices.returned.message", "{name}: {note}", { name: notice.byName, note: notice.note }),
      actionLabel: t("hr.approvals.notices.returned.action", "Open the pay run"),
    }));
  });
}

/** A pay run approved through its review: whoever made it hears (`hr_approval_decided`). */
export async function notifyPayRunApproved(notice: { payRunId: string; byUserId: string; byName: string }): Promise<void> {
  await safely("pay run approved", async () => {
    const subject = await noticeSubject("pay_run", notice.payRunId);
    if (!subject) return;
    const [run] = await getDb().select({ number: payRuns.number }).from(payRuns).where(eq(payRuns._id, notice.payRunId)).limit(1);
    const recipients = await makerRecipients(subject, notice.byUserId);
    await tell("hr_approval_decided", recipients, subject, `hr_approval_decided:${notice.payRunId}`, (t) => ({
      title: t("hr.approvals.notices.approved.title", "Pay run {number} is approved", { number: run?.number ?? "" }),
      message: t("hr.approvals.notices.approved.message", "Approved by {name}. It is in the books and ready to pay.", { name: notice.byName }),
      actionLabel: t("hr.approvals.notices.returned.action", "Open the pay run"),
    }));
  });
}

/** A pay run's makers with an active login, not the one who decided. */
async function makerRecipients(subject: NoticeSubject, byUserId: string): Promise<NotificationRecipient[]> {
  const ids = subject.makerUserIds.filter((id) => id !== byUserId);
  if (ids.length === 0) return [];
  const rows = await getDb()
    .select({ id: users.id, name: users.name, email: users.email, phone: users.phone, preferences: users.preferences })
    .from(users)
    .where(and(inArray(users.id, ids), eq(users.status, USER_ACCOUNT_STATUS.ACTIVE)));
  return rows.map(toRecipient);
}
