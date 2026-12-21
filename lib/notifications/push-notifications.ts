import * as webpush from "web-push";
import { and, eq } from "drizzle-orm";
import { withLocalePrefix } from "@/lib/notifications/notification-link";
import { db } from "@/lib/pg/client";
import { pushDevices } from "@/lib/pg/schema/identity";
import { isKnownPushEndpoint } from "@/lib/notifications/push-endpoint";
import { getVapidPrivateKey, getVapidPublicKey, isWebPushConfigured } from "@/lib/notifications/web-push-keys";

export interface BrowserPushPayload {
  title: string;
  body: string;
  url?: string;
  icon?: string;
  badge?: string;
  tag?: string;
  type?: string;
  notificationId?: string;
}

let vapidInitialized = false;

function normalizeVapidSubject(value: string | undefined): string {
  const subject = value?.trim() || "";
  if (subject.startsWith("mailto:") || subject.startsWith("https://")) return subject;
  if (subject.includes("@")) return `mailto:${subject}`;
  return "mailto:admin@example.com";
}

export function getWebPushStatus(): { configured: boolean; publicKey: string | null } {
  const publicKey = getVapidPublicKey();
  return { configured: isWebPushConfigured(), publicKey: publicKey || null };
}

function configureWebPush(): boolean {
  const publicKey = getVapidPublicKey();
  const privateKey = getVapidPrivateKey();
  if (!publicKey || !privateKey) return false;
  if (!vapidInitialized) {
    webpush.setVapidDetails(normalizeVapidSubject(process.env.WEB_PUSH_SUBJECT || process.env.NEXT_PUBLIC_APP_URL), publicKey, privateKey);
    vapidInitialized = true;
  }
  return true;
}

function failureMessage(error: unknown): string {
  return error instanceof Error && error.message ? error.message.slice(0, 500) : "Push delivery failed";
}

function statusCodeOf(error: unknown): number | undefined {
  if (!error || typeof error !== "object" || !("statusCode" in error)) return undefined;
  const status = (error as { statusCode?: unknown }).statusCode;
  return typeof status === "number" ? status : undefined;
}

/**
 * Sends to the active browsers of one staff account. No configured VAPID key
 * is a harmless no-op, preserving the application's pre-push behaviour.
 */
export async function sendPushToUser(userId: string, payload: BrowserPushPayload): Promise<{ sent: number; failed: number; skipped: boolean }> {
  const devices = await db
    .select({ id: pushDevices._id, endpoint: pushDevices.endpoint, p256dh: pushDevices.p256dh, auth: pushDevices.auth, expirationTime: pushDevices.expirationTime, locale: pushDevices.locale })
    .from(pushDevices)
    .where(and(eq(pushDevices.userId, userId), eq(pushDevices.isActive, true)));
  if (devices.length === 0) return { sent: 0, failed: 0, skipped: false };
  if (!configureWebPush()) return { sent: 0, failed: 0, skipped: true };

  let sent = 0;
  let failed = 0;
  await Promise.all(
    devices.map(async (device) => {
      if (!isKnownPushEndpoint(device.endpoint) || !device.p256dh || !device.auth) {
        failed += 1;
        await db
          .update(pushDevices)
          .set({ isActive: false, failedAt: new Date(), failureReason: "Invalid push subscription", updatedAt: new Date() })
          .where(eq(pushDevices._id, device.id));
        return;
      }
      try {
        await webpush.sendNotification(
          { endpoint: device.endpoint, expirationTime: device.expirationTime ?? undefined, keys: { p256dh: device.p256dh, auth: device.auth } },
          JSON.stringify({ ...payload, url: withLocalePrefix(payload.url, device.locale ?? undefined) }),
          { TTL: 60 * 60 * 24, urgency: "normal", timeout: 10_000 },
        );
        sent += 1;
      } catch (error) {
        failed += 1;
        const message = failureMessage(error);
        await db
          .update(pushDevices)
          .set({
            ...(statusCodeOf(error) === 404 || statusCodeOf(error) === 410 ? { isActive: false } : {}),
            failedAt: new Date(),
            failureReason: message,
            updatedAt: new Date(),
          })
          .where(eq(pushDevices._id, device.id));
      }
    }),
  );
  return { sent, failed, skipped: false };
}
