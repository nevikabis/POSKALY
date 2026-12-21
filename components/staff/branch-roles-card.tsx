"use client";

import { useEffect, useMemo, useState } from "react";
import { useTranslations } from "next-intl";
import { Loader2 } from "@/components/icons/i/loader-2";
import { Store } from "@/components/icons/i/store";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { NativeSelect } from "@/components/ui/native-select";
import { toast } from "@/components/ui/toast-notification";
import { useFallbackTranslator } from "@/hooks/use-fallback-translator";
import { apiClient, describeApiError } from "@/lib/api/client";
import { tillPermissionsOf } from "@/lib/access/branch-roles";
import type { RoleRow } from "@/lib/access/roles";
import { roleDisplayName } from "@/lib/access/role-presets";
import type { LocationRow } from "@/lib/locations/locations";

type Row = { locationId: string; roleId: string };

/**
 * G6 (branch scope audit): a staff member's till role per branch. At a
 * branch with its own, their POS rights (`pos.*`) come from that role; the
 * rest of what they may do stays the main role's. Only the branches they
 * work at, and only roles whose till rights the viewer holds.
 */
export function BranchRolesCard({
  memberId,
  memberLocationIds,
  branches,
  roles,
  mainRoleName,
  canEdit,
  actorPermissions,
  actorIsOwner,
}: {
  memberId: string;
  /** The member's saved branches; empty: every branch. */
  memberLocationIds: string[];
  /** The branches the viewer may see (active ones). */
  branches: LocationRow[];
  roles: RoleRow[];
  mainRoleName: string;
  canEdit: boolean;
  actorPermissions: string[];
  actorIsOwner: boolean;
}) {
  const tSafe = useFallbackTranslator(useTranslations());
  const [saved, setSaved] = useState<Row[] | null>(null);
  const [draft, setDraft] = useState<Record<string, string>>({});
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    let live = true;
    apiClient
      .get<{ branchRoles: Row[] }>(`/api/staff/${memberId}/branch-roles`)
      .then(({ branchRoles }) => {
        if (!live) return;
        setSaved(branchRoles);
        setDraft(Object.fromEntries(branchRoles.map((row) => [row.locationId, row.roleId])));
      })
      .catch((error) => toast.error(describeApiError(error, tSafe("team.branchRoles.loadFailed", "The till roles could not be loaded"))));
    return () => {
      live = false;
    };
  }, [memberId, tSafe]);

  const held = useMemo(() => new Set(actorPermissions), [actorPermissions]);
  // Roles review 7: an archived role stays where it is held, and is offered nowhere new.
  const givable = roles.filter(
    (role) =>
      (!role.archived || (saved ?? []).some((row) => row.roleId === role.id)) &&
      (actorIsOwner || tillPermissionsOf(role.permissions).every((key) => held.has(key))),
  );
  const shown = branches.filter((branch) => branch.isActive && (memberLocationIds.length === 0 || memberLocationIds.includes(branch.id)));
  const rows: Row[] = Object.entries(draft)
    .filter(([, roleId]) => Boolean(roleId))
    .map(([locationId, roleId]) => ({ locationId, roleId }));
  const dirty = saved !== null && JSON.stringify([...rows].sort((a, b) => a.locationId.localeCompare(b.locationId))) !== JSON.stringify([...saved].sort((a, b) => a.locationId.localeCompare(b.locationId)));

  const save = async () => {
    setSaving(true);
    try {
      // Branches the viewer cannot see keep what they had: only the shown ones are edited here.
      const hidden = (saved ?? []).filter((row) => !shown.some((branch) => branch.id === row.locationId));
      const { branchRoles } = await apiClient.put<{ branchRoles: Row[] }>(`/api/staff/${memberId}/branch-roles`, {
        branchRoles: [...hidden, ...rows.filter((row) => shown.some((branch) => branch.id === row.locationId))],
      });
      setSaved(branchRoles);
      setDraft(Object.fromEntries(branchRoles.map((row) => [row.locationId, row.roleId])));
      toast.success(tSafe("team.branchRoles.saved", "Till roles saved"));
    } catch (error) {
      toast.error(describeApiError(error, tSafe("team.branchRoles.saveFailed", "The till roles were not saved")));
    } finally {
      setSaving(false);
    }
  };

  if (shown.length < 2) return null;

  return (
    <Card data-testid="branch-roles">
      <CardHeader>
        <CardTitle className="flex items-center gap-2">
          <Store className="h-4 w-4" />
          {tSafe("team.branchRoles.title", "Till role by branch")}
        </CardTitle>
        <CardDescription>
          {tSafe(
            "team.branchRoles.description",
            "At a branch with its own till role, what they may do at the POS (discounts, voids, returns, the drawer) comes from that role. Everything else stays their main role's.",
          )}
        </CardDescription>
      </CardHeader>
      <CardContent className="space-y-3">
        {saved === null ? (
          <div className="flex justify-center py-4">
            <Loader2 className="h-4 w-4 animate-spin text-muted-foreground" />
          </div>
        ) : (
          <div className="divide-y rounded-lg border">
            {shown.map((branch) => (
              <div key={branch.id} className="flex flex-col gap-2 px-3 py-2.5 sm:flex-row sm:items-center sm:justify-between">
                <span className="min-w-0 truncate text-sm font-medium">{branch.name}</span>
                <NativeSelect
                  aria-label={tSafe("team.branchRoles.roleAt", "Till role at {branch}", { branch: branch.name })}
                  className="h-9 w-full sm:w-64"
                  value={draft[branch.id] ?? ""}
                  disabled={!canEdit || saving}
                  onChange={(event) => setDraft((current) => ({ ...current, [branch.id]: event.target.value }))}
                >
                  <option value="">{tSafe("team.branchRoles.main", "Main role ({role})", { role: mainRoleName || "—" })}</option>
                  {(canEdit ? givable : roles).map((role) => (
                    <option key={role.id} value={role.id}>
                      {roleDisplayName(role, tSafe)}
                    </option>
                  ))}
                </NativeSelect>
              </div>
            ))}
          </div>
        )}
        {canEdit ? (
          <div className="flex justify-end">
            <Button type="button" disabled={!dirty || saving} onClick={() => void save()}>
              {saving ? <Loader2 className="mr-1.5 h-4 w-4 animate-spin" /> : null}
              {tSafe("common.save", "Save")}
            </Button>
          </div>
        ) : null}
      </CardContent>
    </Card>
  );
}
