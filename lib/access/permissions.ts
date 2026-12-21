import { expandPermissionKeys, GRANTABLE_PERMISSIONS } from "@/config/permissions.config";

/**
 * Pure permission arithmetic, shared by the API wrapper, the page guard, the
 * navigation and the role editor. Nothing here reads the database: a session
 * arrives with its permissions already resolved (lib/auth/auth.ts), and these
 * functions only compare.
 */

/** One key, or several: `"sales.view"`, `["sales.view", "reports.sales"]`. */
export type PermissionRequirement = string | readonly string[];

/**
 * The permissions an account holds: every key for the Owner; for everyone
 * else the known keys of their main role and of every extra role (roles
 * review 20), together: holding a key in any of them is holding it. A role
 * the catalogue no longer knows a key of grants nothing for it, a retired key
 * reads as the keys that replaced it (roles review 19), and an account with
 * no role holds nothing.
 */
export function resolvePermissions(user: {
  isOwner?: boolean | null;
  role?: { permissions?: unknown } | null;
  /** Roles review 20: the extra roles, beside the main one. */
  extraRoles?: ReadonlyArray<{ permissions?: unknown } | null | undefined> | null;
}): string[] {
  if (user.isOwner) return [...GRANTABLE_PERMISSIONS];
  const granted = [user.role, ...(user.extraRoles ?? [])].flatMap((role) =>
    Array.isArray(role?.permissions) ? (role.permissions as unknown[]) : [],
  );
  return expandPermissionKeys(granted);
}

/**
 * Whether `granted` satisfies `required`. A `group.*` requirement is met by
 * any granted key of that group — what a nav entry for a whole area asks.
 * Several keys: any of them by default, all with `mode: "all"`.
 */
export function hasPermission(
  granted: readonly string[],
  required: PermissionRequirement,
  mode: "any" | "all" = "any",
): boolean {
  const keys = typeof required === "string" ? [required] : required;
  if (keys.length === 0) return true;
  const holds = (key: string) =>
    key.endsWith(".*")
      ? granted.some((entry) => entry.startsWith(key.slice(0, -1)))
      : granted.includes(key);
  return mode === "all" ? keys.every(holds) : keys.some(holds);
}
