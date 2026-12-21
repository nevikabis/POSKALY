import { arrayContains, eq, sql } from "drizzle-orm";
import { RETIRED_PERMISSIONS } from "@/config/permissions.config";
import { audit, createSystemAuditContext } from "@/lib/audit";
import { getDb } from "@/lib/pg/client";
import { roles } from "@/lib/pg/schema";

/**
 * Roles review 19: `pnpm db:migrate staff-permission-split`
 * (scripts/migrate-staff-permission-split.mjs).
 *
 * "Manage staff" (`staff.manage_users`) was one key for seeing, adding,
 * editing, suspending and removing staff and setting their PINs. It is now
 * six. This gives every role holding the old key all six and takes the old
 * key off, so nobody gains or loses anything: the app already reads the old
 * key as the six (config/permissions.config.ts `expandPermissionKeys`), and
 * this makes the stored roles say so. Each role changed is written to the
 * Activity log. Safe to run again: a second run finds nothing.
 *
 * Written without moving the role's version (`updatedAt`): what its holders
 * may do is unchanged, so a permission draft open on the roles page stays
 * valid.
 */

export const RETIRED_STAFF_KEY = "staff.manage_users";
export const STAFF_SPLIT_KEYS: readonly string[] = RETIRED_PERMISSIONS[RETIRED_STAFF_KEY] ?? [];

export interface StaffSplitRow {
  id: string;
  name: string;
  slug: string;
  /** The new keys it gains (those it already held are not repeated). */
  added: string[];
}

export async function splitStaffPermission(options: { apply: boolean }): Promise<StaffSplitRow[]> {
  const found = await getDb()
    .select({ _id: roles._id, name: roles.name, slug: roles.slug, permissions: roles.permissions })
    .from(roles)
    .where(arrayContains(roles.permissions, [RETIRED_STAFF_KEY]));
  const rows: StaffSplitRow[] = [];
  for (const role of found) {
    const held = new Set(role.permissions ?? []);
    const added = STAFF_SPLIT_KEYS.filter((key) => !held.has(key));
    rows.push({ id: role._id, name: role.name, slug: role.slug, added });
    if (!options.apply) continue;
    // The six join the end once each ($addToSet), and the retired key goes ($pull),
    // without moving the role's version.
    await getDb()
      .update(roles)
      .set({
        permissions: sql`array_remove((select coalesce(array_agg(key order by ord), '{}') from (select key, min(ord) as ord from unnest(${roles.permissions} || ${sql.param([...STAFF_SPLIT_KEYS])}::text[]) with ordinality as t(key, ord) group by key) as keys), ${RETIRED_STAFF_KEY}::text)`,
        updatedAt: sql`${roles.updatedAt}`,
      })
      .where(eq(roles._id, role._id));
    await audit(createSystemAuditContext(), {
      action: "PERMISSION_CHANGE",
      resource: "role",
      resourceId: String(role._id),
      resourceName: role.name,
      changes: {
        before: { permissions: [...(role.permissions ?? [])] },
        after: { permissions: [...(role.permissions ?? []).filter((key) => key !== RETIRED_STAFF_KEY), ...added] },
        summary: `Upgrade: "Manage staff" (${RETIRED_STAFF_KEY}) split into ${STAFF_SPLIT_KEYS.join(", ")}; nothing its holders may do changed`,
      },
      metadata: { migration: "staff-permission-split" },
    });
  }
  return rows;
}
