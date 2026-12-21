import "server-only";
import { headers } from "next/headers";
import { redirect } from "next/navigation";
import { appConfig } from "@/config/app.config";
import { auth } from "@/lib/auth/auth";
import { sanitizeReturnPath } from "@/lib/auth/return-path";
import { localeHref } from "@/lib/i18n/locale-routing";
import { homePathFor } from "@/lib/navigation/nav-features";

type SearchParams = Record<string, string | string[] | undefined>;

/** The props Next hands a page under app/[locale]/(auth). */
export interface GuestPageProps {
  params: Promise<{ locale: string }>;
  searchParams: Promise<SearchParams>;
}

/**
 * Where a signed-in account goes from the sign-in flow: back to the page it
 * asked to return to, when that is a path on this app, or else its home: the
 * dashboard, the till for a role set to open there (cashier dashboard audit
 * G10), or the first page of its menu for a role without the dashboard.
 * The guest pages that turn a signed-in visitor away ask here too, so the same
 * person is never sent to two different places.
 */
export async function getPostLoginDestination({
  locale,
  returnTo,
  home,
}: {
  locale: string;
  /** The raw `redirect` / `callbackUrl` value — checked here, never trusted. */
  returnTo?: string | null;
  /** The account's home (`homePathFor`); the dashboard when left out. */
  home?: string;
}): Promise<string> {
  const returnPath = sanitizeReturnPath(returnTo);
  return localeHref(locale, returnPath ?? home ?? appConfig.urls.home);
}

/** A query param's first value, as `URLSearchParams.get` reads it. */
function firstValue(value: string | string[] | undefined) {
  return Array.isArray(value) ? value[0] : value;
}

/**
 * Sign-in and forgot password are for guests. A signed-in visitor who opens
 * one — Back after signing in, a bookmark, an old link — is sent on before any
 * HTML: a check in the browser would flash the form first and hydrate against
 * a session the server never drew.
 *
 * Reset password stays open: a reset link can belong to another account.
 *
 * A two-factor sign-in has no session until its code is checked (the
 * two-factor plugin deletes the one the password step made), so the code
 * screen on /login is never cut short — tests/post-login-destination.test.ts
 * holds that against the real plugin.
 */
export async function redirectSignedInVisitor({
  params,
  searchParams,
}: GuestPageProps): Promise<void> {
  const session = await auth.api.getSession({ headers: await headers() });
  if (!session) return;

  const [{ locale }, query] = await Promise.all([params, searchParams]);
  redirect(
    await getPostLoginDestination({
      locale,
      // Read as the sign-in form reads it: `redirect` first, then the
      // app-wide `callbackUrl`.
      returnTo: firstValue(query.redirect) || firstValue(query.callbackUrl),
      home: await homePathFor(session.user),
    }),
  );
}
