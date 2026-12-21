import { successResponse } from "@/lib/api/response";
import { ValidationError } from "@/lib/api/errors";
import { withApi } from "@/lib/api/handler";
import { parsePageLimit } from "@/lib/api/list-query";
import {
  computeEtag,
  matchesIfNoneMatch,
  notModifiedResponse,
} from "@/lib/api/etag";
import * as z from "zod";
import { validateBody } from "@/lib/api/validate";
import {
  deleteNotifications,
  listNotifications,
  markAllNotificationsRead,
  notificationCounts,
  updateNotifications,
  type NotificationAction,
  type NotificationTab,
} from "@/lib/notifications/inbox";
import { getNotificationVersion } from "@/lib/notifications/notification-version";
import { isNotificationType } from "@/lib/notifications/notification-types";

const NotificationUpdateSchema = z.object({
  ids: z.array(z.string().max(64)).max(500).optional(),
  markAll: z.boolean().optional(),
  action: z.enum(["read", "unread", "archive", "unarchive"]).optional(),
});

/**
 * GET /api/notifications
 * Get current user's notifications
 *
 * Answers 304 when the caller's `If-None-Match` still matches, which is the
 * common case for the polled surfaces (`hooks/use-live-resource.ts`). Pass
 * `recentUnread=true` for the extra newest-unread list the admin drawer needs
 * to raise a toast while sitting on the archived tab, where the main list
 * cannot contain the arrival.
 */
export const GET = withApi(
  { auth: "user" },
  async ({ request, session }) => {
    const searchParams = request.nextUrl.searchParams;
    const { page, limit, skip } = parsePageLimit(searchParams, {
      defaultLimit: 20,
      maxLimit: 100,
    });
    const unreadOnly = searchParams.get("unread") === "true";
    const includeRecentUnread = searchParams.get("recentUnread") === "true";
    const tabParam = searchParams.get("tab");
    const tab: NotificationTab =
      tabParam === "unread" || tabParam === "archived" ? tabParam : "all";
    // N1: the notifications page filters by event type.
    const typeParam = searchParams.get("type");
    const type = isNotificationType(typeParam) ? typeParam : null;

    // The version is user-wide, so the request's own shape has to be folded in
    // — otherwise switching tab or page would match the previous tag and the
    // client would be told "nothing changed" about a payload it never held.
    //
    // The caller's id goes in for the same reason one step out: two users with
    // an empty inbox reduce to the same numbers, and the client holds its tag
    // in memory across a sign-out that does not remount (`use-live-resource.ts`
    // keys on the url, which does not change). Cheap insurance that "nothing
    // changed" can never mean "nothing changed for somebody else".
    const version = await getNotificationVersion(session.user.id);
    const etag = computeEtag({
      userId: session.user.id,
      ...version,
      tab,
      page,
      limit,
      unreadOnly,
      includeRecentUnread,
      type,
    });

    if (matchesIfNoneMatch(request, etag)) {
      return notModifiedResponse(etag);
    }

    const { notifications, total, counts, recentUnreadNotifications } =
      await listNotifications(session.user.id, {
        tab,
        unreadOnly,
        type,
        skip,
        limit,
        includeRecentUnread,
      });

    const response = successResponse({
      notifications,
      recentUnreadNotifications,
      unreadCount: counts.unread,
      counts,
      pagination: {
        page,
        limit,
        total,
        totalPages: Math.ceil(total / limit),
      },
    });
    response.headers.set("ETag", etag);
    return response;
  },
);

/**
 * PUT /api/notifications
 * Mark notifications as read
 */
export const PUT = withApi(
  { auth: "user" },
  async ({ request, session }) => {
    const { ids, markAll, action } = await validateBody(
      request,
      NotificationUpdateSchema,
    );
    const notificationAction: NotificationAction =
      action === "unread" ||
      action === "archive" ||
      action === "unarchive" ||
      action === "read"
        ? action
        : "read";

    if (markAll) {
      await markAllNotificationsRead(session.user.id);
    } else if (ids && Array.isArray(ids)) {
      await updateNotifications(session.user.id, ids, notificationAction);
    } else {
      throw new ValidationError("Notification ids are required");
    }

    const counts = await notificationCounts(session.user.id);

    return successResponse({ unreadCount: counts.unread, counts });
  },
);

/**
 * DELETE /api/notifications
 * Delete notifications
 */
export const DELETE = withApi(
  // Each account's own inbox: dismissing its notifications stays available on a demo.
  { auth: "user", demo: "allow" },
  async ({ request, session }) => {
    const notificationId = request.nextUrl.searchParams.get("id");
    const deleteAll = request.nextUrl.searchParams.get("all") === "true";

    if (deleteAll) {
      await deleteNotifications(session.user.id, { all: true });
    } else if (notificationId) {
      await deleteNotifications(session.user.id, { id: notificationId });
    }

    const counts = await notificationCounts(session.user.id);

    return successResponse({
      message: "Notifications deleted",
      unreadCount: counts.unread,
      counts,
    });
  },
);
