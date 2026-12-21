import "server-only";

import { and, desc, eq, inArray, sql, type SQL } from "drizzle-orm";
import { invalidValueError } from "@/lib/api/errors";
import { isValidId } from "@/lib/ids";
import type { NotificationType } from "@/lib/notifications/notification-types";
import { db } from "@/lib/pg/client";
import { notifications } from "@/lib/pg/schema/identity";

/**
 * A person's own notification inbox (GET/PUT/DELETE /api/notifications).
 * Every query carries their user id, so one account never reads, marks or
 * deletes another's rows.
 */

export type NotificationTab = "all" | "unread" | "archived";
export type NotificationAction = "read" | "unread" | "archive" | "unarchive";

/** A notification as the inbox hands it out: the stored row, without the fields it never had. */
export interface InboxNotification {
  _id: string;
  userId: string;
  type: NotificationType;
  title: string;
  message: string;
  /** App-relative (`/purchasing/orders/…`) or absolute; the drawer adds the locale. */
  link?: string;
  data?: Record<string, unknown>;
  dedupeKey?: string;
  isRead: boolean;
  isArchived: boolean;
  createdAt: Date;
  updatedAt: Date;
}

export interface NotificationCounts {
  all: number;
  unread: number;
  archived: number;
}

function getTabQuery(tab: NotificationTab, userId: string): SQL {
  const mine = eq(notifications.userId, userId);
  if (tab === "archived") return and(mine, eq(notifications.isArchived, true))!;
  if (tab === "unread") return and(mine, eq(notifications.isArchived, false), eq(notifications.isRead, false))!;
  return and(mine, eq(notifications.isArchived, false))!;
}

/** A row as MongoDB handed it out: a field never set is absent, not null. */
const toInbox = (rows: Array<typeof notifications.$inferSelect>): InboxNotification[] =>
  rows.map(({ link, data, dedupeKey, ...row }) => ({
    ...row,
    ...(link !== null ? { link } : {}),
    ...(data !== null ? { data } : {}),
    ...(dedupeKey !== null ? { dedupeKey } : {}),
  }));

/**
 * What a malformed id answered when MongoDB cast it: a 400 naming `_id`. A
 * text id matches nothing instead, so it is refused here.
 */
function assertIds(ids: readonly string[]): void {
  if (ids.some((id) => !isValidId(id))) throw invalidValueError("_id");
}

const countWhere = (condition: SQL) => sql<number>`count(*) filter (where ${condition})`.mapWith(Number);

/** The three tabs' counts, in one read. */
export async function notificationCounts(userId: string): Promise<NotificationCounts> {
  const [row] = await db
    .select({
      all: countWhere(eq(notifications.isArchived, false)),
      unread: countWhere(and(eq(notifications.isArchived, false), eq(notifications.isRead, false))!),
      archived: countWhere(eq(notifications.isArchived, true)),
    })
    .from(notifications)
    .where(eq(notifications.userId, userId));

  return { all: row?.all ?? 0, unread: row?.unread ?? 0, archived: row?.archived ?? 0 };
}

/**
 * One page of a tab (newest first), its total, the counts per tab and, when
 * asked for, the five newest unread wherever the page is (the admin drawer
 * raises a toast from them while it sits on the archived tab).
 */
export async function listNotifications(
  userId: string,
  options: {
    tab: NotificationTab;
    unreadOnly: boolean;
    type: NotificationType | null;
    skip: number;
    limit: number;
    includeRecentUnread: boolean;
  },
): Promise<{
  notifications: InboxNotification[];
  total: number;
  counts: NotificationCounts;
  recentUnreadNotifications: InboxNotification[];
}> {
  const tabQuery = options.unreadOnly
    ? getTabQuery("unread", userId)
    : getTabQuery(options.tab, userId);
  const query = options.type ? and(tabQuery, eq(notifications.type, options.type))! : tabQuery;
  // Newest first; the id breaks a tie, as several rows can share a millisecond.
  const newestFirst = [desc(notifications.createdAt), desc(notifications._id)];

  const [rows, total, counts, recentUnread] = await Promise.all([
    db.select().from(notifications).where(query).orderBy(...newestFirst).offset(options.skip).limit(options.limit),
    db.$count(notifications, query),
    notificationCounts(userId),
    options.includeRecentUnread
      ? db
          .select()
          .from(notifications)
          .where(getTabQuery("unread", userId))
          .orderBy(...newestFirst)
          .limit(5)
      : Promise.resolve([]),
  ]);

  return {
    notifications: toInbox(rows),
    total,
    counts,
    recentUnreadNotifications: toInbox(recentUnread),
  };
}

const updateByAction: Record<NotificationAction, Partial<typeof notifications.$inferInsert>> = {
  read: { isRead: true },
  unread: { isRead: false },
  archive: { isArchived: true, isRead: true },
  unarchive: { isArchived: false },
};

/** Every unread notification in the inbox (not the archived ones) marked read. */
export async function markAllNotificationsRead(userId: string): Promise<void> {
  await db
    .update(notifications)
    .set({ isRead: true })
    .where(getTabQuery("unread", userId));
}

/** The named notifications, those that are the person's, read, unread, archived or back from the archive. */
export async function updateNotifications(userId: string, ids: string[], action: NotificationAction): Promise<void> {
  assertIds(ids);
  if (ids.length === 0) return;
  await db
    .update(notifications)
    .set(updateByAction[action])
    .where(and(inArray(notifications._id, ids), eq(notifications.userId, userId)));
}

/** One of the person's notifications gone, or with `all` every one of them. */
export async function deleteNotifications(userId: string, target: { all: true } | { id: string }): Promise<void> {
  if ("all" in target) {
    await db.delete(notifications).where(eq(notifications.userId, userId));
  } else {
    assertIds([target.id]);
    await db
      .delete(notifications)
      .where(and(eq(notifications._id, target.id), eq(notifications.userId, userId)));
  }
}
