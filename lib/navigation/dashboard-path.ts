import { splitLocalePath } from "@/lib/i18n/locale-prefix";

/**
 * The pages that are not the dashboard: sign-in and its friends, and the
 * installer. Everything else under `app/[locale]` is the back office, where
 * the viewer's own preferences (right-to-left, contrast) apply.
 */
const OUTSIDE_DASHBOARD = new Set([
  "login",
  "forgot-password",
  "reset-password",
  "2fa",
  "install",
]);

/**
 * Whether a path — prefixed with its language or not — is a dashboard page
 * rather than an auth or installer page.
 */
export function isDashboardPath(pathname: string | null | undefined): boolean {
  if (!pathname) return false;
  const path = pathname.split(/[?#]/)[0];
  const first = splitLocalePath(path).rest.split("/")[1] ?? "";
  return !OUTSIDE_DASHBOARD.has(first);
}
