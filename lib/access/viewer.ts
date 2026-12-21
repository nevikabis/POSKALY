import "server-only";
import { cache } from "react";
import { headers } from "next/headers";
import { auth, type AuthSession } from "@/lib/auth/auth";

/**
 * The signed-in account as the server components see it: the session, with
 * its permissions already resolved. One read per request (`cache()`), so the
 * layout, the page guard and a page's own checks share a single session
 * lookup. Null when nobody is signed in or the session is not honoured.
 */
export const getViewer = cache(async (): Promise<AuthSession | null> => {
  return auth.api.getSession({ headers: await headers() });
});
