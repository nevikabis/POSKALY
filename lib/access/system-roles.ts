import { and, eq, sql } from "drizzle-orm";
import { expandPermissionKeys, SYSTEM_ROLE_PRESETS, type SystemRolePreset } from "@/config/permissions.config";
import { getDb } from "@/lib/pg/client";
import { roles } from "@/lib/pg/schema";

/** A role row, as the presets read and write it. */
type IRole = typeof roles.$inferSelect;

/**
 * The preset roles every business starts with, created at install and
 * re-asserted by the seed.
 *
 * Insert-only on purpose: a preset's name and permissions are written when
 * the role is first created and never again, so an owner who renamed
 * "Cashier" or took a key off it keeps that edit across upgrades. A new
 * preset added to the catalogue in a later version appears on the next
 * `ensureSystemRoles()` — the install, the seed, or a migration.
 */
export async function ensureSystemRoles(
  presets: readonly SystemRolePreset[] = SYSTEM_ROLE_PRESETS,
): Promise<{ created: string[] }> {
  const created: string[] = [];
  for (const preset of presets) {
    // Inserted only when no role holds the slug: a stored one is never touched.
    const inserted = await getDb()
      .insert(roles)
      .values({ slug: preset.slug, name: preset.name, permissions: [...preset.permissions], isSystem: true })
      .onConflictDoNothing({ target: roles.slug })
      .returning({ _id: roles._id });
    if (inserted.length > 0) created.push(preset.slug);
  }
  return { created };
}

/**
 * The keys a preset grants that its stored role lacks, in the preset's order;
 * `only` (key prefixes such as "gift_cards.") narrows them. Insert-only
 * presets never pick up a key the catalogue gained after the role was made.
 */
export function missingPresetPermissions(
  role: Pick<IRole, "permissions">,
  preset: Pick<SystemRolePreset, "permissions">,
  only: readonly string[] = [],
): string[] {
  // A retired key counts as the keys that replaced it (roles review 19).
  const held = new Set(expandPermissionKeys(role.permissions));
  return preset.permissions.filter((key) => !held.has(key) && (only.length === 0 || only.some((prefix) => key.startsWith(prefix))));
}

export interface SystemRoleSyncRow {
  slug: string;
  name: string;
  missing: string[];
}

/**
 * Gives every stored system role the preset keys it lacks (`only` narrows
 * them), or with `apply: false` only reports them. Adds, never removes. For a
 * database made before 1.0 shipped, while presets still change without a
 * migration: once a release is out, a new preset key reaches installed
 * businesses through scripts/migrations.mjs instead. It also gives back a key
 * an owner took off on purpose, so read the report first.
 */
export async function syncSystemRolePermissions(
  options: { apply: boolean; only?: readonly string[]; presets?: readonly SystemRolePreset[] },
): Promise<SystemRoleSyncRow[]> {
  const rows: SystemRoleSyncRow[] = [];
  for (const preset of options.presets ?? SYSTEM_ROLE_PRESETS) {
    const [role] = await getDb()
      .select({ name: roles.name, permissions: roles.permissions })
      .from(roles)
      .where(and(eq(roles.slug, preset.slug), eq(roles.isSystem, true)))
      .limit(1);
    if (!role) continue;
    const missing = missingPresetPermissions(role, preset, options.only);
    if (missing.length === 0) continue;
    if (options.apply) {
      // $addToSet: the keys it holds stay, each missing one joins the end once.
      await getDb()
        .update(roles)
        .set({
          permissions: sql`(select coalesce(array_agg(key order by ord), '{}') from (select key, min(ord) as ord from unnest(${roles.permissions} || ${sql.param(missing)}::text[]) with ordinality as t(key, ord) group by key) as keys)`,
        })
        .where(and(eq(roles.slug, preset.slug), eq(roles.isSystem, true)));
    }
    rows.push({ slug: preset.slug, name: role.name, missing });
  }
  return rows;
}

/** A system role by its preset slug, or null when the presets were never created. */
export async function findSystemRole(slug: string): Promise<IRole | null> {
  const [role] = await getDb()
    .select()
    .from(roles)
    .where(and(eq(roles.slug, slug), eq(roles.isSystem, true)))
    .limit(1);
  return role ?? null;
}
