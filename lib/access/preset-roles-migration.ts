import { SYSTEM_ROLE_PRESETS, type SystemRolePreset } from "@/config/permissions.config";
import { auditCreate, createSystemAuditContext } from "@/lib/audit";
import { eq } from "drizzle-orm";
import { ensureSystemRoles } from "@/lib/access/system-roles";
import { getDb } from "@/lib/pg/client";
import { roles } from "@/lib/pg/schema";

async function roleBySlug(slug: string): Promise<{ _id: string; isSystem: boolean } | null> {
  const [role] = await getDb()
    .select({ _id: roles._id, isSystem: roles.isSystem })
    .from(roles)
    .where(eq(roles.slug, slug))
    .limit(1);
  return role ?? null;
}

/**
 * Roles review 15: `pnpm db:migrate preset-roles`. The preset roles are
 * written once, at install (lib/access/system-roles.ts, insert-only), so a
 * business made before a preset existed (Supervisor, Read-only, External
 * Accountant) never gets it. This adds every preset role the business lacks,
 * with the permissions it ships with, and touches nothing else: a preset the
 * owner renamed or re-permissioned stays as they left it.
 *
 * A custom role already holding a preset's slug (an owner who made their own
 * "Supervisor") is left alone and reported; the preset is not added beside it.
 * Each role added is written to the Activity log as the system's.
 */

export type PresetRoleOutcome = "present" | "created" | "would_create" | "slug_taken";

export interface PresetRoleMigrationRow {
  slug: string;
  name: string;
  outcome: PresetRoleOutcome;
}

export async function addMissingPresetRoles(options: {
  apply: boolean;
  presets?: readonly SystemRolePreset[];
}): Promise<PresetRoleMigrationRow[]> {
  const rows: PresetRoleMigrationRow[] = [];
  for (const preset of options.presets ?? SYSTEM_ROLE_PRESETS) {
    const existing = await roleBySlug(preset.slug);
    if (existing) {
      rows.push({ slug: preset.slug, name: preset.name, outcome: existing.isSystem ? "present" : "slug_taken" });
      continue;
    }
    if (!options.apply) {
      rows.push({ slug: preset.slug, name: preset.name, outcome: "would_create" });
      continue;
    }
    const { created } = await ensureSystemRoles([preset]);
    if (created.length === 0) {
      // Added meanwhile by someone else (an install, another run): nothing to log.
      rows.push({ slug: preset.slug, name: preset.name, outcome: "present" });
      continue;
    }
    const role = await roleBySlug(preset.slug);
    if (role) {
      await auditCreate(
        createSystemAuditContext(),
        "role",
        String(role._id),
        { name: preset.name, slug: preset.slug, permissions: [...preset.permissions], migration: "preset-roles" },
        preset.name,
      );
    }
    rows.push({ slug: preset.slug, name: preset.name, outcome: "created" });
  }
  return rows;
}
