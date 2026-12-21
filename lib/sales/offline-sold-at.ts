/**
 * When an offline sale (or drawer event) was actually taken.
 *
 * A replayed sale used to be dated at the moment it reached the server: an
 * afternoon outage synced at closing put every sale at closing time, and an
 * outage across midnight put them on the next day's reports. The till sends
 * the time it queued the write as `soldAt`, and the sale's `soldAt` is set
 * from it (main-app's lib/pos/offline-sold-at.ts).
 *
 * Client-supplied, so bounded rather than trusted outright: a sale cannot be
 * from the future beyond ordinary clock skew, and cannot be older than a
 * register could plausibly have held it. Outside the window the arrival time
 * is used. No imports: the service uses it and so can a test.
 */

/** How far ahead of the server's clock a sale time may sit. */
export const OFFLINE_SOLD_AT_MAX_SKEW_MS = 5 * 60 * 1000;
/** How old a queued sale may be before its time is no longer believed. */
export const OFFLINE_SOLD_AT_MAX_AGE_MS = 30 * 24 * 60 * 60 * 1000;

export function resolveOfflineSoldAt(value: unknown, now: Date = new Date()): Date | undefined {
  if (typeof value !== "string" || !value.trim()) return undefined;
  const soldAt = new Date(value);
  const time = soldAt.getTime();
  if (!Number.isFinite(time)) return undefined;
  const delta = now.getTime() - time;
  if (delta < -OFFLINE_SOLD_AT_MAX_SKEW_MS) return undefined;
  if (delta > OFFLINE_SOLD_AT_MAX_AGE_MS) return undefined;
  return soldAt;
}
