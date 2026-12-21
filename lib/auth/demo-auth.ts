import { getDemoModeMutationResponse } from "@/lib/demo-mode";
import { PROFILE_DEMO_MODE_MESSAGE } from "@/lib/demo-mode-shared";

/**
 * Better Auth's own endpoints on a demo deployment.
 *
 * The demo logins (config/demo-credentials.ts) are shared by every visitor,
 * so nothing may change the account behind them: its password, email or
 * name, two-factor, or the sessions other visitors hold. Signing in and out,
 * and a sign-in's two-factor step, are what a demo needs; every other POST is
 * refused — an allow-list, so an endpoint a Better Auth upgrade adds is
 * refused until someone decides otherwise. Off a demo, nothing is refused.
 */
export const DEMO_AUTH_POSTS: readonly string[] = [
  "/api/auth/sign-in/email",
  "/api/auth/sign-out",
  "/api/auth/two-factor/verify-totp",
  "/api/auth/two-factor/verify-backup-code",
];

/** The demo's refusal for a POST to Better Auth's `pathname`, or null to let it through. */
export function demoAuthRefusal(pathname: string): Response | null {
  if (DEMO_AUTH_POSTS.includes(pathname)) return null;
  return getDemoModeMutationResponse({ message: PROFILE_DEMO_MODE_MESSAGE });
}
