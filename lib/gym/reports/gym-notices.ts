import "server-only";

import { sql } from "drizzle-orm";
import { addDays } from "@/lib/dates/business-time";
import { emailRowsHtml } from "@/lib/email/email-layout";
import { dispatchEvent } from "@/lib/notifications/dispatch";
import type { NotificationSettings } from "@/lib/settings/sections/notifications";
import { db } from "@/lib/pg/client";

/**
 * Gym & Club fixes (D20): a gym's two morning digests, one per branch, from Settings → Notifications' digest run
 * (lib/notifications/scheduled-events.ts): "Memberships ending soon" (active memberships that end within the week) and "Members not
 * coming" (active members with a live membership and no visit for `memberAbsentDays`). Only for a gym; each once per branch a day
 * (its dedupe key names the branch and the day).
 */

export interface GymNoticeContext {
  config: NotificationSettings;
  settings: { businessType?: string | null };
  today: string;
  now: Date;
}

type Summary = Record<string, number>;
const DIGEST_ROWS = 50;
/** "This week": today and the six days after it. */
export const ENDING_WINDOW_DAYS = 7;

const on = (config: NotificationSettings, event: "membershipsEnding" | "membersAbsent") => {
  const channels = config.events[event];
  return channels.inApp || channels.email || channels.sms;
};

/** Rows by branch. Pure. */
export function byBranch<T extends { locationId: string }>(rows: readonly T[]): Map<string, T[]> {
  const out = new Map<string, T[]>();
  for (const row of rows) out.set(row.locationId, [...(out.get(row.locationId) ?? []), row]);
  return out;
}

export async function membershipsEndingDigest(ctx: GymNoticeContext): Promise<Summary> {
  const summary: Summary = {};
  if (ctx.settings.businessType !== "gym" || !on(ctx.config, "membershipsEnding")) return summary;
  const last = addDays(ctx.today, ENDING_WINDOW_DAYS - 1);
  const { rows } = await db.execute<{ locationId: string; branch: string | null; customer: string; plan: string; endsOn: string }>(sql`
    select m.location_id as "locationId", l.name as branch, c.name as customer, m.plan_name as plan, m.ends_on::text as "endsOn"
    from memberships m
    join customers c on c.id = m.customer_id
    left join locations l on l.id = m.location_id
    where m.status = 'active' and m.ends_on >= ${ctx.today}::date and m.ends_on <= ${last}::date
    order by m.ends_on, c.name
    limit 2000`);
  for (const [locationId, list] of byBranch(rows)) {
    const branch = list[0]?.branch ?? "";
    const result = await dispatchEvent({
      event: "membershipsEnding",
      locationId,
      link: "/customers/memberships?tab=ending",
      data: { locationId, count: list.length, day: ctx.today },
      dedupeKey: `gym_memberships_ending:${locationId}:${ctx.today}`,
      render: (t) => ({
        title: t("notifications.events.membershipsEnding.title", "Memberships ending this week at {branch}", { branch }),
        message: t("notifications.events.membershipsEnding.message", "{count, plural, one {# membership ends} other {# memberships end}} at {branch} this week: {names}.", {
          count: list.length,
          branch,
          names: list.slice(0, 5).map((row) => row.customer).join(", "),
        }),
        bodyHtml: emailRowsHtml(list.slice(0, DIGEST_ROWS).map((row) => [`${row.customer} · ${row.plan}`, t("notifications.events.membershipsEnding.row", "ends {day}", { day: row.endsOn })] as const)),
        actionLabel: t("notifications.events.membershipsEnding.action", "See ending soon"),
      }),
    });
    summary.membershipsEnding = (summary.membershipsEnding ?? 0) + result.created + result.emails + result.texts;
  }
  return summary;
}

export async function membersAbsentDigest(ctx: GymNoticeContext): Promise<Summary> {
  const summary: Summary = {};
  if (ctx.settings.businessType !== "gym" || !on(ctx.config, "membersAbsent")) return summary;
  const days = ctx.config.memberAbsentDays;
  const cutoff = addDays(ctx.today, -days);
  const { rows } = await db.execute<{ locationId: string; branch: string | null; customer: string; lastVisit: string | null }>(sql`
    select h.location_id as "locationId", l.name as branch, c.name as customer, max(v.checked_in_at)::date::text as "lastVisit"
    from gym_members gm
    join customers c on c.id = gm.customer_id
    join lateral (
      select ms.location_id from memberships ms
      where ms.customer_id = gm.customer_id and ms.status = 'active'
      order by ms.ends_on desc limit 1
    ) h on true
    left join locations l on l.id = h.location_id
    left join gym_visits v on v.customer_id = gm.customer_id
    where gm.status = 'active' and gm.joined_on <= ${cutoff}::date
    group by h.location_id, l.name, c.name, gm.customer_id
    having max(v.checked_in_at) is null or max(v.checked_in_at) < ${cutoff}::date
    order by max(v.checked_in_at) nulls first, c.name
    limit 2000`);
  for (const [locationId, list] of byBranch(rows)) {
    const branch = list[0]?.branch ?? "";
    const result = await dispatchEvent({
      event: "membersAbsent",
      locationId,
      link: "/gym/access/reports",
      data: { locationId, count: list.length, days, day: ctx.today },
      dedupeKey: `gym_members_absent:${locationId}:${ctx.today}`,
      render: (t) => ({
        title: t("notifications.events.membersAbsent.title", "Members not coming at {branch}", { branch }),
        message: t("notifications.events.membersAbsent.message", "{count, plural, one {# member has} other {# members have}} not come for {days} days or more: {names}.", {
          count: list.length,
          days,
          names: list.slice(0, 5).map((row) => row.customer).join(", "),
        }),
        bodyHtml: emailRowsHtml(
          list.slice(0, DIGEST_ROWS).map((row) => [row.customer, row.lastVisit ? t("notifications.events.membersAbsent.row", "last came {day}", { day: row.lastVisit }) : t("notifications.events.membersAbsent.never", "has not come yet")] as const),
        ),
        actionLabel: t("notifications.events.membersAbsent.action", "See attendance"),
      }),
    });
    summary.membersAbsent = (summary.membersAbsent ?? 0) + result.created + result.emails + result.texts;
  }
  return summary;
}
