import "server-only";

import { and, asc, eq, or, sql } from "drizzle-orm";
import { USER_ACCOUNT_STATUS } from "@/config/app.config";
import { OWNER_DEFAULT_ROLE_SLUG } from "@/config/permissions.config";
import { hasPermission, resolvePermissions } from "@/lib/access/permissions";
import { canAccessLocation } from "@/lib/access/scope";
import { userExtraRolesSql, userRoleSql } from "@/lib/access/user-records";
import { AuthorizationError, ValidationError } from "@/lib/api/errors";
import { db } from "@/lib/pg/client";
import { userLocations, users } from "@/lib/pg/schema";
import type { TabActor } from "./restaurant-actor";
import { assertMay, isId, NO_TABS_RIGHT, scopeOfActor, TABS_RIGHT } from "./tab-store";

/**
 * rst-t4 (posmic waiters.ts, CG-35 D-469): a branch's riders. A rider holds `restaurant.deliver` through a role of theirs
 * that is not the Administrator's: the Owner and an Administrator hold every key and are no riders unless another role of
 * theirs makes them one.
 */

export const RIDER_RIGHT = "restaurant.deliver";

export interface Rider {
  id: string;
  name: string;
}

type RoleRow = { permissions?: unknown; slug?: string | null } | null;

function holdsRider(row: { role: RoleRow; extraRoles: RoleRow[] }): boolean {
  const roles = [row.role, ...row.extraRoles].filter((role) => role && role.slug !== OWNER_DEFAULT_ROLE_SLUG);
  return hasPermission(resolvePermissions({ isOwner: false, role: roles[0] ?? null, extraRoles: roles.slice(1) }), RIDER_RIGHT);
}

async function ridersOf(locationId: string, only: string | null): Promise<Rider[]> {
  const rows = await db
    .select({
      id: users.id,
      name: users.name,
      email: users.email,
      role: userRoleSql<RoleRow>(["permissions", "slug"]),
      extraRoles: userExtraRolesSql<RoleRow>(["permissions", "slug"]),
    })
    .from(users)
    .where(
      and(
        eq(users.status, USER_ACCOUNT_STATUS.ACTIVE),
        only ? eq(users.id, only) : undefined,
        or(
          sql`not exists (select 1 from ${userLocations} where ${userLocations.userId} = ${users.id})`,
          sql`exists (select 1 from ${userLocations} where ${userLocations.userId} = ${users.id} and ${userLocations.locationId} = ${locationId})`,
        ),
      ),
    )
    .orderBy(asc(users.name), asc(users.id))
    .limit(500);
  return rows.filter((row) => holdsRider({ role: row.role, extraRoles: row.extraRoles ?? [] })).map((row) => ({ id: row.id, name: row.name || row.email || "" }));
}

/** The riders at a branch, for the board's rider picker (the floor's key, the branch's own). */
export async function listRiders(actor: Pick<TabActor, "operator">, locationId: string): Promise<Rider[]> {
  assertMay(actor, TABS_RIGHT, NO_TABS_RIGHT);
  const branch = String(locationId ?? "").trim().toLowerCase();
  if (!isId(branch)) throw new ValidationError({ locationId: ["Choose the branch"] });
  if (!canAccessLocation(scopeOfActor(actor), branch)) throw new AuthorizationError("You do not work at this branch");
  return ridersOf(branch, null);
}

/** The person, when they are a rider at the branch; null otherwise. */
export async function riderAt(userId: string | null | undefined, locationId: string): Promise<Rider | null> {
  const id = String(userId ?? "").trim().toLowerCase();
  if (!isId(id) || !isId(locationId)) return null;
  return (await ridersOf(locationId, id))[0] ?? null;
}
