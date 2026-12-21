import "server-only";

import { cookies, headers } from "next/headers";
import { redirect } from "next/navigation";
import { canAccessLocation, scopeOf, type ScopedUser } from "@/lib/access/scope";
import { WORKING_BRANCH_COOKIE } from "@/lib/access/working-branch-cookie";
import { REQUEST_PATH_HEADER } from "@/lib/auth/return-path";

/**
 * G7 (branch scope audit): the working branch a list opens at. Someone who
 * works at two branches no longer gets both mixed in every list: they pick
 * one in the header, and each list page opened without a `?location=` is
 * sent to the same page at that branch. The list's own branch filter still
 * picks another; "All my branches" in the header clears it.
 *
 * Only a default: the branch must be one the person works at (a cookie
 * naming any other is ignored), and the lists apply their scope as before.
 */

type UserLike = { isOwner?: boolean | null; locationIds?: readonly string[] | null; registerIds?: readonly string[] | null };

const OBJECT_ID = /^[0-9a-f]{24}$/i;

function scopeOfUser(user: UserLike) {
  const scoped: ScopedUser = { isOwner: user.isOwner === true, locationIds: user.locationIds ?? [], registerIds: user.registerIds ?? [] };
  return scopeOf(scoped);
}

/** The working branch, when one is picked and the person works there; null for every branch. */
export async function workingBranchOf(user: UserLike): Promise<string | null> {
  const value = (await cookies()).get(WORKING_BRANCH_COOKIE)?.value ?? "";
  if (!OBJECT_ID.test(value)) return null;
  return canAccessLocation(scopeOfUser(user), value) ? value : null;
}

/**
 * On a list page opened without a branch, the same page at the working
 * branch. Call it before reading the query; it returns when there is nothing
 * to do (a branch is in the URL, none is picked) and redirects otherwise.
 */
export async function openAtWorkingBranch(
  searchParams: Record<string, string | string[] | undefined>,
  user: UserLike,
  /** The page's branch filter in the URL: `location` on the lists, `locationId` on Till reports. */
  param = "location",
): Promise<void> {
  if (searchParams[param] !== undefined) return;
  const branch = await workingBranchOf(user);
  if (!branch) return;
  const requested = (await headers()).get(REQUEST_PATH_HEADER);
  if (!requested || !requested.startsWith("/") || requested.startsWith("//")) return;
  const url = new URL(requested, "http://posify.local");
  if (url.searchParams.has(param)) return;
  // A client navigation's flight marker is the router's, not the page's.
  url.searchParams.delete("_rsc");
  url.searchParams.set(param, branch);
  redirect(`${url.pathname}?${url.searchParams.toString()}`);
}
