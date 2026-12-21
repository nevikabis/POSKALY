/**
 * VAPID credentials stay in the environment. The public half is deliberately
 * available to the browser; the private half is read only while sending.
 */
export function getVapidPublicKey(): string {
  return (process.env.WEB_PUSH_PUBLIC_KEY || process.env.NEXT_PUBLIC_WEB_PUSH_PUBLIC_KEY || "").trim();
}

export function getVapidPrivateKey(): string {
  return (process.env.WEB_PUSH_PRIVATE_KEY || "").trim();
}

export function isWebPushConfigured(): boolean {
  return Boolean(getVapidPublicKey() && getVapidPrivateKey());
}
