import "server-only";

import { listRoles } from "@/lib/access/roles";
import { effectiveTillLimits, normalizeRoleLimits } from "@/lib/access/role-limits";
import type { RoleComparison } from "@/lib/access/role-compare";
import { signInTimeZone } from "@/lib/auth/access-gates-server";
import { normalizeSignInHours } from "@/lib/auth/sign-in-hours";
import { normalizePosSettings } from "@/lib/settings/sections/pos";
import { getDb } from "@/lib/pg/client";
import { roles } from "@/lib/pg/schema";
import { getSettingsLean } from "@/lib/settings/settings-store";

/**
 * Roles review 18: every role (or the ones asked for, in that order) with
 * what it grants, how many hold it, and its till limits and sign-in rules,
 * for Staff → Roles → Compare and its files. Read-only.
 */
export async function loadRoleComparison(ids?: readonly string[]): Promise<RoleComparison> {
  const [rows, extras, settings, timeZone] = await Promise.all([
    listRoles(),
    getDb()
      .select({ _id: roles._id, limits: roles.limits, signInHours: roles.signInHours, requireTwoFactor: roles.requireTwoFactor })
      .from(roles),
    getSettingsLean(),
    signInTimeZone(),
  ]);
  const extraOf = new Map(extras.map((doc) => [doc._id, doc]));
  const defaults = { discountCapPercent: normalizePosSettings(settings.pos).discountCapPercent };
  const wanted = ids?.length ? ids.filter((id) => rows.some((row) => row.id === id)) : null;
  const picked = wanted ? wanted.map((id) => rows.find((row) => row.id === id)!) : rows;
  return {
    roles: picked.map((row) => {
      const extra = extraOf.get(row.id);
      return {
        id: row.id,
        name: row.name,
        slug: row.slug,
        isSystem: row.isSystem,
        archived: row.archived,
        users: row.users,
        permissions: row.permissions,
        homePage: row.homePage,
        dashboardFocus: row.dashboardFocus,
        limits: effectiveTillLimits(normalizeRoleLimits(extra?.limits), defaults),
        requireTwoFactor: extra?.requireTwoFactor === true,
        signInHours: normalizeSignInHours(extra?.signInHours),
      };
    }),
    currency: settings.general?.defaultCurrency || "USD",
    timeZone,
  };
}
