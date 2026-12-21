import "server-only";

import { and, eq, gt, isNull, lte, ne, not, or } from "drizzle-orm";
import { ACCESS_END_WARNING_DAYS } from "@/lib/auth/access-gates";
import { recordAccessEnded, signInTimeZone } from "@/lib/auth/access-gates-server";
import { dispatchNotification, staffRecipients, type NotificationRecipient } from "@/lib/notifications/dispatch";
import { sameInstant } from "@/lib/access/pg-helpers";
import { userLocationIdsSql } from "@/lib/access/user-records";
import { getDb } from "@/lib/pg/client";
import { users } from "@/lib/pg/schema";

/**
 * The staff-access job (cron `staff-access`, hourly), for roles review 14:
 *
 * - **Ending soon.** Someone whose access ends within
 *   `ACCESS_END_WARNING_DAYS`: the people who manage them (hold
 *   `staff.suspend` and work at every branch they do) are told once per
 *   end date, in the app and by email, so the date can be extended in time.
 * - **Ended.** An end date that has passed is written to the Activity log
 *   once and every session of theirs ends — also when they never came back
 *   to trigger it themselves (the session read does the same on their next
 *   request, lib/auth/auth.ts).
 *
 * Both are claimed on the user row first (`accessEndWarnedFor`,
 * `accessEndLoggedFor`), so a retried run or two schedulers send each once.
 */

export interface StaffAccessJobResult {
  warned: number;
  notices: number;
  ended: number;
}

type EndingRow = {
  _id: string;
  name: string;
  email: string;
  locationIds?: string[];
  accessEndsAt: Date;
};

/** Whether a recipient manages a member: the Owner and everyone at every branch do; others only inside their branches. */
export function managesMember(recipient: NotificationRecipient, member: { id: string; locationIds: readonly string[] }): boolean {
  if (recipient.userId === member.id) return false;
  if (!recipient.branches) return true;
  if (member.locationIds.length === 0) return false;
  return member.locationIds.every((id) => recipient.branches!.includes(id));
}

async function warnEndingSoon(now: Date): Promise<{ warned: number; notices: number }> {
  const horizon = new Date(now.getTime() + ACCESS_END_WARNING_DAYS * 24 * 60 * 60 * 1000);
  const rows = (await getDb()
    .select({
      _id: users.id,
      name: users.name,
      email: users.email,
      locationIds: userLocationIdsSql(),
      accessEndsAt: users.accessEndsAt,
      accessEndWarnedFor: users.accessEndWarnedFor,
    })
    .from(users)
    .where(and(gt(users.accessEndsAt, now), lte(users.accessEndsAt, horizon), ne(users.isOwner, true)))) as Array<
    EndingRow & { accessEndWarnedFor?: Date | null }
  >;
  const due = rows.filter((row) => row.accessEndWarnedFor?.getTime() !== row.accessEndsAt.getTime());
  if (due.length === 0) return { warned: 0, notices: 0 };

  const managers = await staffRecipients({ permission: "staff.suspend" });
  let warned = 0;
  let notices = 0;
  for (const row of due) {
    // Claimed first: whoever wins sends it, once per end date.
    const claim = await getDb()
      .update(users)
      .set({ accessEndWarnedFor: row.accessEndsAt })
      .where(
        and(
          eq(users.id, row._id),
          sameInstant(users.accessEndsAt, row.accessEndsAt),
          or(isNull(users.accessEndWarnedFor), not(sameInstant(users.accessEndWarnedFor, row.accessEndsAt))),
        ),
      )
      .returning({ _id: users.id });
    if (claim.length === 0) continue;
    warned += 1;
    const member = { id: row._id, locationIds: row.locationIds ?? [] };
    const recipients = managers.filter((recipient) => managesMember(recipient, member));
    const name = row.name || row.email;
    // On the clock their end date was set on: their branch's, or the business's.
    const timeZone = await signInTimeZone(member.locationIds);
    const result = await dispatchNotification({
      type: "system",
      channels: { inApp: true, email: true },
      recipients,
      link: `/staff/${member.id}`,
      dedupeKey: `staff_access_ending:${member.id}:${row.accessEndsAt.toISOString()}`,
      data: { userId: member.id, accessEndsAt: row.accessEndsAt.toISOString() },
      render: (t) => {
        const when = new Intl.DateTimeFormat(t.locale, { dateStyle: "medium", timeStyle: "short", timeZone }).format(row.accessEndsAt);
        return {
          title: t("notifications.staffAccessEnding.title", "Access ends soon: {name}", { name }),
          message: t(
            "notifications.staffAccessEnding.message",
            "{name}'s access ends on {when}. After that they cannot sign in. Extend or remove the end date on their staff page if they still need it.",
            { name, when },
          ),
          actionLabel: t("notifications.staffAccessEnding.action", "Open their staff page"),
        };
      },
    });
    notices += result.created + result.emails;
  }
  return { warned, notices };
}

async function endPassed(now: Date): Promise<number> {
  const rows = await getDb()
    .select({ _id: users.id, accessEndsAt: users.accessEndsAt, accessEndLoggedFor: users.accessEndLoggedFor })
    .from(users)
    .where(and(lte(users.accessEndsAt, now), ne(users.isOwner, true)));
  let ended = 0;
  for (const row of rows) {
    if (!row.accessEndsAt) continue;
    if (row.accessEndLoggedFor?.getTime() === row.accessEndsAt.getTime()) continue;
    if (await recordAccessEnded(row._id, row.accessEndsAt)) ended += 1;
  }
  return ended;
}

export async function runStaffAccessJob(now = new Date()): Promise<StaffAccessJobResult> {
  const { warned, notices } = await warnEndingSoon(now);
  const ended = await endPassed(now);
  return { warned, notices, ended };
}
