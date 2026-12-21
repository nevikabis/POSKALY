import "server-only";

import { and, eq, inArray, isNotNull } from "drizzle-orm";
import { USER_ACCOUNT_STATUS } from "@/config/app.config";
import { branchTimeZone } from "@/lib/hr/hr-time-server";
import { shiftTimeText } from "@/lib/hr/roster-rules";
import { dispatchNotification, type NotificationRecipient } from "@/lib/notifications/dispatch";
import type { NotificationTranslator } from "@/lib/notifications/notification-text";
import { getDb } from "@/lib/pg/client";
import { employeeAvailability, employees, hrOpenShifts, locations, users } from "@/lib/pg/schema";

/**
 * What the roster's extras tell people (docs/HRM2_PLAN.md §4.20), in the
 * bell only and only to people with a login: an open shift posted to those
 * who may take it (`hr_open_shift_posted`), given (`hr_open_shift_assigned`,
 * to whoever got it and to those who asked but did not), and availability
 * approved or refused (`hr_availability_decided`). Each reads what it
 * needs, names no amount, and never throws: a notice that fails never undoes
 * the action that raised it.
 */

async function safely(name: string, work: () => Promise<void>): Promise<void> {
  try {
    await work();
  } catch (error) {
    console.error(`hr roster notice ${name} failed:`, error);
  }
}

const IN_APP_ONLY = { inApp: true, email: false, sms: false } as const;

const dayText = (t: NotificationTranslator, day: string) =>
  new Intl.DateTimeFormat(t.locale, { weekday: "short", day: "numeric", month: "short", timeZone: "UTC" }).format(new Date(`${day}T00:00:00Z`));

/** The active logins of these HR files, by employee id. */
async function loginsOf(employeeIds: readonly string[]): Promise<Map<string, NotificationRecipient>> {
  const ids = [...new Set(employeeIds)];
  if (ids.length === 0) return new Map();
  const rows = await getDb()
    .select({ employeeId: employees._id, userId: users.id, name: users.name, email: users.email, phone: users.phone, preferences: users.preferences })
    .from(employees)
    .innerJoin(users, eq(users.id, employees.userId))
    .where(and(inArray(employees._id, ids), isNotNull(employees.userId), eq(users.status, USER_ACCOUNT_STATUS.ACTIVE)));
  return new Map(
    rows.map((row) => [
      row.employeeId,
      { userId: row.userId, name: row.name, email: row.email ?? undefined, phone: row.phone || undefined, locale: row.preferences?.language || undefined },
    ]),
  );
}

async function openShiftOf(openShiftId: string) {
  const [row] = await getDb()
    .select({
      _id: hrOpenShifts._id,
      locationId: hrOpenShifts.locationId,
      day: hrOpenShifts.day,
      startsAt: hrOpenShifts.startsAt,
      endsAt: hrOpenShifts.endsAt,
      label: hrOpenShifts.label,
      branchName: locations.name,
    })
    .from(hrOpenShifts)
    .innerJoin(locations, eq(locations._id, hrOpenShifts.locationId))
    .where(eq(hrOpenShifts._id, openShiftId))
    .limit(1);
  if (!row) return null;
  return { ...row, times: shiftTimeText(row, await branchTimeZone(row.locationId)) };
}

/** An open shift posted: the people who may take it hear. */
export async function notifyOpenShiftPosted(notice: { openShiftId: string; employeeIds: readonly string[] }): Promise<void> {
  await safely("open shift posted", async () => {
    const open = await openShiftOf(notice.openShiftId);
    const logins = await loginsOf(notice.employeeIds);
    if (!open || logins.size === 0) return;
    await dispatchNotification({
      type: "hr_open_shift_posted",
      channels: IN_APP_ONLY,
      recipients: [...logins.values()],
      link: "/my-work?tab=open-shifts",
      data: { openShiftId: open._id },
      dedupeKey: `hr_open_shift_posted:${open._id}`,
      render: (t) => {
        const values = { day: dayText(t, open.day), times: open.times, branch: open.branchName };
        return {
          title: t("hr.openShifts.notices.postedTitle", "An open shift on {day}", values),
          message: t("hr.openShifts.notices.postedMessage", "{branch} has a shift with nobody on it on {day}, {times}. Ask for it from My work.", values),
          actionLabel: t("hr.openShifts.notices.action", "See open shifts"),
        };
      },
    });
  });
}

/** An open shift given: whoever got it hears, and those who asked but did not get it. */
export async function notifyOpenShiftAssigned(notice: { openShiftId: string; assigned: readonly string[]; passedOver: readonly string[] }): Promise<void> {
  await safely("open shift assigned", async () => {
    const open = await openShiftOf(notice.openShiftId);
    if (!open) return;
    const logins = await loginsOf([...notice.assigned, ...notice.passedOver]);
    const send = async (employeeIds: readonly string[], given: boolean) => {
      const recipients = employeeIds.map((employeeId) => logins.get(employeeId)).filter((login): login is NotificationRecipient => Boolean(login));
      if (recipients.length === 0) return;
      await dispatchNotification({
        type: "hr_open_shift_assigned",
        channels: IN_APP_ONLY,
        recipients,
        link: given ? "/my-work?tab=shifts" : "/my-work?tab=open-shifts",
        data: { openShiftId: open._id, given },
        dedupeKey: `hr_open_shift_assigned:${open._id}:${given ? "given" : "not"}:${[...employeeIds].sort().join(",").slice(0, 120)}`,
        render: (t) => {
          const values = { day: dayText(t, open.day), times: open.times, branch: open.branchName };
          return given
            ? {
                title: t("hr.openShifts.notices.givenTitle", "The shift on {day} is yours", values),
                message: t("hr.openShifts.notices.givenMessage", "You have the open shift at {branch} on {day}, {times}. It is on your roster.", values),
                actionLabel: t("hr.openShifts.notices.myShifts", "See my shifts"),
              }
            : {
                title: t("hr.openShifts.notices.notGivenTitle", "The shift on {day} went to someone else", values),
                message: t("hr.openShifts.notices.notGivenMessage", "The open shift at {branch} on {day}, {times}, is taken.", values),
                actionLabel: t("hr.openShifts.notices.action", "See open shifts"),
              };
        },
      });
    };
    await send(notice.assigned, true);
    await send(notice.passedOver, false);
  });
}

/** Availability approved or refused: its person hears. */
export async function notifyAvailabilityDecided(notice: { entryId: string }): Promise<void> {
  await safely("availability decided", async () => {
    const [entry] = await getDb()
      .select({ _id: employeeAvailability._id, employeeId: employeeAvailability.employeeId, status: employeeAvailability.status })
      .from(employeeAvailability)
      .where(eq(employeeAvailability._id, notice.entryId))
      .limit(1);
    if (!entry || entry.status === "pending") return;
    const login = (await loginsOf([entry.employeeId])).get(entry.employeeId);
    if (!login) return;
    const approved = entry.status === "approved";
    await dispatchNotification({
      type: "hr_availability_decided",
      channels: IN_APP_ONLY,
      recipients: [login],
      link: "/my-work?tab=availability",
      data: { entryId: entry._id, status: entry.status },
      dedupeKey: `hr_availability_decided:${entry._id}:${entry.status}`,
      render: (t) => ({
        title: approved
          ? t("hr.availability.notices.approvedTitle", "Your availability is approved")
          : t("hr.availability.notices.rejectedTitle", "Your availability was not approved"),
        message: approved
          ? t("hr.availability.notices.approvedMessage", "Your manager approved when you said you cannot work, or would rather. The roster shows it.")
          : t("hr.availability.notices.rejectedMessage", "Your manager did not approve it. Talk to them, or enter it again."),
        actionLabel: t("hr.availability.notices.action", "See my availability"),
      }),
    });
  });
}
