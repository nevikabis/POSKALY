import "server-only";

import type { NextRequest } from "next/server";
import { scopeOf, type LocationScope } from "@/lib/access/scope";
import { createAuditContext, type AuditContext } from "@/lib/audit";
import type { ApiSession } from "@/lib/api/handler";

/**
 * Who works an HR file (docs/HRM_PLAN.md §4.2): their keys, their branches and
 * the activity log's context. A branch-bound person sees and changes only the
 * files of people who work at one of their branches.
 */
export interface HrActor {
  id: string;
  name: string;
  isOwner: boolean;
  permissions: readonly string[];
  locationIds: readonly string[];
  registerIds: readonly string[];
  roleId?: string | null;
  extraRoles?: ReadonlyArray<{ id: string }> | null;
  scope: LocationScope;
  audit: AuditContext;
}

/** The actor of an HR route, from its request and session. */
export function hrActorOf(request: NextRequest, session: ApiSession): HrActor {
  const user = session.user;
  return {
    id: user.id,
    name: user.name || user.email,
    isOwner: user.isOwner === true,
    permissions: user.permissions,
    locationIds: user.locationIds,
    registerIds: user.registerIds,
    roleId: user.roleId,
    extraRoles: user.extraRoles,
    scope: scopeOf({ isOwner: user.isOwner === true, locationIds: user.locationIds, registerIds: user.registerIds }),
    audit: createAuditContext(request, session),
  };
}

/** Whether the actor holds a key (the Owner holds every key). */
export function hrCan(actor: Pick<HrActor, "isOwner" | "permissions">, key: string): boolean {
  return actor.isOwner || actor.permissions.includes(key);
}
