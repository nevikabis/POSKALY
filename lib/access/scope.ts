import { AuthorizationError } from "@/lib/api/errors";

/**
 * Branch and register scope: which locations and registers an account may
 * work at (`User.locationIds`, `User.registerIds`).
 *
 * Scope narrows what a permission already grants; it never grants. An empty
 * list means every location (or register): the common case for a manager,
 * and what a business with one branch never has to think about. The Owner
 * is never scoped.
 *
 * Every repository that lists or writes location-bound records takes the
 * scope as a required argument (`locationFilter`), so a query cannot forget
 * it — the "branch leak" the plan warns about.
 */

export interface ScopedUser {
  isOwner: boolean;
  locationIds: readonly string[];
  registerIds: readonly string[];
}

export interface LocationScope {
  /** Null: every location. Otherwise the ids the account may work at. */
  locationIds: readonly string[] | null;
  /** Null: every register. Otherwise the ids the account may work at. */
  registerIds: readonly string[] | null;
}

/** The scope a session's user works within. */
export function scopeOf(user: ScopedUser): LocationScope {
  if (user.isOwner) return { locationIds: null, registerIds: null };
  return {
    locationIds: user.locationIds.length > 0 ? user.locationIds : null,
    registerIds: user.registerIds.length > 0 ? user.registerIds : null,
  };
}

export function canAccessLocation(scope: LocationScope, locationId: string): boolean {
  return scope.locationIds === null || scope.locationIds.includes(String(locationId));
}

export function canAccessRegister(scope: LocationScope, registerId: string): boolean {
  return scope.registerIds === null || scope.registerIds.includes(String(registerId));
}

/** Refuses a location outside the scope, as a 403. */
export function assertLocationAccess(scope: LocationScope, locationId: string): void {
  if (!canAccessLocation(scope, locationId)) {
    throw new AuthorizationError("You do not have access to this location");
  }
}

/** Refuses a register outside the scope, as a 403. */
export function assertRegisterAccess(scope: LocationScope, registerId: string): void {
  if (!canAccessRegister(scope, registerId)) {
    throw new AuthorizationError("You do not have access to this register");
  }
}

/**
 * The business's settings — the settings document, the tax rates and groups,
 * the till's quick keys — apply at every branch, so only an account that works
 * at every branch changes them; one limited to some branches reads them (Q1:
 * Settings → Accounting first, then the owner's decision for the rest). A
 * branch's registers are its own and stay with the branch.
 */
export function mayChangeBusinessSettings(user: ScopedUser): boolean {
  return spansEveryBranch(scopeOf(user));
}

/** The scope covers every branch (no branch list): what changing something the business shares asks for. */
export function spansEveryBranch(scope: LocationScope): boolean {
  return scope.locationIds === null;
}

/** Refuses a change to the business's settings from an account limited to some branches, as a 403. */
export function assertMayChangeBusinessSettings(user: ScopedUser): void {
  if (!mayChangeBusinessSettings(user)) {
    throw new AuthorizationError(
      "An account limited to some branches cannot change the business's settings: they apply at every branch",
    );
  }
}

/**
 * The ids an account may pick from, given the ones that exist: the
 * intersection, in the existing list's order, so a picker never offers a
 * branch the account cannot use.
 */
export function visibleLocationIds(
  scope: LocationScope,
  existing: readonly string[],
): string[] {
  if (scope.locationIds === null) return [...existing];
  const allowed = new Set(scope.locationIds);
  return existing.filter((id) => allowed.has(id));
}
