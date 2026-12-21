import "server-only";
import { isValidId } from "@/lib/ids";
import { hiddenRolePermissionsForShop } from "@/lib/access/hotel-role-scope";

import { and, asc, desc, eq, isNull, ne, sql } from "drizzle-orm";
import { ALL_PERMISSIONS, expandPermissionKeys, GRANTABLE_PERMISSIONS, PERMISSION_GROUPS, SYSTEM_ROLE_PRESETS, type SystemRolePreset } from "@/config/permissions.config";
import { HOTEL_TYPE_FEATURE } from "@/lib/access/hotel-permission-scope";
import { hasFeature } from "@/lib/business-type";
import { AuthorizationError, NotFoundError } from "@/lib/api/errors";
import { decideRolePermissionsEdit, decideRoleWrite, keysBeyond, type StaffActor } from "@/lib/access/staff-rules";
import { missingPresetPermissions } from "@/lib/access/system-roles";
import { byBytes } from "@/lib/access/pg-helpers";
import { getDb } from "@/lib/pg/client";
import { roles } from "@/lib/pg/schema";

/** The role fields the notices read, as the table holds them. */
type IRole = {
  _id: string;
  name: string;
  slug: string;
  isSystem: boolean;
  permissions: string[];
  dismissedPresetKeys?: string[] | null;
  catalogueKeys?: string[] | null;
  updatedAt?: Date | null;
};

/**
 * Roles review 3: permissions a role has not picked up after an upgrade.
 *
 * Presets are insert-only (lib/access/system-roles.ts), so a key the catalogue
 * gains later never reaches a stored "Cashier". The roles page lists, per
 * preset, the keys its preset grants that it lacks; the owner adds them (an
 * ordinary role save, with its rules and Activity log entry) or dismisses
 * them, and a dismissed key is not offered again. A custom role is told which
 * keys arrived since it was last saved, for information.
 */

export interface RoleUpgradeNotice {
  roleId: string;
  name: string;
  slug: string;
  isSystem: boolean;
  /** The role's version, for an "add these" save (G2). */
  updatedAt: string | null;
  /** The role's keys now, so "add these" sends them with the new ones. */
  permissions: string[];
  /** A preset: the preset keys it lacks and nobody dismissed. A custom role: the catalogue keys added since it was saved. */
  keys: string[];
  /** Of `keys`, those the viewer does not hold, so cannot add (staff-rules rule 2). */
  beyond: string[];
  /** Why the viewer may not change this role at all, or null. */
  refusal: "branch_limited" | "own_role" | null;
}

type NoticeFacts = Pick<IRole, "permissions" | "dismissedPresetKeys" | "catalogueKeys">;

/** The preset keys still to offer a stored preset: missing, and not dismissed. */
export function presetKeysToOffer(role: NoticeFacts, preset: Pick<SystemRolePreset, "permissions">): string[] {
  const dismissed = new Set(role.dismissedPresetKeys ?? []);
  return missingPresetPermissions(role, preset).filter((key) => !dismissed.has(key));
}

/**
 * Catalogue keys a custom role neither holds nor knew of when it was last
 * saved. A role saved before the catalogue was stamped knows of none: nothing.
 */
export function keysAddedSinceSaved(role: NoticeFacts, catalogue: readonly string[] = GRANTABLE_PERMISSIONS): string[] {
  if (!role.catalogueKeys) return [];
  const known = new Set(role.catalogueKeys);
  // A retired key counts as the keys that replaced it (roles review 19).
  const held = new Set(expandPermissionKeys(role.permissions));
  return catalogue.filter((key) => !known.has(key) && !held.has(key));
}

/** The notice for one role, or null when there is nothing to say. */
export function upgradeNoticeKeys(
  role: NoticeFacts & Pick<IRole, "slug" | "isSystem">,
  presets: readonly SystemRolePreset[] = SYSTEM_ROLE_PRESETS,
): string[] {
  if (role.isSystem) {
    const preset = presets.find((entry) => entry.slug === role.slug);
    return preset ? presetKeysToOffer(role, preset) : [];
  }
  return keysAddedSinceSaved(role);
}

/**
 * Records the catalogue a role was saved against, without moving its version
 * (`updatedAt`), so an editor open beside it is not told it changed. Called
 * after every create and save of a role.
 */
export async function stampRoleCatalogue(roleId: string): Promise<void> {
  if (!isValidId(roleId)) return;
  await getDb()
    .update(roles)
    .set({ catalogueKeys: [...ALL_PERMISSIONS], updatedAt: sql`${roles.updatedAt}` })
    .where(eq(roles._id, roleId));
}

type NoticeDoc = IRole;

const NOTICE_COLUMNS = {
  _id: roles._id,
  name: roles.name,
  slug: roles.slug,
  isSystem: roles.isSystem,
  permissions: roles.permissions,
  dismissedPresetKeys: roles.dismissedPresetKeys,
  catalogueKeys: roles.catalogueKeys,
  updatedAt: roles.updatedAt,
};

/**
 * The permission groups that are one business type's own work, with the business-type feature that brings them. A business
 * without it is not asked to add them in "New permissions to review" (a salon was offered the catering and hotel keys).
 */
export const TYPE_OWNED_PERMISSIONS: ReadonlyArray<{ feature: string; groups: readonly string[] }> = [
  { feature: HOTEL_TYPE_FEATURE, groups: ["hotel"] },
  { feature: "catering.events", groups: ["catering"] },
  { feature: "restaurant", groups: ["restaurant"] },
  { feature: "clinic.records", groups: ["clinic"] },
  { feature: "gym.members", groups: ["gym"] },
  { feature: "laundry.garments", groups: ["laundry"] },
];

/** The keys of `TYPE_OWNED_PERMISSIONS` whose feature is off for the business. Pure. */
export function typeOwnedHiddenPermissions(isOn: (feature: string) => boolean): ReadonlySet<string> {
  const hidden = new Set<string>();
  for (const owned of TYPE_OWNED_PERMISSIONS) {
    if (isOn(owned.feature)) continue;
    for (const group of PERMISSION_GROUPS) if (owned.groups.includes(group.key)) for (const key of group.permissions) hidden.add(key);
  }
  return hidden;
}

/**
 * The keys "New permissions to review" does not offer: a hotel's by what it has on now (hotel-role-scope.ts); any other
 * business's, another type's own keys whose feature it lacks (`typeOwnedHiddenPermissions`). A dismiss still records only
 * offered keys.
 */
async function hiddenNoticeKeys(): Promise<ReadonlySet<string>> {
  if (await hasFeature(HOTEL_TYPE_FEATURE)) return new Set(await hiddenRolePermissionsForShop());
  const on = new Map<string, boolean>();
  for (const owned of TYPE_OWNED_PERMISSIONS) on.set(owned.feature, await hasFeature(owned.feature));
  return typeOwnedHiddenPermissions((feature) => on.get(feature) ?? true);
}

/**
 * Every role with something to say, presets first. A custom role made before
 * the catalogue was stamped is stamped with today's now: from here on it is
 * told of what a later version adds.
 */
export async function listRoleUpgradeNotices(actor: StaffActor): Promise<RoleUpgradeNotice[]> {
  await getDb()
    .update(roles)
    .set({ catalogueKeys: [...ALL_PERMISSIONS], updatedAt: sql`${roles.updatedAt}` })
    .where(and(ne(roles.isSystem, true), isNull(roles.catalogueKeys)));
  // Posmic D-845: a hotel is not asked to add another business's keys, nor those of what it has not switched on; any other
  // business is not asked to add another type's own keys whose feature it lacks.
  const hiddenKeys = await hiddenNoticeKeys();
  const rows: NoticeDoc[] = await getDb().select(NOTICE_COLUMNS).from(roles).orderBy(desc(roles.isSystem), asc(byBytes(roles.name)));
  return rows.flatMap((role) => {
    const keys = upgradeNoticeKeys(role).filter((key) => !hiddenKeys.has(key));
    if (keys.length === 0) return [];
    return [
      {
        roleId: role._id,
        name: role.name,
        slug: role.slug,
        isSystem: role.isSystem === true,
        updatedAt: role.updatedAt ? new Date(role.updatedAt).toISOString() : null,
        permissions: expandPermissionKeys(role.permissions),
        keys,
        beyond: keysBeyond(actor, keys),
        refusal: !decideRoleWrite(actor).allowed
          ? "branch_limited"
          : !decideRolePermissionsEdit(actor, { id: role._id, permissions: [] }, []).allowed
            ? "own_role"
            : null,
      },
    ];
  });
}

/**
 * Hides a role's notice for the keys it lists now: a preset remembers them as
 * dismissed (a later new key brings the notice back), a custom role is
 * stamped as saved against today's catalogue. The rules of editing the role
 * apply (only someone who works at every branch; never their own role), and
 * only keys the notice offers are recorded.
 */
export async function dismissRoleUpgradeNotice(
  actor: StaffActor,
  roleId: string,
  keys: readonly string[],
): Promise<{ id: string; name: string; isSystem: boolean; dismissed: string[] }> {
  const roleWrite = decideRoleWrite(actor);
  if (!roleWrite.allowed) throw new AuthorizationError(roleWrite.reason);
  if (!isValidId(roleId)) throw new NotFoundError("Role not found");
  const [role] = await getDb().select(NOTICE_COLUMNS).from(roles).where(eq(roles._id, roleId)).limit(1);
  if (!role) throw new NotFoundError("Role not found");
  // No key changes hands: this only refuses the role the actor carries.
  const ownRole = decideRolePermissionsEdit(actor, { id: roleId, permissions: [] }, []);
  if (!ownRole.allowed) throw new AuthorizationError(ownRole.reason);
  const offered = new Set(upgradeNoticeKeys(role));
  const dismissed = [...new Set(keys)].filter((key) => offered.has(key));
  if (dismissed.length > 0) {
    await getDb()
      .update(roles)
      .set(
        role.isSystem
          ? {
              // $addToSet: the keys already there stay where they are, new ones join the end.
              dismissedPresetKeys: sql`(select coalesce(array_agg(key order by ord), '{}') from (select key, min(ord) as ord from unnest(coalesce(${roles.dismissedPresetKeys}, '{}') || ${sql.param(dismissed)}::text[]) with ordinality as t(key, ord) group by key) as keys)`,
              updatedAt: sql`${roles.updatedAt}`,
            }
          : { catalogueKeys: [...ALL_PERMISSIONS], updatedAt: sql`${roles.updatedAt}` },
      )
      .where(eq(roles._id, roleId));
  }
  return { id: roleId, name: role.name, isSystem: role.isSystem === true, dismissed };
}
