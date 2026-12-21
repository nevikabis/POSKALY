import "server-only";
import { hasFeature } from "@/lib/business-type";
import { getSettingsLean } from "@/lib/settings/settings-store";
import { normalizeInventorySettings } from "@/lib/settings/sections/inventory";
import { headers } from "next/headers";
import { redirect } from "next/navigation";
import { hasPermission, type PermissionRequirement } from "@/lib/access/permissions";
import { getViewer } from "@/lib/access/viewer";
import type { AuthSession } from "@/lib/auth/auth";
import { buildLoginUrl, returnPathFromHeaders } from "@/lib/auth/return-path";
import { localeHref } from "@/lib/i18n/locale-routing";

/**
 * The guards every page under `app/[locale]/(app)` goes through.
 *
 * `requireSession` sends a signed-out visitor to the sign-in page with the
 * page they asked for as the return target. `requirePermission` additionally
 * sends a signed-in account that lacks the key to /forbidden — not to the
 * sign-in page, which would send them straight back here: a loop.
 *
 * The layout calls `requireSession` and each page calls `requirePermission`
 * with its own key; `getViewer` is memoised per request, so that is one
 * session read, not two.
 */
export async function requireSession(locale: string): Promise<AuthSession> {
  const session = await getViewer();
  // Roles review 13: a role that requires two-step verification, not set up
  // yet: nothing else opens until it is (lib/auth/two-factor-policy.ts).
  if (session?.user.twoFactorSetupRequired) redirect(await localeHref(locale, "/setup-two-factor"));
  if (session) return session;
  const requestHeaders = await headers();
  redirect(
    await localeHref(
      locale,
      buildLoginUrl(locale, returnPathFromHeaders(requestHeaders) ?? "/dashboard"),
    ),
  );
}

/**
 * A page about the signed-in account itself (its profile, its inbox): every
 * account opens it, whatever its role holds. A custom role without
 * `dashboard.view` still changes its own password and reads its own
 * notifications. Only the pages `tests/app-pages-guarded.test.ts` lists may
 * use it; every other page names its key.
 */
export async function requireOwnAccount(locale: string): Promise<AuthSession> {
  return requireSession(locale);
}

export async function requirePermission(
  locale: string,
  permission: PermissionRequirement,
  mode: "any" | "all" = "any",
): Promise<AuthSession> {
  const session = await requireSession(locale);
  if (!hasPermission(session.user.permissions, permission, mode)) {
    redirect(await localeHref(locale, "/forbidden"));
  }
  return session;
}

export async function requireInventorySwitch(locale: string, feature: "rfid" | "serial" | "collection" | "model" | "spec" | "warrantyClaims") {
  const enabled = feature === "warrantyClaims"
    ? normalizeInventorySettings((await getSettingsLean()).inventory).warrantyClaims
    : await hasFeature(feature);
  if (!enabled) redirect(await localeHref(locale, "/unavailable?cause=settings"));
}
