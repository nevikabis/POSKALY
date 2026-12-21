import { and, eq, inArray, sql } from "drizzle-orm";
import { db } from "@/lib/pg/client";
import { pushDevices } from "@/lib/pg/schema/identity";

export interface WebPushSubscriptionInput {
  endpoint: string;
  expirationTime?: number | null;
  keys: { p256dh: string; auth: string };
}

export interface RegisterPushDeviceInput {
  userId: string;
  sessionId: string;
  subscription: WebPushSubscriptionInput;
  locale?: string;
  userAgent?: string;
}

/**
 * A browser endpoint is unique. Re-registering refreshes its keys and moves a
 * shared computer's browser from the previous signed-in person to this one.
 */
export async function registerPushDevice(input: RegisterPushDeviceInput): Promise<void> {
  const now = new Date();
  await db
    .insert(pushDevices)
    .values({
      userId: input.userId,
      endpoint: input.subscription.endpoint,
      p256dh: input.subscription.keys.p256dh,
      auth: input.subscription.keys.auth,
      expirationTime: input.subscription.expirationTime ?? null,
      sessionId: input.sessionId,
      locale: input.locale || null,
      userAgent: input.userAgent || null,
      isActive: true,
      lastSeenAt: now,
      failedAt: null,
      failureReason: null,
    })
    .onConflictDoUpdate({
      target: pushDevices.endpoint,
      set: {
        userId: input.userId,
        p256dh: input.subscription.keys.p256dh,
        auth: input.subscription.keys.auth,
        expirationTime: input.subscription.expirationTime ?? null,
        sessionId: input.sessionId,
        locale: input.locale || null,
        userAgent: input.userAgent || null,
        isActive: true,
        lastSeenAt: now,
        failedAt: null,
        failureReason: null,
        updatedAt: now,
      },
    });
}

/** Stop only the current person's named browser; their other devices stay on. */
export async function unregisterPushDevice(userId: string, endpoint: string): Promise<boolean> {
  const result = await db
    .update(pushDevices)
    .set({ isActive: false, failedAt: new Date(), failureReason: "Disabled by user", updatedAt: new Date() })
    .where(and(eq(pushDevices.userId, userId), eq(pushDevices.endpoint, endpoint), eq(pushDevices.isActive, true)))
    .returning({ id: pushDevices._id });
  return result.length > 0;
}

/** Revoking a sign-in must also stop the browser it enrolled. */
export async function deactivatePushDevicesOfSessions(sessionIds: readonly string[]): Promise<void> {
  if (sessionIds.length === 0) return;
  await db
    .update(pushDevices)
    .set({ isActive: false, failedAt: new Date(), failureReason: "Signed out", updatedAt: new Date() })
    .where(and(inArray(pushDevices.sessionId, [...sessionIds]), eq(pushDevices.isActive, true)));
}

export async function pushDeviceCounts(userId: string): Promise<{ active: number; inactive: number }> {
  const [row] = await db
    .select({
      active: sql<number>`count(*) filter (where ${pushDevices.isActive})`,
      inactive: sql<number>`count(*) filter (where not ${pushDevices.isActive})`,
    })
    .from(pushDevices)
    .where(eq(pushDevices.userId, userId));
  return { active: Number(row?.active ?? 0), inactive: Number(row?.inactive ?? 0) };
}
