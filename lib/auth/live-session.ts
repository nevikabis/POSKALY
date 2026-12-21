import { and, eq } from "drizzle-orm";
import { isValidId } from "@/lib/ids";
import {
  signInExtensionOf,
  userBranchRolesSql,
  userExtraRoleIdsSql,
  userExtraRolesSql,
  userLocationIdsSql,
  userRegisterIdsSql,
  userRoleSql,
} from "@/lib/access/user-records";
import { getDb } from "@/lib/pg/client";
import { authSessions, users } from "@/lib/pg/schema";

type LiveRole = {
  _id?: string;
  name?: string;
  slug?: string;
  permissions?: unknown;
  homePage?: unknown;
  dashboardFocus?: unknown;
  signInHours?: unknown;
  requireTwoFactor?: unknown;
  signInByRoster?: unknown;
  signInRosterMarginMinutes?: unknown;
};

/**
 * The user fields the session read re-checks on every request, plus the
 * session row's audience as `sessionClient` (lib/auth/session-audience.ts)
 * and the user's role as `role`, read from the rows rather than the cookie.
 */
export interface LiveSessionUser {
  _id: string;
  name?: string;
  email?: string;
  image?: string | null;
  roleId?: string | null;
  isOwner?: boolean;
  status?: string;
  twoFactorEnabled?: boolean;
  locationIds?: string[];
  registerIds?: string[];
  // G6 (branch scope audit): the till role per branch, read with the rest.
  branchRoles?: Array<{ locationId: string; roleId: string }>;
  // Roles review 20: the roles carried beside the main one.
  extraRoleIds?: string[];
  // Roles review 12 + 14: the access end date and a manager's extension of the hours.
  accessEndsAt?: Date | null;
  signInExtension?: { until: Date; grantedById: string; grantedByName: string; grantedAt: Date } | null;
  createdAt?: Date;
  // homePage: where the role lands after signing in (cashier dashboard audit G10).
  // signInHours / requireTwoFactor: the role's sign-in limits (roles review 12 + 13).
  role?: LiveRole | null;
  // Roles review 20: their keys join the main role's; their sign-in rules apply too.
  extraRoles?: LiveRole[];
  sessionClient?: unknown;
}

/** The user's columns the read takes, its lists and roles included. */
function liveUserColumns() {
  return {
    _id: users.id,
    name: users.name,
    email: users.email,
    image: users.image,
    roleId: users.roleId,
    isOwner: users.isOwner,
    status: users.status,
    twoFactorEnabled: users.twoFactorEnabled,
    locationIds: userLocationIdsSql(),
    registerIds: userRegisterIdsSql(),
    branchRoles: userBranchRolesSql(),
    extraRoleIds: userExtraRoleIdsSql(),
    accessEndsAt: users.accessEndsAt,
    signInExtensionUntil: users.signInExtensionUntil,
    signInExtensionGrantedById: users.signInExtensionGrantedById,
    signInExtensionGrantedByName: users.signInExtensionGrantedByName,
    signInExtensionGrantedAt: users.signInExtensionGrantedAt,
    createdAt: users.createdAt,
    role: userRoleSql<LiveRole>(["_id", "name", "slug", "permissions", "homePage", "dashboardFocus", "signInHours", "requireTwoFactor", "signInByRoster", "signInRosterMarginMinutes"]),
    extraRoles: userExtraRolesSql<LiveRole>(["_id", "name", "slug", "permissions", "signInHours", "requireTwoFactor", "signInByRoster", "signInRosterMarginMinutes"]),
  };
}

type LiveRow = { [K in keyof ReturnType<typeof liveUserColumns>]: unknown } & {
  signInExtensionUntil: Date | null;
  signInExtensionGrantedById: string | null;
  signInExtensionGrantedByName: string | null;
  signInExtensionGrantedAt: Date | null;
};

function toLiveUser(row: LiveRow & { sessionClient?: unknown }): LiveSessionUser {
  const {
    signInExtensionUntil,
    signInExtensionGrantedById,
    signInExtensionGrantedByName,
    signInExtensionGrantedAt,
    ...rest
  } = row;
  return {
    ...(rest as unknown as LiveSessionUser),
    signInExtension: signInExtensionOf({
      signInExtensionUntil,
      signInExtensionGrantedById,
      signInExtensionGrantedByName,
      signInExtensionGrantedAt,
    }),
  };
}

/**
 * The user behind a session, with their role, read in the same round trip
 * that proves the session row still exists. Null means the session must not
 * be honoured: revoked, signed out elsewhere, or its user gone.
 *
 * Better Auth answers from the signed `session_data` cookie for up to its
 * cache window (five minutes here) without looking at the database, so a
 * deleted session kept working until that cookie expired — after a password
 * reset, a password change, or "Sign out other devices". Starting from the
 * session row closes that window at no extra cost: this read replaced a lookup
 * of the user alone.
 *
 * The same read carries the role, so a permission change reaches every open
 * session on its next request, and the session's audience (`sessionClient`),
 * so checking where a session may be used costs nothing either.
 */
export async function readLiveSessionUser(session: { userId: string; sessionId: string }): Promise<LiveSessionUser | null> {
  if (!isValidId(session.userId)) return null;

  // Sessions get 24-hex ids (lib/auth/auth.ts `generateId`); one
  // that is not keeps the user-only check rather than signing its holder out.
  if (!isValidId(session.sessionId)) {
    const [user] = await getDb().select(liveUserColumns()).from(users).where(eq(users.id, session.userId)).limit(1);
    return user ? toLiveUser(user as LiveRow) : null;
  }

  const [user] = await getDb()
    .select({ ...liveUserColumns(), sessionClient: authSessions.client })
    .from(authSessions)
    .innerJoin(users, eq(users.id, authSessions.userId))
    .where(and(eq(authSessions.id, session.sessionId), eq(authSessions.userId, session.userId)))
    .limit(1);
  return user ? toLiveUser(user as LiveRow & { sessionClient?: unknown }) : null;
}
