import "server-only";

import { createHash } from "node:crypto";
import { and, asc, eq, gte, inArray, lte } from "drizzle-orm";
import { USER_ACCOUNT_STATUS } from "@/config/app.config";
import { isDemoModeEnabled } from "@/lib/demo-mode";
import { addDays, businessDay } from "@/lib/dates/business-time";
import { brandedEmailHtml, emailRowsHtml } from "@/lib/email/email-layout";
import { isEmailDeliveryConfigured, sendEmail } from "@/lib/email/email";
import { branchTimeZone, branchTimeZones } from "@/lib/hr/hr-time-server";
import { shiftTimeText } from "@/lib/hr/roster-rules";
import {
  dispatchEvent,
  dispatchEventByScope,
  dispatchNotification,
  eventRecipients,
  staffRecipients,
  type DispatchOptions,
  type NotificationContent,
  type NotificationRecipient,
} from "@/lib/notifications/dispatch";
import { notificationTranslator, type NotificationTranslator } from "@/lib/notifications/notification-text";
import type { NotificationType } from "@/lib/notifications/notification-types";
import { partyDefaultsFrom } from "@/lib/parties/party-settings";
import { getDb } from "@/lib/pg/client";
import {
  employeeDocuments,
  employees,
  hrLeaveRequests,
  hrLeaveTypes,
  hrShiftSwaps,
  hrShifts,
  hrTimeEntries,
  locations,
  payRunLines,
  payRuns,
  users,
} from "@/lib/pg/schema";
import { normalizeHrSettings } from "@/lib/settings/sections/hr";
import { normalizeNotificationSettings } from "@/lib/settings/sections/notifications";
import { getSettingsLean } from "@/lib/settings/settings-store";
import type { ISettingsData } from "@/lib/settings/settings-types";
import { normalizePhoneNumber } from "@/lib/sms/phone";
import { sendSms } from "@/lib/sms/sms";
import { buildNotificationSmsBody, smsStoreName } from "@/lib/sms/sms-text";

/**
 * What HR tells people (docs/HRM_PLAN.md §4.11, P31): one function per
 * notice. W0 made them empty so every tab could call them from the start;
 * W2-C filled them in. Each takes ids and reads what it needs itself, and
 * none ever throws: a notice that fails must never undo or refuse the action
 * that raised it.
 *
 * - **To the managers** (a leave request, a clock out missing, offline
 *   clock-ins, documents expiring): the people of the branch holding the key
 *   of `NOTIFICATION_EVENTS`, on the channels of its Settings → Notifications
 *   row.
 * - **To the employee** (their roster, a shift changed, their leave decided):
 *   an employee with a login hears in the bell, and by email or text where
 *   that event's Settings → Notifications row says so. One without a login has
 *   no bell: they hear of their roster and their shifts by text or email only
 *   while Settings → HR → Notices switches that on (both off by default, P31),
 *   each with its own dedupe key in the outbox.
 * - **In the bell only**: a payslip ready (the payslip itself is emailed by
 *   the pay run, lib/hr/payslip.ts), and shift swaps.
 *
 * Nothing leaves a demo (P38): its notices reach the bell, never an email or
 * a text. No notice carries an amount: a payslip notice names the period.
 */

/** The bell only: for the notices that have no Settings → Notifications row. */
const IN_APP_ONLY = { inApp: true, email: false, sms: false } as const;

/**
 * The settings a notice goes out under. On a demo every event's email and
 * text are switched off here, so the dispatch keeps it to the bell.
 */
async function noticeSettings(): Promise<ISettingsData> {
  const settings = await getSettingsLean();
  if (!isDemoModeEnabled()) return settings;
  const config = normalizeNotificationSettings(settings.notifications);
  const events = Object.fromEntries(Object.entries(config.events).map(([event, channels]) => [event, { ...channels, email: false, sms: false }]));
  return { ...settings, notifications: { ...config, events } } as ISettingsData;
}

/** Runs a notice, logging what fails: a notice never throws (see above). */
async function safely(name: string, work: () => Promise<void>): Promise<void> {
  try {
    await work();
  } catch (error) {
    console.error(`hr notice ${name} failed:`, error);
  }
}

/** A short, stable key for a batch of ids (the outbox keys hold 200 characters at most). */
function batchKey(parts: readonly string[]): string {
  return createHash("sha1").update([...parts].sort().join(",")).digest("hex").slice(0, 16);
}

// ---------------------------------------------------------------------------
// Who: an employee, with or without a login

interface NoticePerson {
  employeeId: string;
  name: string;
  homeLocationId: string;
  /** Their login, when they have one still active: the bell's recipient. */
  login: NotificationRecipient | null;
  /** The HR file's own number and address, for someone without a login. */
  phone: string | null;
  email: string | null;
}

async function noticePeople(employeeIds: readonly string[]): Promise<Map<string, NoticePerson>> {
  const ids = [...new Set(employeeIds)];
  if (ids.length === 0) return new Map();
  const rows = await getDb()
    .select({
      employeeId: employees._id,
      name: employees.name,
      homeLocationId: employees.homeLocationId,
      phone: employees.phone,
      email: employees.email,
      userId: employees.userId,
      userName: users.name,
      userEmail: users.email,
      userPhone: users.phone,
      userStatus: users.status,
      preferences: users.preferences,
    })
    .from(employees)
    .leftJoin(users, eq(users.id, employees.userId))
    .where(inArray(employees._id, ids));
  return new Map(
    rows.map((row) => [
      row.employeeId,
      {
        employeeId: row.employeeId,
        name: row.name,
        homeLocationId: row.homeLocationId,
        phone: row.phone,
        email: row.email,
        login:
          row.userId && row.userStatus === USER_ACCOUNT_STATUS.ACTIVE
            ? {
                userId: row.userId,
                name: row.userName ?? row.name,
                email: row.userEmail ?? undefined,
                phone: row.userPhone || undefined,
                locale: row.preferences?.language || undefined,
              }
            : null,
      },
    ]),
  );
}

async function branchNames(ids: readonly string[]): Promise<Map<string, string>> {
  const unique = [...new Set(ids)];
  if (unique.length === 0) return new Map();
  const rows = await getDb().select({ _id: locations._id, name: locations.name }).from(locations).where(inArray(locations._id, unique));
  return new Map(rows.map((row) => [row._id, row.name]));
}

/**
 * Tells someone without a login by text and by email, each only while
 * Settings → HR → Notices switches it on, never on a demo. Written in the
 * business's language; no link, as they cannot sign in.
 */
async function tellWithoutLogin(
  person: NoticePerson,
  settings: ISettingsData,
  type: NotificationType,
  key: string,
  render: (t: NotificationTranslator) => NotificationContent,
): Promise<void> {
  if (person.login || isDemoModeEnabled()) return;
  const hr = normalizeHrSettings(settings.hr);
  if (!hr.rosterSms && !hr.rosterEmail) return;
  const t = notificationTranslator(settings.general?.defaultLanguage);
  const content = render(t);
  if (hr.rosterSms && person.phone) {
    const to = normalizePhoneNumber(person.phone, { defaultCountry: partyDefaultsFrom(settings).defaultCountry ?? undefined });
    if (to) {
      await sendSms({
        to,
        body: buildNotificationSmsBody({ storeName: smsStoreName(settings.general?.storeName), message: content.sms ?? content.message }),
        category: type,
        dedupeKey: `${key}:sms`,
        settings,
      });
    }
  }
  if (hr.rosterEmail && person.email && isEmailDeliveryConfigured(settings)) {
    await sendEmail({
      to: person.email,
      subject: content.title,
      html: brandedEmailHtml({
        settings,
        t,
        title: content.title,
        greeting: t("hr.notices.greeting", "Hello {name},", { name: person.name }),
        paragraphs: content.paragraphs ?? [content.message],
        bodyHtml: content.bodyHtml,
        action: null,
      }),
      settings,
      category: type,
      dedupeKey: `${key}:email`,
    });
  }
}

/** One employee's notice: the bell (and its row's channels) with a login, else a text or an email by Settings → HR. */
async function tellEmployee(
  person: NoticePerson,
  settings: ISettingsData,
  options: Pick<DispatchOptions, "type" | "event" | "channels" | "link" | "data" | "dedupeKey"> & { outboxKey: string | null },
  render: (t: NotificationTranslator) => NotificationContent,
): Promise<void> {
  if (person.login) {
    const { type, event, channels, link, data, dedupeKey } = options;
    await dispatchNotification({ type, event, channels, link, data, dedupeKey, recipients: [person.login], render: (t) => render(t), settings });
    return;
  }
  if (options.outboxKey) await tellWithoutLogin(person, settings, options.type, options.outboxKey, render);
}

// ---------------------------------------------------------------------------
// Words

const dayText = (t: NotificationTranslator, day: string) =>
  new Intl.DateTimeFormat(t.locale, { weekday: "short", day: "numeric", month: "short", timeZone: "UTC" }).format(new Date(`${day}T00:00:00Z`));

const dateText = (t: NotificationTranslator, day: string) =>
  new Intl.DateTimeFormat(t.locale, { dateStyle: "medium", timeZone: "UTC" }).format(new Date(`${day}T00:00:00Z`));

const rangeText = (t: NotificationTranslator, from: string, to: string) => (from === to ? dateText(t, from) : `${dateText(t, from)} – ${dateText(t, to)}`);

// ---------------------------------------------------------------------------
// The roster

/** A week of the roster published at a branch: everyone on it hears of their shifts (`hr_roster_published`). */
export interface RosterPublishedNotice {
  locationId: string;
  /** The week's first day. */
  weekStart: string;
  employeeIds: readonly string[];
  /** Raised by every publish of the week, so a second publish is a new notice. */
  version: number;
}

export async function notifyRosterPublished(notice: RosterPublishedNotice): Promise<void> {
  await safely("roster published", async () => {
    if (notice.employeeIds.length === 0) return;
    const settings = await noticeSettings();
    const [people, names, zone] = await Promise.all([
      noticePeople(notice.employeeIds),
      branchNames([notice.locationId]),
      branchTimeZone(notice.locationId, settings),
    ]);
    const branch = names.get(notice.locationId) ?? "";
    // Read here rather than through lib/hr/roster.ts's publishedShiftsFor: the roster imports this module.
    const shifts = await getDb()
      .select({ _id: hrShifts._id, employeeId: hrShifts.employeeId, day: hrShifts.day, startsAt: hrShifts.startsAt, endsAt: hrShifts.endsAt })
      .from(hrShifts)
      .where(
        and(
          inArray(hrShifts.employeeId, [...new Set(notice.employeeIds)]),
          eq(hrShifts.locationId, notice.locationId),
          eq(hrShifts.status, "published"),
          gte(hrShifts.day, notice.weekStart),
          lte(hrShifts.day, addDays(notice.weekStart, 6)),
        ),
      )
      .orderBy(asc(hrShifts.startsAt), asc(hrShifts._id));
    const told: string[] = [];
    for (const person of people.values()) {
      const own = shifts.filter((shift) => shift.employeeId === person.employeeId);
      // Their drafts were cancelled before the publish: nothing of theirs is on the week now.
      if (own.length === 0) continue;
      const render = (t: NotificationTranslator): NotificationContent => {
        const lines = own.map((shift) => `${dayText(t, shift.day)} ${shiftTimeText(shift, zone)}`);
        const values = { branch, week: dateText(t, notice.weekStart), count: own.length, shifts: lines.join(", ") };
        return {
          title: t("hr.notices.rosterPublished.title", "Your shifts for the week of {week}", values),
          message: t("hr.notices.rosterPublished.message", "{count, plural, one {# shift} other {# shifts}} at {branch}: {shifts}.", values),
          bodyHtml: emailRowsHtml(own.map((shift) => [dayText(t, shift.day), shiftTimeText(shift, zone)] as const)),
          actionLabel: t("hr.notices.rosterPublished.action", "See my shifts"),
        };
      };
      await tellEmployee(
        person,
        settings,
        {
          type: "hr_roster_published",
          event: "hrRosterPublished",
          link: "/my-work?tab=shifts",
          data: { locationId: notice.locationId, weekStart: notice.weekStart, version: notice.version },
          dedupeKey: `hr_roster_published:${notice.locationId}:${notice.weekStart}:${notice.version}`,
          outboxKey: `roster:${person.employeeId}:${notice.locationId}:${notice.weekStart}:${notice.version}`,
        },
        render,
      );
      told.push(...own.map((shift) => shift._id));
    }
    if (told.length > 0) await getDb().update(hrShifts).set({ notifiedAt: new Date() }).where(inArray(hrShifts._id, told));
  });
}

/** A published shift changed or cancelled: its employee hears (`hr_shift_changed`). */
export interface ShiftChangedNotice {
  shiftId: string;
  change: "changed" | "cancelled";
}

export async function notifyShiftChanged(notice: ShiftChangedNotice): Promise<void> {
  await safely("shift changed", async () => {
    const [shift] = await getDb()
      .select({
        _id: hrShifts._id,
        employeeId: hrShifts.employeeId,
        locationId: hrShifts.locationId,
        day: hrShifts.day,
        startsAt: hrShifts.startsAt,
        endsAt: hrShifts.endsAt,
        status: hrShifts.status,
        version: hrShifts.version,
      })
      .from(hrShifts)
      .where(eq(hrShifts._id, notice.shiftId))
      .limit(1);
    // A draft was never seen by its employee: only a published (or since cancelled) shift is news.
    if (!shift || shift.status === "draft") return;
    const settings = await noticeSettings();
    const [people, names, zone] = await Promise.all([
      noticePeople([shift.employeeId]),
      branchNames([shift.locationId]),
      branchTimeZone(shift.locationId, settings),
    ]);
    const person = people.get(shift.employeeId);
    if (!person) return;
    const cancelled = notice.change === "cancelled" || shift.status === "cancelled";
    const render = (t: NotificationTranslator): NotificationContent => {
      const values = { day: dayText(t, shift.day), branch: names.get(shift.locationId) ?? "", times: shiftTimeText(shift, zone) };
      return cancelled
        ? {
            title: t("hr.notices.shiftCancelled.title", "Your shift on {day} is cancelled", values),
            message: t("hr.notices.shiftCancelled.message", "Your shift at {branch} on {day}, {times}, is cancelled.", values),
            actionLabel: t("hr.notices.rosterPublished.action", "See my shifts"),
          }
        : {
            title: t("hr.notices.shiftChanged.title", "Your shift on {day} changed", values),
            message: t("hr.notices.shiftChanged.message", "Your shift at {branch} on {day} is now {times}.", values),
            actionLabel: t("hr.notices.rosterPublished.action", "See my shifts"),
          };
    };
    await tellEmployee(
      person,
      settings,
      {
        type: "hr_shift_changed",
        event: "hrShiftChanged",
        link: "/my-work?tab=shifts",
        data: { shiftId: shift._id, change: cancelled ? "cancelled" : "changed" },
        dedupeKey: `hr_shift_changed:${shift._id}:${shift.version}`,
        outboxKey: `shift:${person.employeeId}:${shift._id}:${shift.version}`,
      },
      render,
    );
    await getDb().update(hrShifts).set({ notifiedAt: new Date() }).where(eq(hrShifts._id, shift._id));
  });
}

// ---------------------------------------------------------------------------
// Leave

async function leaveRequestOf(requestId: string) {
  const [row] = await getDb()
    .select({
      _id: hrLeaveRequests._id,
      employeeId: hrLeaveRequests.employeeId,
      fromDay: hrLeaveRequests.fromDay,
      toDay: hrLeaveRequests.toDay,
      days: hrLeaveRequests.days,
      status: hrLeaveRequests.status,
      requestedByUserId: hrLeaveRequests.requestedByUserId,
      decidedByUserId: hrLeaveRequests.decidedByUserId,
      decisionNote: hrLeaveRequests.decisionNote,
      typeName: hrLeaveTypes.name,
    })
    .from(hrLeaveRequests)
    .innerJoin(hrLeaveTypes, eq(hrLeaveTypes._id, hrLeaveRequests.leaveTypeId))
    .where(eq(hrLeaveRequests._id, requestId))
    .limit(1);
  return row ?? null;
}

/** A leave request made: the branch's `hr.manage_leave` hear (`hr_leave_requested`, Settings → Notifications). */
export async function notifyLeaveRequested(notice: { requestId: string }): Promise<void> {
  await safely("leave requested", async () => {
    const request = await leaveRequestOf(notice.requestId);
    if (!request || request.status !== "pending") return;
    const person = (await noticePeople([request.employeeId])).get(request.employeeId);
    if (!person) return;
    // Not to the person asking, nor the one it is for: neither decides on their own leave here.
    const self = new Set([request.requestedByUserId, person.login?.userId].filter(Boolean));
    const recipients = (await eventRecipients("hrLeaveRequested", person.homeLocationId)).filter((recipient) => !self.has(recipient.userId));
    if (recipients.length === 0) return;
    const settings = await noticeSettings();
    await dispatchNotification({
      type: "hr_leave_requested",
      event: "hrLeaveRequested",
      recipients,
      settings,
      link: "/hr/leave",
      data: { requestId: request._id, employeeId: request.employeeId },
      dedupeKey: `hr_leave_requested:${request._id}`,
      render: (t) => {
        const values = { name: person.name, type: request.typeName, dates: rangeText(t, request.fromDay, request.toDay), days: request.days };
        return {
          title: t("hr.notices.leaveRequested.title", "{name} asks for leave", values),
          message: t("hr.notices.leaveRequested.message", "{type}, {dates} ({days, plural, one {# day} other {# days}}).", values),
          actionLabel: t("hr.notices.leaveRequested.action", "Open leave requests"),
        };
      },
    });
  });
}

/** A leave request approved, refused or cancelled: the employee hears (`hr_leave_decided`). */
export async function notifyLeaveDecided(notice: { requestId: string; decision: "approved" | "rejected" | "cancelled" }): Promise<void> {
  await safely("leave decided", async () => {
    const request = await leaveRequestOf(notice.requestId);
    if (!request) return;
    const person = (await noticePeople([request.employeeId])).get(request.employeeId);
    // In the bell only (§4.11): someone without a login is told by their manager.
    if (!person?.login) return;
    // Their own cancellation from My work is no news to them.
    if (request.decidedByUserId && request.decidedByUserId === person.login.userId) return;
    const settings = await noticeSettings();
    await dispatchNotification({
      type: "hr_leave_decided",
      event: "hrLeaveDecided",
      recipients: [person.login],
      settings,
      link: "/my-work?tab=leave",
      data: { requestId: request._id, decision: notice.decision },
      dedupeKey: `hr_leave_decided:${request._id}:${notice.decision}`,
      render: (t) => {
        const values = { type: request.typeName, dates: rangeText(t, request.fromDay, request.toDay), note: request.decisionNote ?? "" };
        const title =
          notice.decision === "approved"
            ? t("hr.notices.leaveDecided.approved", "Your leave is approved", values)
            : notice.decision === "rejected"
              ? t("hr.notices.leaveDecided.rejected", "Your leave request was refused", values)
              : t("hr.notices.leaveDecided.cancelled", "Your leave was cancelled", values);
        const message = t("hr.notices.leaveDecided.message", "{type}, {dates}.", values);
        return {
          title,
          message: request.decisionNote ? `${message} ${t("hr.notices.leaveDecided.note", "Note: {note}", values)}` : message,
          actionLabel: t("hr.notices.leaveDecided.action", "See my leave"),
        };
      },
    });
  });
}

// ---------------------------------------------------------------------------
// The time clock

/** Time entries just turned "clock out missing": the branch's `hr.manage_attendance` hear once (`hr_missing_clock_out`). */
export async function notifyMissingClockOut(notice: { timeEntryIds: readonly string[] }): Promise<void> {
  await safely("missing clock out", async () => {
    const ids = [...new Set(notice.timeEntryIds)];
    if (ids.length === 0) return;
    const entries = await getDb()
      .select({ _id: hrTimeEntries._id, locationId: hrTimeEntries.locationId, day: hrTimeEntries.day, name: employees.name })
      .from(hrTimeEntries)
      .innerJoin(employees, eq(employees._id, hrTimeEntries.employeeId))
      .where(and(inArray(hrTimeEntries._id, ids), eq(hrTimeEntries.status, "missing_out")))
      .orderBy(asc(employees.name), asc(hrTimeEntries.day));
    if (entries.length === 0) return;
    const settings = await noticeSettings();
    const names = await branchNames(entries.map((entry) => entry.locationId));
    const byBranch = new Map<string, typeof entries>();
    for (const entry of entries) byBranch.set(entry.locationId, [...(byBranch.get(entry.locationId) ?? []), entry]);
    for (const [locationId, rows] of byBranch) {
      await dispatchEvent({
        event: "hrMissingClockOut",
        locationId,
        settings,
        link: "/hr/attendance?tab=timesheets",
        data: { locationId, timeEntryIds: rows.map((row) => row._id) },
        dedupeKey: `hr_missing_clock_out:${locationId}:${batchKey(rows.map((row) => row._id))}`,
        render: (t) => {
          const values = { count: rows.length, branch: names.get(locationId) ?? "", names: rows.map((row) => `${row.name} (${dayText(t, row.day)})`).join(", ") };
          return {
            title: t("hr.notices.missingClockOut.title", "Clock out missing at {branch}", values),
            message: t(
              "hr.notices.missingClockOut.message",
              "{count, plural, one {# time entry has} other {# time entries have}} no clock out and count no hours until fixed: {names}.",
              values,
            ),
            actionLabel: t("hr.notices.missingClockOut.action", "Open timesheets"),
          };
        },
      });
    }
  });
}

/** Offline time entries still to confirm at a branch, once a day (`hr_offline_punches`). */
export async function notifyOfflinePunches(notice: { locationId: string; count: number }): Promise<void> {
  await safely("offline punches", async () => {
    if (notice.count <= 0) return;
    const settings = await noticeSettings();
    const [names, zone] = await Promise.all([branchNames([notice.locationId]), branchTimeZone(notice.locationId, settings)]);
    const today = businessDay(new Date(), zone);
    await dispatchEvent({
      event: "hrOfflinePunches",
      locationId: notice.locationId,
      settings,
      link: "/hr/attendance?tab=timesheets",
      data: { locationId: notice.locationId, count: notice.count, day: today },
      // Once a day per branch, whichever job gets there first (hr-attendance at 09:00, hr-notices at the digest hour).
      dedupeKey: `hr_offline_punches:${notice.locationId}:${today}`,
      render: (t) => {
        const values = { count: notice.count, branch: names.get(notice.locationId) ?? "" };
        return {
          title: t("hr.notices.offlinePunches.title", "Offline clock-ins to confirm at {branch}", values),
          message: t(
            "hr.notices.offlinePunches.message",
            "{count, plural, one {# clock-in was} other {# clock-ins were}} taken while the till was offline. They are not paid until confirmed.",
            values,
          ),
          actionLabel: t("hr.notices.missingClockOut.action", "Open timesheets"),
        };
      },
    });
  });
}

// ---------------------------------------------------------------------------
// Documents

/** Employee documents expiring within Settings → HR's notice days, once each (`hr_document_expiring`). */
export async function notifyDocumentExpiring(notice: { documentIds: readonly string[] }): Promise<void> {
  await safely("document expiring", async () => {
    const ids = [...new Set(notice.documentIds)];
    if (ids.length === 0) return;
    const documents = await getDb()
      .select({
        _id: employeeDocuments._id,
        title: employeeDocuments.title,
        expiresOn: employeeDocuments.expiresOn,
        employeeId: employees._id,
        name: employees.name,
        homeLocationId: employees.homeLocationId,
      })
      .from(employeeDocuments)
      .innerJoin(employees, eq(employees._id, employeeDocuments.employeeId))
      .where(inArray(employeeDocuments._id, ids))
      .orderBy(asc(employeeDocuments.expiresOn), asc(employees.name));
    const due = documents.filter((document) => document.expiresOn !== null);
    if (due.length === 0) return;
    const settings = await noticeSettings();
    await dispatchEventByScope({
      event: "hrDocumentExpiring",
      settings,
      link: "/hr/employees",
      // Someone kept to some branches reads only the documents of the people whose home is one of them.
      build: async (scope) => {
        const rows = scope.locationIds === null ? due : due.filter((document) => scope.locationIds!.includes(document.homeLocationId));
        if (rows.length === 0) return null;
        return {
          data: { documentIds: rows.map((row) => row._id), employeeIds: [...new Set(rows.map((row) => row.employeeId))] },
          dedupeKey: `hr_document_expiring:${batchKey(rows.map((row) => `${row._id}@${row.expiresOn}`))}`,
          render: (t: NotificationTranslator) => {
            const values = {
              count: rows.length,
              list: rows
                .slice(0, 5)
                .map((row) => t("hr.notices.documentExpiring.item", "{name}: {title} ({date})", { name: row.name, title: row.title, date: dateText(t, row.expiresOn!) }))
                .join(", "),
            };
            return {
              title: t("hr.notices.documentExpiring.title", "{count, plural, one {# employee document expires} other {# employee documents expire}} soon", values),
              message: values.list,
              bodyHtml: emailRowsHtml(rows.map((row) => [`${row.name}: ${row.title}`, dateText(t, row.expiresOn!)] as const)),
              actionLabel: t("hr.notices.documentExpiring.action", "Open the employees"),
            };
          },
        };
      },
    });
  });
}

// ---------------------------------------------------------------------------
// Pay

/** A pay run approved: each person on it with a login hears, in the bell (`hr_payslip_ready`). */
export async function notifyPayslipReady(notice: { payRunId: string; lineIds?: readonly string[] }): Promise<void> {
  await safely("payslip ready", async () => {
    const [run] = await getDb()
      .select({ _id: payRuns._id, number: payRuns.number, periodStart: payRuns.periodStart, periodEnd: payRuns.periodEnd, status: payRuns.status })
      .from(payRuns)
      .where(eq(payRuns._id, notice.payRunId))
      .limit(1);
    if (!run || run.status === "draft" || run.status === "void" || notice.lineIds?.length === 0) return;
    const lines = await getDb()
      .select({ _id: payRunLines._id, employeeId: payRunLines.employeeId })
      .from(payRunLines)
      .where(
        and(
          eq(payRunLines.payRunId, run._id),
          eq(payRunLines.active, true),
          notice.lineIds ? inArray(payRunLines._id, [...notice.lineIds]) : undefined,
        ),
      );
    if (lines.length === 0) return;
    const people = await noticePeople(lines.map((line) => line.employeeId));
    const settings = await noticeSettings();
    for (const line of lines) {
      const login = people.get(line.employeeId)?.login;
      if (!login) continue;
      await dispatchNotification({
        type: "hr_payslip_ready",
        channels: IN_APP_ONLY,
        recipients: [login],
        settings,
        link: "/my-work?tab=payslips",
        data: { payRunId: run._id, lineId: line._id },
        dedupeKey: `hr_payslip_ready:${line._id}`,
        render: (t) => {
          const values = { period: rangeText(t, run.periodStart, run.periodEnd), number: run.number };
          return {
            title: t("hr.notices.payslipReady.title", "Your payslip is ready", values),
            message: t("hr.notices.payslipReady.message", "Your payslip for {period} ({number}) is ready.", values),
            actionLabel: t("hr.notices.payslipReady.action", "See my payslips"),
          };
        },
      });
    }
  });
}

// ---------------------------------------------------------------------------
// Shift swaps

async function swapOf(swapId: string) {
  const [swap] = await getDb()
    .select({
      _id: hrShiftSwaps._id,
      kind: hrShiftSwaps.kind,
      status: hrShiftSwaps.status,
      fromEmployeeId: hrShiftSwaps.fromEmployeeId,
      toEmployeeId: hrShiftSwaps.toEmployeeId,
      shiftId: hrShiftSwaps.shiftId,
      toShiftId: hrShiftSwaps.toShiftId,
      decidedByUserId: hrShiftSwaps.decidedByUserId,
    })
    .from(hrShiftSwaps)
    .where(eq(hrShiftSwaps._id, swapId))
    .limit(1);
  if (!swap) return null;
  const shiftIds = [swap.shiftId, swap.toShiftId].filter((id): id is string => Boolean(id));
  const shifts = await getDb()
    .select({ _id: hrShifts._id, locationId: hrShifts.locationId, day: hrShifts.day, startsAt: hrShifts.startsAt, endsAt: hrShifts.endsAt })
    .from(hrShifts)
    .where(inArray(hrShifts._id, shiftIds));
  const shift = shifts.find((row) => row._id === swap.shiftId);
  if (!shift) return null;
  const zones = await branchTimeZones(shifts.map((row) => row.locationId));
  return { swap, shift, toShift: shifts.find((row) => row._id === swap.toShiftId) ?? null, zones };
}

/** A shift swap asked for: first the colleague, then, once they accept, the managers (`hr_swap_requested`). */
export async function notifySwapRequested(notice: { swapId: string; stage: "colleague" | "manager" }): Promise<void> {
  await safely("swap requested", async () => {
    const found = await swapOf(notice.swapId);
    if (!found) return;
    const { swap, shift, toShift, zones } = found;
    const people = await noticePeople([swap.fromEmployeeId, ...(swap.toEmployeeId ? [swap.toEmployeeId] : [])]);
    const from = people.get(swap.fromEmployeeId);
    const to = swap.toEmployeeId ? people.get(swap.toEmployeeId) : undefined;
    if (!from) return;
    const timesOf = (row: { locationId: string; startsAt: Date; endsAt: Date }) => shiftTimeText(row, zones.get(row.locationId) ?? "UTC");
    const render = (t: NotificationTranslator): NotificationContent => {
      const values = {
        from: from.name,
        to: to?.name ?? "",
        day: dayText(t, shift.day),
        times: timesOf(shift),
        theirDay: toShift ? dayText(t, toShift.day) : "",
        theirTimes: toShift ? timesOf(toShift) : "",
      };
      const message =
        swap.kind === "swap"
          ? t("hr.notices.swapRequested.swapMessage", "{from} offers their shift on {day}, {times}, for {to}'s shift on {theirDay}, {theirTimes}.", values)
          : t("hr.notices.swapRequested.giveMessage", "{from} offers their shift on {day}, {times}, to {to}.", values);
      return {
        title:
          notice.stage === "colleague"
            ? t("hr.notices.swapRequested.colleagueTitle", "{from} asks you to take a shift", values)
            : t("hr.notices.swapRequested.managerTitle", "A shift swap to approve", values),
        message,
        actionLabel: t("hr.notices.swapRequested.action", "Open"),
      };
    };
    let recipients: NotificationRecipient[] = [];
    if (notice.stage === "colleague") {
      if (to?.login) recipients = [to.login];
    } else {
      const self = new Set([from.login?.userId, to?.login?.userId].filter(Boolean));
      recipients = (await staffRecipients({ permission: "hr.manage_roster", locationId: shift.locationId })).filter((recipient) => !self.has(recipient.userId));
    }
    if (recipients.length === 0) return;
    await dispatchNotification({
      type: "hr_swap_requested",
      channels: IN_APP_ONLY,
      recipients,
      settings: await noticeSettings(),
      link: notice.stage === "colleague" ? "/my-work?tab=swaps" : "/hr/roster",
      data: { swapId: swap._id, stage: notice.stage },
      dedupeKey: `hr_swap_requested:${swap._id}:${notice.stage}`,
      render,
    });
  });
}

/** A shift swap approved, refused or cancelled: both employees hear (`hr_swap_decided`). */
export async function notifySwapDecided(notice: { swapId: string }): Promise<void> {
  await safely("swap decided", async () => {
    const found = await swapOf(notice.swapId);
    if (!found) return;
    const { swap, shift, zones } = found;
    if (swap.status === "pending" || swap.status === "accepted") return;
    const people = await noticePeople([swap.fromEmployeeId, ...(swap.toEmployeeId ? [swap.toEmployeeId] : [])]);
    // Not to whoever decided it themselves (a cancelled request by the one who asked).
    const recipients = [...people.values()]
      .map((person) => person.login)
      .filter((login): login is NotificationRecipient => Boolean(login) && login!.userId !== swap.decidedByUserId);
    if (recipients.length === 0) return;
    await dispatchNotification({
      type: "hr_swap_decided",
      channels: IN_APP_ONLY,
      recipients,
      settings: await noticeSettings(),
      link: "/my-work?tab=swaps",
      data: { swapId: swap._id, status: swap.status },
      dedupeKey: `hr_swap_decided:${swap._id}:${swap.status}`,
      render: (t) => {
        const values = { day: dayText(t, shift.day), times: shiftTimeText(shift, zones.get(shift.locationId) ?? "UTC") };
        const title =
          swap.status === "approved"
            ? t("hr.notices.swapDecided.approved", "Shift swap approved", values)
            : swap.status === "rejected"
              ? t("hr.notices.swapDecided.rejected", "Shift swap refused", values)
              : t("hr.notices.swapDecided.cancelled", "Shift swap cancelled", values);
        return {
          title,
          message: t("hr.notices.swapDecided.message", "The shift on {day}, {times}.", values),
          actionLabel: t("hr.notices.rosterPublished.action", "See my shifts"),
        };
      },
    });
  });
}
