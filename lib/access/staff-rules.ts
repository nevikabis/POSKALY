import { scopeOf, type LocationScope } from "@/lib/access/scope";

/**
 * Who may hand out what on the staff screens: the rules on top of F1's Owner
 * guards (lib/access/role-guards.ts), pure so tests pin them.
 *
 * The Owner guards say whom a change may touch (never the Owner, never
 * yourself). These say what an actor may give: nothing they do not hold
 * themselves. Without them, anyone with "manage users" could hand a friend
 * the Administrator role, and anyone scoped to one branch could widen a
 * colleague to every branch.
 *
 *  1. A role is assigned only by someone who holds every key it grants.
 *  2. A role's permissions are edited only by someone who holds every key
 *     being added, and never on the role they carry themselves (a slip there
 *     locks them out, and nobody raises their own ceiling).
 *  3. An actor scoped to some branches sees and manages only staff working
 *     inside those branches, and gives them branches and registers from
 *     their own; "every branch" (an empty list) is theirs to give only when
 *     it is theirs.
 *  4. A register PIN is set by its owner from their profile, or for someone
 *     else by an actor who outranks them (holds every key they hold); never
 *     for the Owner, whose PIN would carry every permission to the till.
 *
 * The Owner holds every permission and every branch, so passes 1–4.
 */

export type Decision = { allowed: true } | { allowed: false; reason: string };

const allowed: Decision = { allowed: true };
const refuse = (reason: string): Decision => ({ allowed: false, reason });

export interface StaffActor {
  id: string;
  isOwner: boolean;
  permissions: readonly string[];
  /** The actor's own scope (lib/access/scope.ts `scopeOf`). */
  scope: LocationScope;
  /** Their main role. */
  roleId?: string | null;
  /** Roles review 20: every role they carry, the main one first (absent: the main one alone). */
  roleIds?: readonly string[];
}

/** The actor a route works for, from its session's user. */
export function staffActorOf(user: {
  id: string;
  name?: string | null;
  isOwner: boolean;
  permissions: readonly string[];
  locationIds: readonly string[];
  registerIds: readonly string[];
  roleId?: string | null;
  extraRoles?: ReadonlyArray<{ id: string }> | null;
}): StaffActor & { name: string } {
  const roleIds = [user.roleId, ...(user.extraRoles ?? []).map((role) => role.id)].filter((id): id is string => Boolean(id));
  return {
    id: user.id,
    name: user.name ?? "",
    isOwner: user.isOwner,
    permissions: user.permissions,
    scope: scopeOf(user),
    roleId: user.roleId ?? null,
    roleIds: [...new Set(roleIds)],
  };
}

/**
 * Roles review 20: whether the actor carries this role, as their main role or
 * an extra one. Nobody edits a role they carry (rule 2).
 */
export function carriesRole(actor: Pick<StaffActor, "roleId" | "roleIds">, roleId: string): boolean {
  if (actor.roleId && actor.roleId === roleId) return true;
  return (actor.roleIds ?? []).includes(roleId);
}

/**
 * Roles review 19: the key each staff action takes. `staff.manage_users`
 * used to open all of them; it is retired, and a role holding it reads as
 * holding every one of these (config/permissions.config.ts).
 */
export const STAFF_KEYS = {
  view: "staff.view",
  create: "staff.create",
  edit: "staff.edit",
  suspend: "staff.suspend",
  delete: "staff.delete",
  setPin: "staff.set_pin",
} as const;

/** The fields of a staff edit the suspend key covers; every other field is an edit. */
const SUSPEND_FIELDS = new Set(["status"]);

/**
 * Roles review 19: the keys a staff edit takes, by the fields it changes —
 * `staff.suspend` for the status, `staff.edit` for anything else (name, job
 * title, phone, pay, targets, branches, registers, roles). Refused when the
 * actor lacks one; the Owner holds every key.
 */
export function decideStaffEditKeys(actor: Pick<StaffActor, "isOwner" | "permissions">, fields: readonly string[]): Decision {
  if (actor.isOwner) return allowed;
  const held = new Set(actor.permissions);
  if (fields.some((field) => SUSPEND_FIELDS.has(field)) && !held.has(STAFF_KEYS.suspend)) {
    return refuse("You cannot suspend or reactivate staff");
  }
  if (fields.some((field) => !SUSPEND_FIELDS.has(field)) && !held.has(STAFF_KEYS.edit)) {
    return refuse("You cannot change staff details, roles or branches");
  }
  return allowed;
}

export interface StaffMemberFacts {
  id: string;
  isOwner: boolean;
  locationIds: readonly string[];
  registerIds: readonly string[];
  /** What the member's role grants (resolved), for the PIN rule. */
  permissions?: readonly string[];
}

/** Keys of `wanted` the actor does not hold. */
export function keysBeyond(actor: Pick<StaffActor, "isOwner" | "permissions">, wanted: readonly string[]): string[] {
  if (actor.isOwner) return [];
  const held = new Set(actor.permissions);
  return [...new Set(wanted)].filter((key) => !held.has(key));
}

/** Rule 1: giving someone a role. */
export function decideRoleAssignment(
  actor: Pick<StaffActor, "isOwner" | "permissions">,
  rolePermissions: readonly string[],
): Decision {
  const beyond = keysBeyond(actor, rolePermissions);
  return beyond.length === 0
    ? allowed
    : refuse("You can only give a role whose permissions you hold yourself");
}

/**
 * Rule 1 for several roles at once (roles review 20): the main role and every
 * extra role given, each whole. Holding every key of each is holding every
 * key of their union.
 */
export function decideRolesAssignment(
  actor: Pick<StaffActor, "isOwner" | "permissions">,
  roles: ReadonlyArray<{ permissions: readonly string[] }>,
): Decision {
  for (const role of roles) {
    const decision = decideRoleAssignment(actor, role.permissions);
    if (!decision.allowed) return decision;
  }
  return allowed;
}

/**
 * Rule 2: changing what a role grants. Both ways: a key is added or taken off
 * only by someone who holds it, so nobody strips a role of what they could not
 * give it (the people holding it may outrank the editor). Never on a role the
 * editor carries, main or extra (roles review 20).
 */
export function decideRolePermissionsEdit(
  actor: Pick<StaffActor, "isOwner" | "permissions" | "roleId" | "roleIds">,
  role: { id: string; permissions: readonly string[] },
  nextPermissions: readonly string[],
): Decision {
  if (!actor.isOwner && carriesRole(actor, role.id)) {
    return refuse("You cannot change the permissions of the role you hold");
  }
  const current = new Set(role.permissions);
  const next = new Set(nextPermissions);
  const changed = [
    ...nextPermissions.filter((key) => !current.has(key)),
    ...role.permissions.filter((key) => !next.has(key)),
  ];
  return keysBeyond(actor, changed).length === 0
    ? allowed
    : refuse("You can only grant or take away permissions you hold yourself");
}

/**
 * A role applies at every branch, so it is created, changed or deleted only by
 * someone who works at every branch (as the business's settings are, Q1); a
 * person limited to some branches still assigns roles to their own staff.
 */
export function decideRoleWrite(actor: Pick<StaffActor, "isOwner" | "scope">): Decision {
  if (actor.isOwner || actor.scope.locationIds === null) return allowed;
  return refuse("A role applies at every branch: only someone who works at every branch changes roles");
}

function isSubset(inner: readonly string[], outer: readonly string[]): boolean {
  const set = new Set(outer);
  return inner.every((id) => set.has(id));
}

/** Rule 3: whether the actor may see and manage this member at all. */
export function canManageMember(actor: Pick<StaffActor, "isOwner" | "scope">, member: StaffMemberFacts): boolean {
  if (actor.isOwner || actor.scope.locationIds === null) return true;
  // The Owner and anyone working at every branch outrank a scoped actor.
  if (member.isOwner || member.locationIds.length === 0) return false;
  return isSubset(member.locationIds, actor.scope.locationIds);
}

/** Rule 3: the branches and registers the actor gives a member. */
export function decideScopeAssignment(
  actor: Pick<StaffActor, "isOwner" | "scope">,
  next: { locationIds: readonly string[]; registerIds: readonly string[] },
): Decision {
  if (actor.isOwner) return allowed;
  const { locationIds, registerIds } = actor.scope;
  if (locationIds !== null) {
    if (next.locationIds.length === 0) {
      return refuse("Only someone who works at every branch can give access to every branch");
    }
    if (!isSubset(next.locationIds, locationIds)) {
      return refuse("You can only give access to branches you work at yourself");
    }
  }
  if (registerIds !== null) {
    if (next.registerIds.length === 0) {
      return refuse("Only someone who works at every register can give access to every register");
    }
    if (!isSubset(next.registerIds, registerIds)) {
      return refuse("You can only give access to registers you work at yourself");
    }
  }
  return allowed;
}

/**
 * Giving someone else a new password from their staff page: the way back in
 * for a store with no email, or a person who never reads theirs. Like setting
 * a PIN it hands over a way in, so only to someone whose keys the actor holds.
 */
export function decidePasswordForMember(
  actor: Pick<StaffActor, "id" | "isOwner" | "permissions">,
  member: StaffMemberFacts,
): Decision {
  if (member.id === actor.id) return refuse("Change your own password from your profile");
  if (member.isOwner) return refuse("The owner's password is changed by the owner");
  if (keysBeyond(actor, member.permissions ?? []).length > 0) {
    return refuse("You can only set the password of someone whose permissions you hold yourself");
  }
  return allowed;
}

/** Rule 4: setting or clearing someone else's register PIN from their staff page. */
export function decidePinForMember(
  actor: Pick<StaffActor, "id" | "isOwner" | "permissions">,
  member: StaffMemberFacts,
  action: "set" | "clear",
): Decision {
  if (member.id === actor.id) return refuse("Set your own PIN from your profile");
  if (member.isOwner) return refuse("The owner's PIN is set by the owner");
  // Clearing takes nothing anyone could use; setting hands over a way in.
  if (action === "set" && keysBeyond(actor, member.permissions ?? []).length > 0) {
    return refuse("You can only set the PIN of someone whose permissions you hold yourself");
  }
  return allowed;
}
