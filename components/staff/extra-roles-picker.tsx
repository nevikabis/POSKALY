"use client";

import { Checkbox } from "@/components/ui/checkbox";
import { Label } from "@/components/ui/label";
import { MAX_EXTRA_ROLES } from "@/lib/access/multi-role";
import { roleDisplayName } from "@/lib/access/role-presets";
import type { RoleRow } from "@/lib/access/roles";

type Translate = (key: string, fallback: string, values?: Record<string, string | number>) => string;

/**
 * Roles review 20: the roles someone carries beside their main role. Their
 * keys are added to the main role's; the main role alone decides the home
 * page and the dashboard; sign-in hours and two-step follow the strictest of
 * them (lib/access/multi-role.ts). Offers only `options` (what the actor may
 * give), never the main role, and keeps an extra the actor could not give
 * shown and locked, so a save never drops it by accident.
 */
export function ExtraRolesPicker({
  idPrefix,
  mainRoleId,
  value,
  onChange,
  options,
  locked = [],
  disabled = false,
  tSafe,
}: {
  idPrefix: string;
  mainRoleId: string;
  value: string[];
  onChange: (next: string[]) => void;
  /** The roles the actor may give. */
  options: Pick<RoleRow, "id" | "name" | "slug" | "isSystem">[];
  /** Extras they already carry that the actor could not give: shown ticked, not changeable. */
  locked?: Pick<RoleRow, "id" | "name" | "slug" | "isSystem">[];
  disabled?: boolean;
  tSafe: Translate;
}) {
  const shown = [...locked, ...options.filter((role) => !locked.some((entry) => entry.id === role.id))].filter(
    (role) => role.id !== mainRoleId,
  );
  const full = value.length >= MAX_EXTRA_ROLES;
  const toggle = (id: string, on: boolean) => onChange(on ? [...value, id] : value.filter((entry) => entry !== id));

  return (
    <div className="grid gap-2">
      <Label>{tSafe("team.extraRoles.label", "Extra roles (optional)")}</Label>
      <p className="text-muted-foreground text-xs">
        {tSafe(
          "team.extraRoles.hint",
          "They get everything these roles allow as well. Their main role decides their home page and dashboard; sign-in hours and two-step verification follow the strictest of their roles. At most {max}.",
          { max: MAX_EXTRA_ROLES },
        )}
      </p>
      {shown.length === 0 ? (
        <p className="text-muted-foreground text-sm">{tSafe("team.extraRoles.none", "No other role to give.")}</p>
      ) : (
        <div className="grid gap-2 sm:grid-cols-2">
          {shown.map((role) => {
            const id = `${idPrefix}-extra-${role.id}`;
            const checked = value.includes(role.id);
            const isLocked = locked.some((entry) => entry.id === role.id);
            return (
              <div key={role.id} className="flex items-center gap-2">
                <Checkbox
                  id={id}
                  checked={checked}
                  disabled={disabled || isLocked || (!checked && full)}
                  onCheckedChange={(next) => toggle(role.id, next === true)}
                />
                <Label htmlFor={id} className="font-normal">
                  {roleDisplayName(role, tSafe)}
                </Label>
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
}
