/**
 * How recent a sign-in has to be. Better Auth's own "fresh session" window
 * (`session.freshAge` in lib/auth/auth.ts, which guards its /delete-user) is
 * this same ten minutes.
 */
export const RECENT_SIGN_IN_MS = 10 * 60 * 1000;

export const RECENT_SIGN_IN_MESSAGE =
  "For your account's safety, sign out and sign in again, then make this change within ten minutes.";

/** Whether `signedInAt` is within the last ten minutes. No time is no proof. */
export function isRecentSignIn(
  signedInAt: Date | string | undefined | null,
  now: number = Date.now(),
): boolean {
  const at = new Date(signedInAt ?? Number.NaN).getTime();
  return Number.isFinite(at) && now - at <= RECENT_SIGN_IN_MS;
}
