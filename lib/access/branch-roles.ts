/**
 * G6 (branch scope audit, 2026-10-18): a different till role per branch.
 *
 * A staff member has one main role. At a branch named in `User.branchRoles`
 * their rights at the till (every `pos.*` key) come from that branch's role
 * instead; every other right (back office, reports, settings) stays the main
 * role's, and their branch scope still decides where they work at all.
 * "Manager at Main, cashier at the mall" is a main role of Manager and a
 * mall till role of Cashier.
 *
 * With extra roles (roles review 20, lib/access/multi-role.ts) "the main
 * role's" rights below are those of every role the person carries together.
 * A branch till role still replaces all their till keys at its branch, extra
 * roles' included, and its till limits are the ones that apply there: the
 * owner set it for that branch on purpose, so nothing carried elsewhere
 * widens or narrows it.
 *
 * Only the till: a permission check elsewhere has no branch to ask about,
 * and a role per branch for everything would need one on every check.
 * The Owner is never overridden.
 *
 * Client-safe: the staff page and the till read the same rule.
 */

export const TILL_PERMISSION_PREFIX = "pos.";

export const isTillPermission = (key: string) => key.startsWith(TILL_PERMISSION_PREFIX);

/** The till rights a role carries: its `pos.*` keys. */
export function tillPermissionsOf(permissions: readonly string[]): string[] {
  return permissions.filter(isTillPermission);
}

/**
 * The rights someone has at a branch: the main role's, with the till ones
 * swapped for the branch role's when the branch has one (`branchTill`
 * null: no override there).
 */
export function permissionsAtBranch(main: readonly string[], branchTill: readonly string[] | null | undefined): string[] {
  if (!branchTill) return [...main];
  return [...main.filter((key) => !isTillPermission(key)), ...tillPermissionsOf(branchTill)];
}

export type Decision = { allowed: true } | { allowed: false; reason: string };

/**
 * Whether `actor` may give `member` this set of branch till roles.
 *
 * - Never to the Owner (always every right) or to oneself.
 * - Only at branches the member works at (no scope: any) and the actor too.
 * - Only roles whose till rights the actor holds themselves: nobody hands
 *   out a till right they do not have (the same rule as the main role).
 * - One role per branch.
 */
export function decideBranchRoles(
  actor: { id: string; isOwner: boolean; permissions: readonly string[]; scope: { locationIds: readonly string[] | null } },
  member: { id: string; isOwner: boolean; locationIds: readonly string[] },
  entries: ReadonlyArray<{ locationId: string; rolePermissions: readonly string[] }>,
): Decision {
  if (member.isOwner) return { allowed: false, reason: "The Owner works with every right at every branch" };
  if (member.id === actor.id) return { allowed: false, reason: "You cannot change your own till roles" };
  const seen = new Set<string>();
  for (const entry of entries) {
    if (seen.has(entry.locationId)) return { allowed: false, reason: "One till role per branch" };
    seen.add(entry.locationId);
    if (member.locationIds.length > 0 && !member.locationIds.includes(entry.locationId)) {
      return { allowed: false, reason: "They do not work at that branch: give them the branch first" };
    }
    if (actor.scope.locationIds !== null && !actor.scope.locationIds.includes(entry.locationId)) {
      return { allowed: false, reason: "You can only set till roles at branches you work at yourself" };
    }
    if (!actor.isOwner) {
      const beyond = tillPermissionsOf(entry.rolePermissions).filter((key) => !actor.permissions.includes(key));
      if (beyond.length > 0) return { allowed: false, reason: "That role has till rights you do not hold yourself" };
    }
  }
  return { allowed: true };
}
