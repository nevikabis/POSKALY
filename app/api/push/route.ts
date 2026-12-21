import * as z from "zod";
import { withApi } from "@/lib/api/handler";
import { successResponse } from "@/lib/api/response";
import { ValidationError } from "@/lib/api/errors";
import { validateBody } from "@/lib/api/validate";
import { isKnownPushEndpoint } from "@/lib/notifications/push-endpoint";
import { getWebPushStatus } from "@/lib/notifications/push-notifications";
import { pushDeviceCounts, registerPushDevice, unregisterPushDevice } from "@/lib/notifications/push-devices";

const SubscriptionSchema = z.object({
  endpoint: z.string().trim().min(1).max(4096),
  expirationTime: z.number().int().nonnegative().nullable().optional(),
  keys: z.object({ p256dh: z.string().trim().min(1).max(512), auth: z.string().trim().min(1).max(512) }),
});
const RegisterPushSchema = z.object({ subscription: SubscriptionSchema, locale: z.string().trim().min(2).max(20).optional() });
const UnregisterPushSchema = z.object({ endpoint: z.string().trim().min(1).max(4096) });

function checkedSubscription(subscription: z.infer<typeof SubscriptionSchema>) {
  if (!isKnownPushEndpoint(subscription.endpoint)) {
    throw new ValidationError("Push subscription is not from a browser push service.");
  }
  return subscription;
}

/** The signed-in staff member sees only their own browser registrations. */
export const GET = withApi({ auth: "user", rateLimit: { action: "push:status", preset: "moderate" } }, async ({ session }) => {
  const counts = await pushDeviceCounts(session.user.id);
  return successResponse({ ...getWebPushStatus(), activeDevices: counts.active, inactiveDevices: counts.inactive });
});

/** Register or refresh this browser's PushSubscription. */
export const POST = withApi(
  {
    auth: "user",
    demo: "block-mutations",
    rateLimit: { action: "push:register", preset: "moderate" },
    idempotency: { routeId: "push.register", required: true },
    requestScope: false,
  },
  async ({ request, session }) => {
    const status = getWebPushStatus();
    if (!status.configured) throw new ValidationError("Browser push is not configured on this server.");
    const { subscription, locale } = await validateBody(request, RegisterPushSchema);
    await registerPushDevice({
      userId: session.user.id,
      sessionId: session.session.id,
      subscription: checkedSubscription(subscription),
      locale,
      userAgent: request.headers.get("user-agent") || undefined,
    });
    const counts = await pushDeviceCounts(session.user.id);
    return successResponse({ ...status, activeDevices: counts.active, inactiveDevices: counts.inactive });
  },
);

/** Retire the caller's named browser, never their other devices. */
export const DELETE = withApi(
  {
    auth: "user",
    demo: "block-mutations",
    rateLimit: { action: "push:unregister", preset: "moderate" },
    idempotency: { routeId: "push.unregister", required: true },
    requestScope: false,
  },
  async ({ request, session }) => {
    const { endpoint } = await validateBody(request, UnregisterPushSchema);
    if (!isKnownPushEndpoint(endpoint)) throw new ValidationError("Push subscription is not from a browser push service.");
    await unregisterPushDevice(session.user.id, endpoint);
    const counts = await pushDeviceCounts(session.user.id);
    return successResponse({ ...getWebPushStatus(), activeDevices: counts.active, inactiveDevices: counts.inactive });
  },
);
