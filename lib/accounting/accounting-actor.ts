import type { NextRequest } from "next/server";
import { AuthorizationError } from "@/lib/api/errors";
import { hasPermission } from "@/lib/access/permissions";
import { scopeOf, type LocationScope } from "@/lib/access/scope";
import { createAuditContext, type AuditContext } from "@/lib/audit";

/**
 * Who is asking, as the accounting services need it: the branches they may
 * see (journal lines of other branches, and business-wide lines with no
 * branch, stay out of a scoped viewer's figures), what they hold, and the
 * audit context their changes are logged under. Built from the session by
 * the route or the page, never from a request body.
 */

interface SessionUserLike {
  id: string;
  name?: string | null;
  email?: string;
  isOwner?: boolean | null;
  permissions: readonly string[];
  locationIds?: readonly string[];
  registerIds?: readonly string[];
}

export interface AccountingViewer {
  userId: string;
  name: string;
  scope: LocationScope;
  permissions: readonly string[];
}

export interface AccountingActor extends AccountingViewer {
  audit: AuditContext;
}

export function accountingViewerOf(user: SessionUserLike): AccountingViewer {
  return {
    userId: user.id,
    name: user.name?.trim() || user.email || "",
    scope: scopeOf({
      isOwner: user.isOwner === true,
      locationIds: user.locationIds ?? [],
      registerIds: user.registerIds ?? [],
    }),
    permissions: user.permissions,
  };
}

export function accountingActorOf(request: NextRequest, session: { user: SessionUserLike }): AccountingActor {
  return { ...accountingViewerOf(session.user), audit: createAuditContext(request, session) };
}

export function canPostJournals(viewer: Pick<AccountingViewer, "permissions">): boolean {
  return hasPermission(viewer.permissions, "accounting.journal");
}

export function canManageAccounts(viewer: Pick<AccountingViewer, "permissions" | "scope">): boolean {
  return hasPermission(viewer.permissions, "accounting.manage_accounts") && seesWholeBusiness(viewer);
}

export function canClosePeriods(viewer: Pick<AccountingViewer, "permissions" | "scope">): boolean {
  return hasPermission(viewer.permissions, "accounting.close_period") && seesWholeBusiness(viewer);
}

/** Not limited to some branches: the books' business-wide figures and settings are theirs. */
export function seesWholeBusiness(viewer: Pick<AccountingViewer, "scope">): boolean {
  return viewer.scope.locationIds === null;
}

/**
 * Closing a period and changing the chart act on every branch's books, so an
 * account limited to some branches is refused (403) whatever it holds.
 */
export function assertWholeBusiness(viewer: Pick<AccountingViewer, "scope">, what: string): void {
  if (!seesWholeBusiness(viewer)) {
    throw new AuthorizationError(`An account limited to some branches cannot ${what}: it changes every branch's books`);
  }
}
