import type { NextRequest } from "next/server";
import { scopeOf, type LocationScope } from "@/lib/access/scope";
import { createAuditContext, type AuditContext } from "@/lib/audit";

/**
 * Who is asking, as every purchasing service needs to know it: the branches
 * they may work at (a required argument of every list and write, BRIEF §6),
 * what they hold, and the audit context their changes are logged under.
 * Built from the session by the route or the page, never from a request body.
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

export interface PurchasingViewer {
  userId: string;
  name: string;
  scope: LocationScope;
  permissions: readonly string[];
}

export interface PurchasingActor extends PurchasingViewer {
  audit: AuditContext;
}

export function purchasingViewerOf(user: SessionUserLike): PurchasingViewer {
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

export function purchasingActorOf(request: NextRequest, session: { user: SessionUserLike }): PurchasingActor {
  return {
    ...purchasingViewerOf(session.user),
    audit: createAuditContext(request, session),
  };
}

/** The caller's key on a create, made theirs: two users' keys never collide. */
export function requestKeyOf(userId: string, key: string | null | undefined): string | undefined {
  const trimmed = key?.trim();
  return trimmed ? `${userId}:${trimmed}`.slice(0, 200) : undefined;
}
