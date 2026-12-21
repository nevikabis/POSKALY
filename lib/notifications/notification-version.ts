import { count, eq, max } from "drizzle-orm";
import { db } from "@/lib/pg/client";
import { notifications } from "@/lib/pg/schema/identity";

/**
 * A cheap "has anything changed for this user" pair, for the conditional
 * requests of the notification lists (the web's GET /api/notifications and
 * the mobile API's GET /notifications).
 *
 * One indexed read (`(user_id, updated_at desc)`), against the five a full
 * snapshot costs. Every mutation moves one of them: a create bumps both, a
 * read/archive bumps `updatedAt` — Drizzle stamps it on every update — and a
 * delete drops the count. The rendered fields (title, message, link, data) are
 * write-once at creation, so nothing a list shows can change without one of
 * these moving.
 */
export async function getNotificationVersion(userId: string) {
  const [row] = await db
    .select({ total: count(), newest: max(notifications.updatedAt) })
    .from(notifications)
    .where(eq(notifications.userId, userId));

  return {
    total: row?.total ?? 0,
    updatedAt: row?.newest?.getTime() ?? 0,
  };
}
