"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
import { useTranslations } from "next-intl";
import { Archive } from "@/components/icons/i/archive";
import { ArchiveRestore } from "@/components/icons/i/archive-restore";
import { Columns3 } from "@/components/icons/i/columns-3";
import { Copy } from "@/components/icons/i/copy";
import { Eye } from "@/components/icons/i/eye";
import { Loader2 } from "@/components/icons/i/loader-2";
import { Plus } from "@/components/icons/i/plus";
import { RotateCcw } from "@/components/icons/i/rotate-ccw";
import { ShieldCheck } from "@/components/icons/i/shield-check";
import { Sparkles } from "@/components/icons/i/sparkles";
import { Trash2 } from "@/components/icons/i/trash-2";
import Link from "@/components/language/link";
import { RolePreviewDialog } from "@/components/staff/role-preview-dialog";
import type { NavFeature } from "@/lib/navigation/nav";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { Textarea } from "@/components/ui/textarea";
import { toast } from "@/components/ui/toast-notification";
import { useConfirmation } from "@/components/ui/confirmation-dialog";
import { DetailFormSkeleton } from "@/components/common/detail-form-skeleton";
import { useFallbackTranslator } from "@/hooks/use-fallback-translator";
import { apiClient, describeApiError, ApiClientError } from "@/lib/api/client";
import { RolePermissionGrid } from "@/components/staff/role-permission-grid";
// Posmic D-845: a hotel's roles screen leaves out another business's keys, and offers the hotel's own roles.
import { HotelStarterRolesCard } from "@/components/staff/hotel-starter-roles-card";
import { HOTEL_INDUSTRY } from "@/lib/access/hotel-starter-roles";
import { toastUnmetDependencies } from "@/components/staff/role-save-warnings";
import type { UnmetDependency } from "@/lib/access/permission-dependencies";
import { RoleSecurityCard } from "@/components/staff/role-security-card";
import { RoleLimitsCard } from "@/components/staff/role-limits-card";
import {
  HoldersButton,
  PermissionChangeList,
  RoleHistoryCard,
  RoleHoldersDialog,
  RoleMoveAndDeleteDialog,
} from "@/components/staff/role-lifecycle";
import { isKnownPermission } from "@/config/permissions.config";
import { hasPresetName, permissionDiff, presetResetDiff, roleDisplayDescription, roleDisplayName } from "@/lib/access/role-presets";
import { ROLE_HOME_PAGES, type RoleHomePage } from "@/lib/access/home-page";
import {
  ROLE_STARTERS,
  STARTER_BUSINESS_TYPE_LABELS,
  starterTypesFor,
  roleStarter,
  starterPermissionsFor,
  type RoleStarter,
} from "@/lib/access/role-starters";
import { ROLE_DASHBOARD_FOCUSES, type RoleDashboardFocus } from "@/lib/dashboard/widgets";
import type { RoleRow } from "@/lib/access/roles";
import { cn } from "@/lib/utils";

const NO_COPY = "none";
// i18n-prefix: roles.starters.
const STARTER_PREFIX = "starter:";
const NO_HIDDEN_FEATURES: readonly NavFeature[] = [];

const DASHBOARD_FOCUS_FALLBACK: Record<RoleDashboardFocus, string> = {
  auto: "Automatic",
  overview: "Overview (owner, manager)",
  till: "Till",
  stock: "Stock",
  purchasing: "Buying",
  finance: "Money",
  hr: "HR",
};

/**
 * Staff → Roles: the role matrix. The roles on one side; the selected role's
 * permissions on the other, grouped as the catalogue groups them. The six
 * presets may be renamed and re-permissioned but not deleted; custom roles
 * are added (empty or copied from another) and deleted once nobody holds
 * them. A key the editor does not hold is shown locked: nobody grants or takes
 * away what they lack, and nobody edits the role they carry
 * (lib/access/staff-rules.ts).
 */
export function RoleMatrix({
  actorPermissions,
  actorIsOwner,
  actorRoleId,
  actorRoleIds = [],
  wholeBusiness,
  hiddenNavFeatures = NO_HIDDEN_FEATURES,
  industry,
  hiddenPermissions,
}: {
  actorPermissions: string[];
  actorIsOwner: boolean;
  actorRoleId: string | null;
  /** Roles review 20: their extra roles too: nobody edits a role they carry. */
  actorRoleIds?: readonly string[];
  /** A role applies at every branch: an account limited to some branches only reads them. */
  wholeBusiness: boolean;
  /** Parts of the menu the business switched off, for the role preview (review 17). */
  hiddenNavFeatures?: readonly NavFeature[];
  industry?: string;
  /** Posmic D-845: keys this business is not shown (a hotel's: lib/access/hotel-permission-scope.ts). */
  hiddenPermissions?: readonly string[];
}) {
  const tSafe = useFallbackTranslator(useTranslations());
  const { confirm } = useConfirmation();

  const [roles, setRoles] = useState<RoleRow[] | null>(null);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [draft, setDraft] = useState<{ name: string; description: string; permissions: string[]; homePage: RoleHomePage; dashboardFocus: RoleDashboardFocus } | null>(null);
  const [saving, setSaving] = useState(false);
  const [creating, setCreating] = useState(false);
  // Roles review 4 and 7: who holds the role; moving them all before a delete.
  const [showHolders, setShowHolders] = useState(false);
  const [moving, setMoving] = useState(false);
  // Review 17: the preview of the role as drafted.
  const [previewing, setPreviewing] = useState(false);

  const held = useMemo(() => new Set(actorPermissions), [actorPermissions]);
  const hiddenKeys = useMemo(() => new Set(hiddenPermissions ?? []), [hiddenPermissions]);
  const holds = useCallback((key: string) => actorIsOwner || held.has(key), [actorIsOwner, held]);
  const canGive = useCallback((entry: RoleRow) => entry.permissions.every(holds), [holds]);

  const select = useCallback((role: RoleRow | undefined) => {
    setSelectedId(role?.id ?? null);
    setDraft(role ? { name: role.name, description: role.description, permissions: [...role.permissions], homePage: role.homePage, dashboardFocus: role.dashboardFocus } : null);
  }, []);

  const load = useCallback(
    async (keep?: string) => {
      try {
        const { roles: list } = await apiClient.get<{ roles: RoleRow[] }>("/api/staff/roles");
        setRoles(list);
        select(list.find((role) => role.id === keep) ?? list[0]);
      } catch (error) {
        toast.error(describeApiError(error, tSafe("roles.loadFailed", "The roles could not be loaded")));
        setRoles([]);
      }
    },
    [select, tSafe],
  );

  useEffect(() => {
    void load();
  }, [load]);

  if (!roles) return <DetailFormSkeleton cards={2} />;
  const role = roles.find((entry) => entry.id === selectedId) ?? null;
  const ownRole = Boolean(role && !actorIsOwner && (actorRoleId === role.id || actorRoleIds.includes(role.id)));
  const readOnly = !wholeBusiness;
  const frozen = ownRole || readOnly;
  const dirty =
    role && draft
      ? draft.name !== role.name ||
        draft.description !== role.description ||
        draft.homePage !== role.homePage ||
        draft.dashboardFocus !== role.dashboardFocus ||
        draft.permissions.slice().sort().join() !== role.permissions.slice().sort().join()
      : false;

  /**
   * Roles review 4: a change to what a role grants changes the access of
   * everyone holding it at once, so the save says so first and lists it.
   */
  const confirmAccessChange = (target: RoleRow, change: { added: string[]; removed: string[] }, title: string) =>
    confirm({
      title,
      description: tSafe(
        "roles.accessChangeDescription",
        "{count, plural, =0 {Nobody holds this role yet.} one {This person's access changes now.} other {These # people's access changes now.}}",
        { count: target.users },
      ),
      details: <PermissionChangeList added={change.added} removed={change.removed} />,
      confirmText: tSafe("roles.accessChangeConfirm", "Change access"),
      cancelText: tSafe("common.cancel", "Cancel"),
    });

  const save = async () => {
    if (!role || !draft) return;
    const change = permissionDiff(role.permissions, draft.permissions);
    if (
      role.users > 0 &&
      (change.added.length > 0 || change.removed.length > 0) &&
      !(await confirmAccessChange(role, change, tSafe("roles.saveConfirmTitle", "Save the changes to {name}?", { name: roleDisplayName(role, tSafe) })))
    ) {
      return;
    }
    setSaving(true);
    try {
      const { warnings } = await apiClient.patch<{ warnings?: UnmetDependency[] }>(`/api/staff/roles/${role.id}`, {
        name: draft.name.trim(),
        description: draft.description.trim(),
        permissions: draft.permissions,
        homePage: draft.homePage,
        dashboardFocus: draft.dashboardFocus,
        // The version this draft was made from: a save over someone else's is refused (G2).
        expectedUpdatedAt: role.updatedAt,
      });
      toast.success(tSafe("roles.saved", "{name} saved", { name: roleDisplayName({ ...role, name: draft.name.trim() }, tSafe) }));
      toastUnmetDependencies(warnings, tSafe);
      await load(role.id);
    } catch (error) {
      if (error instanceof ApiClientError && error.code === "ROLE_CHANGED") {
        toast.error(
          tSafe(
            "roles.changedElsewhere",
            "Someone else saved this role while you were editing it. It is reloaded now: make your change again.",
          ),
        );
        await load(role.id);
      } else {
        toast.error(describeApiError(error, tSafe("roles.saveFailed", "The role was not saved")));
      }
    } finally {
      setSaving(false);
    }
  };

  const remove = async () => {
    if (!role) return;
    // Review 7: a role people hold goes only by moving them all to another first.
    if (role.users > 0) {
      setMoving(true);
      return;
    }
    const confirmed = await confirm({
      title: tSafe("roles.deleteTitle", "Delete {name}?", { name: roleDisplayName(role, tSafe) }),
      description: tSafe("roles.deleteDescription", "Nobody holds this role. Deleting it cannot be undone."),
      confirmText: tSafe("common.delete", "Delete"),
      cancelText: tSafe("common.cancel", "Cancel"),
      variant: "destructive",
    });
    if (!confirmed) return;
    try {
      await apiClient.delete(`/api/staff/roles/${role.id}`);
      toast.success(tSafe("roles.deleted", "Role deleted"));
      await load();
    } catch (error) {
      toast.error(describeApiError(error, tSafe("roles.deleteFailed", "The role was not deleted")));
    }
  };

  /** Review 7: archive a custom role (nobody new gets it; its holders keep it), or restore it. */
  const toggleArchived = async () => {
    if (!role) return;
    const archiving = !role.archived;
    const name = roleDisplayName(role, tSafe);
    const confirmed = await confirm({
      title: archiving ? tSafe("roles.archiveTitle", "Archive {name}?", { name }) : tSafe("roles.restoreTitle", "Restore {name}?", { name }),
      description: archiving
        ? tSafe(
            "roles.archiveDescription",
            "Nobody new can be given this role. {count, plural, =0 {Nobody holds it now.} one {The # person holding it keeps it.} other {The # people holding it keep it.}} You can restore it later.",
            { count: role.users },
          )
        : tSafe("roles.restoreDescription", "The role can be given to people again."),
      confirmText: archiving ? tSafe("roles.archive", "Archive") : tSafe("roles.restore", "Restore"),
      cancelText: tSafe("common.cancel", "Cancel"),
    });
    if (!confirmed) return;
    try {
      await apiClient.post(`/api/staff/roles/${role.id}/archive`, { archived: archiving, expectedUpdatedAt: role.updatedAt });
      toast.success(archiving ? tSafe("roles.archived", "{name} archived", { name }) : tSafe("roles.restored", "{name} restored", { name }));
      await load(role.id);
    } catch (error) {
      if (error instanceof ApiClientError && error.code === "ROLE_CHANGED") await load(role.id);
      toast.error(describeApiError(error, tSafe("roles.saveFailed", "The role was not saved")));
    }
  };

  /** Review 8: a preset's permissions back to the ones it shipped with, after showing the difference. */
  const resetToDefault = async (change: { added: string[]; removed: string[] }) => {
    if (!role) return;
    const name = roleDisplayName(role, tSafe);
    if (!(await confirmAccessChange(role, change, tSafe("roles.resetDefaultTitle", "Reset {name} to its default permissions?", { name })))) return;
    try {
      await apiClient.post(`/api/staff/roles/${role.id}/reset`, { expectedUpdatedAt: role.updatedAt });
      toast.success(tSafe("roles.resetDefaultDone", "{name} is back to its default permissions", { name }));
      await load(role.id);
    } catch (error) {
      if (error instanceof ApiClientError && error.code === "ROLE_CHANGED") await load(role.id);
      toast.error(describeApiError(error, tSafe("roles.saveFailed", "The role was not saved")));
    }
  };

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h1 className="text-2xl font-semibold">{tSafe("roles.title", "Roles")}</h1>
          <p className="text-muted-foreground text-sm">
            {tSafe("roles.subtitle", "What each role may do. The owner holds every permission whatever role they carry.")}
          </p>
        </div>
        <div className="flex flex-wrap gap-2">
          {/* Review 18: every role side by side, printable and downloadable. */}
          <Button asChild type="button" variant="outline" className="gap-1.5">
            <Link href="/staff/roles/compare">
              <Columns3 className="h-4 w-4" />
              {tSafe("roles.compare.open", "Compare and export")}
            </Link>
          </Button>
          {readOnly ? null : (
            <Button type="button" className="gap-1.5" onClick={() => setCreating(true)}>
              <Plus className="h-4 w-4" />
              {tSafe("roles.add", "New role")}
            </Button>
          )}
        </div>
      </div>
      {industry === HOTEL_INDUSTRY && !readOnly ? <HotelStarterRolesCard roles={roles} holds={holds} onAdded={(added) => void load(added.id)} /> : null}

      {readOnly ? (
        <p className="rounded-lg border border-status-warning/40 bg-status-warning/10 px-3 py-2 text-sm text-status-warning-ink">
          {tSafe("roles.wholeBusinessOnly", "Roles apply at every branch. An account limited to some branches can read them but not change them; ask someone who works at every branch.")}
        </p>
      ) : null}

      <div className="grid gap-4 lg:grid-cols-[16rem_minmax(0,1fr)]">
        {/* MR-3 (the owner's choice): below lg the roles wrap onto as many lines as they need, every one in
            sight and the editor right under them, not after the whole list; from lg the column at the start. */}
        <Card className="h-fit py-0">
          <CardContent className="p-2">
            <ul className="flex flex-wrap gap-1 lg:block lg:space-y-1" data-testid="role-list">
              {roles.map((entry) => (
                <li key={entry.id} className="max-w-full">
                  <button
                    type="button"
                    aria-pressed={entry.id === selectedId}
                    onClick={async () => {
                      if (
                        dirty &&
                        !(await confirm({
                          title: tSafe("roles.discard", "Discard the changes to this role?"),
                          description: tSafe("roles.discardDescription", "The permissions you ticked here are not saved yet."),
                          confirmText: tSafe("roles.discardConfirm", "Discard"),
                          cancelText: tSafe("common.cancel", "Cancel"),
                          variant: "destructive",
                        }))
                      ) {
                        return;
                      }
                      select(entry);
                    }}
                    className={cn(
                      "flex w-full items-center gap-2 rounded-md px-3 py-2 text-start text-sm",
                      entry.id === selectedId ? "bg-primary/10 font-medium" : "hover:bg-muted",
                    )}
                  >
                    <span className={cn("min-w-0 flex-1 truncate", entry.archived && "text-muted-foreground")}>{roleDisplayName(entry, tSafe)}</span>
                    {entry.isSystem ? (
                      <Badge variant="outline" className="px-1.5 py-0 text-[10px]">
                        {tSafe("roles.preset", "Preset")}
                      </Badge>
                    ) : null}
                    {entry.archived ? (
                      <Badge variant="secondary" className="px-1.5 py-0 text-[10px]">
                        {tSafe("roles.archivedBadge", "Archived")}
                      </Badge>
                    ) : null}
                    <span className="text-muted-foreground text-xs tabular-nums">{entry.users}</span>
                  </button>
                </li>
              ))}
            </ul>
          </CardContent>
        </Card>

        {role && draft ? (
          <div className="min-w-0 space-y-4">
            <Card>
              <CardHeader>
                <CardTitle className="flex items-center gap-2">
                  <ShieldCheck className="h-4 w-4" />
                  {roleDisplayName(role, tSafe)}
                  {role.archived ? (
                    <Badge variant="secondary" className="text-[10px]">
                      {tSafe("roles.archivedBadge", "Archived")}
                    </Badge>
                  ) : null}
                </CardTitle>
                {/* Review 2: a preset with no description of its own reads its one-liner in the reader's language. */}
                {roleDisplayDescription(role, tSafe) ? <p className="text-sm">{roleDisplayDescription(role, tSafe)}</p> : null}
                <CardDescription className="flex flex-wrap items-center gap-x-2">
                  {/* Review 4: the count opens who holds it. */}
                  <HoldersButton count={role.users} onClick={() => setShowHolders(true)} />
                  {ownRole ? <span>{tSafe("roles.ownRole", "This is your own role, so you cannot change it.")}</span> : null}
                </CardDescription>
                {role.archived ? (
                  <p className="text-muted-foreground text-xs">
                    {tSafe("roles.archivedHint", "Archived: nobody new can be given this role. The people who hold it keep it.")}
                  </p>
                ) : null}
              </CardHeader>
              <CardContent className="grid gap-4 sm:grid-cols-2">
                <div className="grid gap-1.5">
                  <Label htmlFor="role-name" required>{tSafe("roles.name", "Name")}</Label>
                  <Input
                    id="role-name"
                    value={draft.name}
                    maxLength={80}
                    disabled={frozen}
                    onChange={(event) => setDraft({ ...draft, name: event.target.value })}
                  />
                  {hasPresetName(role) && draft.name === role.name ? (
                    <p className="text-muted-foreground text-xs">
                      {tSafe("roles.presetNameHint", "Shown in each person's own language until you rename it.")}
                    </p>
                  ) : null}
                </div>
                <div className="grid gap-1.5 sm:row-span-2">
                  <Label htmlFor="role-description">{tSafe("roles.description", "Description")}</Label>
                  <Textarea
                    id="role-description"
                    rows={3}
                    maxLength={500}
                    value={draft.description}
                    disabled={frozen}
                    onChange={(event) => setDraft({ ...draft, description: event.target.value })}
                  />
                </div>
                {/* Cashier dashboard audit G10: a till role can land straight at the POS. */}
                <div className="grid gap-1.5">
                  <Label htmlFor="role-home-page">{tSafe("roles.homePage", "Opens on sign-in")}</Label>
                  <Select value={draft.homePage} disabled={frozen} onValueChange={(value) => setDraft({ ...draft, homePage: value as RoleHomePage })}>
                    <SelectTrigger id="role-home-page" className="w-full">
                      <SelectValue />
                    </SelectTrigger>
                    <SelectContent>
                      {ROLE_HOME_PAGES.map((page) => (
                        <SelectItem key={page} value={page}>
                          {tSafe(`roles.homePages.${page}`, page === "pos" ? "POS (the till)" : "Dashboard")}
                        </SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                  <p className="text-muted-foreground text-xs">
                    {tSafe("roles.homePageHint", "Where people with this role land after signing in. The other stays in their menu.")}
                  </p>
                </div>
                {/* Role dashboards R1 (D1): picked from the keys unless the owner says which job it is. */}
                <div className="grid gap-1.5">
                  <Label htmlFor="role-dashboard-focus">{tSafe("roles.dashboardFocus", "Dashboard")}</Label>
                  <Select
                    value={draft.dashboardFocus}
                    disabled={frozen}
                    onValueChange={(value) => setDraft({ ...draft, dashboardFocus: value as RoleDashboardFocus })}
                  >
                    <SelectTrigger id="role-dashboard-focus" className="w-full">
                      <SelectValue />
                    </SelectTrigger>
                    <SelectContent>
                      {ROLE_DASHBOARD_FOCUSES.map((focus) => (
                        <SelectItem key={focus} value={focus}>
                          {tSafe(`roles.dashboardFocuses.${focus}`, DASHBOARD_FOCUS_FALLBACK[focus])}
                        </SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                  <p className="text-muted-foreground text-xs">
                    {tSafe("roles.dashboardFocusHint", "Which job its dashboard is laid out for. Automatic picks it from the permissions; people still see only what their permissions allow.")}
                  </p>
                </div>
                <p className="text-muted-foreground self-end text-xs">
                  {role.isSystem
                    ? tSafe("roles.presetHint", "A preset: rename it and change what it grants, but it cannot be deleted.")
                    : tSafe("roles.customHintArchive", "A custom role: archive it to stop giving it, or delete it after moving the people who hold it.")}
                </p>
              </CardContent>
            </Card>

            {/* The checkboxes, their search, dependencies and upgrade notice: components/staff/role-permission-grid.tsx. */}
            <RolePermissionGrid
              role={role}
              roles={roles}
              permissions={draft.permissions}
              onChange={(permissions) => setDraft((current) => (current ? { ...current, permissions } : current))}
              holds={holds}
              hiddenKeys={hiddenKeys}
              frozen={frozen}
              dirty={dirty}
              onRolesChanged={() => load(role.id)}
            />

            {/* Other role cards (limits, sign-in security) go here, between the grid and the history. */}
            {/* Review 11: till limits (discount, price change, refund, cash out); a manager's PIN approves past them (review 10). */}
            <RoleLimitsCard roleId={role.id} frozen={frozen || !role.permissions.every(holds)} />
            {/* Review 12 + 13: sign-in hours and required two-step; changed only by someone holding every key the role grants. */}
            <RoleSecurityCard key={role.id} roleId={role.id} frozen={frozen || !role.permissions.every(holds)} />

            {/* Review 9: who changed this role, when, and what. */}
            <RoleHistoryCard role={role} canOpenActivityLog={actorIsOwner || held.has("activity.view")} />

            <div className="bg-background/95 sticky bottom-0 flex flex-wrap items-center justify-between gap-2 border-t py-3 backdrop-blur">
              {(() => {
                if (readOnly || ownRole) return <span />;
                if (!role.isSystem) {
                  return (
                    <div className="flex flex-wrap gap-1">
                      {/* Review 7: a role people hold is deleted by moving them first. */}
                      <Button type="button" variant="ghost" className="text-destructive gap-1.5" disabled={dirty} onClick={() => void remove()}>
                        <Trash2 className="h-4 w-4" />
                        {role.users > 0 ? tSafe("roles.moveAndDelete", "Move people and delete") : tSafe("common.delete", "Delete")}
                      </Button>
                      <Button type="button" variant="ghost" className="gap-1.5" disabled={dirty} onClick={() => void toggleArchived()}>
                        {role.archived ? <ArchiveRestore className="h-4 w-4" /> : <Archive className="h-4 w-4" />}
                        {role.archived ? tSafe("roles.restore", "Restore") : tSafe("roles.archive", "Archive")}
                      </Button>
                    </div>
                  );
                }
                // Review 8: a preset moved off its shipped permissions offers them back.
                const change = presetResetDiff(role, isKnownPermission);
                if (!change || (change.added.length === 0 && change.removed.length === 0)) return <span />;
                const beyond = [...change.added, ...change.removed].some((key) => !holds(key));
                return (
                  <Button
                    type="button"
                    variant="ghost"
                    className="gap-1.5"
                    disabled={dirty || beyond}
                    title={
                      beyond
                        ? tSafe("roles.resetDefaultLocked", "The default adds or takes away permissions you do not hold, so you cannot reset it.")
                        : dirty
                          ? tSafe("roles.resetDefaultDirty", "Save or undo your changes first.")
                          : undefined
                    }
                    onClick={() => void resetToDefault(change)}
                  >
                    <RotateCcw className="h-4 w-4" />
                    {tSafe("roles.resetDefault", "Reset to default")}
                  </Button>
                );
              })()}
              <div className="flex flex-wrap gap-2">
                {/* Review 17: what a holder would get, from the permissions ticked now. */}
                <Button type="button" variant="ghost" className="gap-1.5" onClick={() => setPreviewing(true)}>
                  <Eye className="h-4 w-4" />
                  {tSafe("roles.preview.open", "Preview this role")}
                </Button>
                <Button type="button" variant="outline" disabled={!dirty || saving} onClick={() => select(role)}>
                  {tSafe("roles.reset", "Undo changes")}
                </Button>
                <Button type="button" disabled={!dirty || saving || !draft.name.trim()} onClick={() => void save()}>
                  {saving ? <Loader2 className="me-2 h-4 w-4 animate-spin" /> : null}
                  {tSafe("common.save", "Save")}
                </Button>
              </div>
            </div>
          </div>
        ) : (
          <p className="text-muted-foreground py-12 text-center text-sm">{tSafe("roles.empty", "No roles yet.")}</p>
        )}
      </div>

      {role ? (
        <>
          <RoleHoldersDialog role={role} open={showHolders} onClose={() => setShowHolders(false)} />
          {draft ? (
            <RolePreviewDialog
              open={previewing}
              onClose={() => setPreviewing(false)}
              roleId={role.id}
              roleName={draft.name.trim() || roleDisplayName(role, tSafe)}
              draft={draft}
              hiddenNavFeatures={hiddenNavFeatures}
            />
          ) : null}
          <RoleMoveAndDeleteDialog
            role={role}
            roles={roles}
            open={moving}
            canGive={canGive}
            onClose={() => setMoving(false)}
            onDeleted={() => {
              setMoving(false);
              void load();
            }}
          />
        </>
      ) : null}

      <NewRoleDialog
        open={creating}
        roles={roles}
        holds={holds}
        industry={industry}
        onClose={() => setCreating(false)}
        onCreated={(created) => {
          setCreating(false);
          void load(created.id);
        }}
      />
    </div>
  );
}

function NewRoleDialog({
  open,
  roles,
  holds,
  industry,
  onClose,
  onCreated,
}: {
  open: boolean;
  roles: RoleRow[];
  /** Roles review 15: a starter gives only the keys the editor holds. */
  holds: (key: string) => boolean;
  industry?: string;
  onClose: () => void;
  onCreated: (role: RoleRow) => void;
}) {
  const tSafe = useFallbackTranslator(useTranslations());
  const [name, setName] = useState("");
  const [copyFrom, setCopyFrom] = useState(NO_COPY);
  const [saving, setSaving] = useState(false);

  const [wasOpen, setWasOpen] = useState(open);
  if (open !== wasOpen) {
    setWasOpen(open);
    if (open) {
      setName("");
      setCopyFrom(NO_COPY);
    }
  }

  // Roles review 15: "starter:<key>" starts from a business-type starter set instead of a role.
  const starter = copyFrom.startsWith(STARTER_PREFIX) ? roleStarter(copyFrom.slice(STARTER_PREFIX.length)) : null;
  const starterKeys = starter ? starterPermissionsFor(starter, holds) : null;
  const starterName = (entry: RoleStarter) => tSafe(`roles.starters.${entry.key}.name`, entry.name);
  const pickStart = (value: string) => {
    const previous = starter ? starterName(starter) : "";
    const next = value.startsWith(STARTER_PREFIX) ? roleStarter(value.slice(STARTER_PREFIX.length)) : null;
    // A starter names the role in the reader's language unless they typed their own.
    if (next && (!name.trim() || name === previous)) setName(starterName(next));
    setCopyFrom(value);
  };

  const submit = async () => {
    if (!name.trim()) return;
    setSaving(true);
    try {
      const { role } = await apiClient.post<{ role: RoleRow }>("/api/staff/roles", {
        name: name.trim(),
        ...(starter && starterKeys
          ? { permissions: starterKeys.granted, description: tSafe(`roles.starters.${starter.key}.description`, starter.description) }
          : copyFrom !== NO_COPY
            ? { copyFromId: copyFrom }
            : {}),
      });
      toast.success(tSafe("roles.created", "{name} added", { name: role.name }));
      onCreated(role);
    } catch (error) {
      toast.error(describeApiError(error, tSafe("roles.saveFailed", "The role was not saved")));
    } finally {
      setSaving(false);
    }
  };

  return (
    <Dialog open={open} onOpenChange={(next) => !next && onClose()}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>{tSafe("roles.add", "New role")}</DialogTitle>
          <DialogDescription>
            {tSafe("roles.addDescription", "Start empty, or copy another role's permissions and adjust them.")}
          </DialogDescription>
        </DialogHeader>
        <div className="space-y-4">
          <div className="grid gap-1.5">
            <Label htmlFor="new-role-name" required>{tSafe("roles.name", "Name")}</Label>
            <Input
              id="new-role-name"
              value={name}
              maxLength={80}
              placeholder={tSafe("roles.namePlaceholder", "e.g. Shift lead")}
              onChange={(event) => setName(event.target.value)}
              autoFocus
            />
          </div>
          <div className="grid gap-1.5">
            <Label htmlFor="new-role-copy">{tSafe("roles.copyFrom", "Copy permissions from")}</Label>
            <Select value={copyFrom} onValueChange={pickStart}>
              <SelectTrigger id="new-role-copy" className="w-full">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value={NO_COPY}>{tSafe("roles.startEmpty", "Nothing: start empty")}</SelectItem>
                {roles.map((role) => (
                  <SelectItem key={role.id} value={role.id}>
                    <Copy className="me-1 inline h-3.5 w-3.5" />
                    {roleDisplayName(role, tSafe)}
                  </SelectItem>
                ))}
                {/* Roles review 15: starter sets by kind of business, each under its kind as a heading. */}
                {starterTypesFor(industry).map((type) => [
                  <SelectItem key={`type-${type}`} value={`type:${type}`} disabled className="text-muted-foreground text-xs font-semibold uppercase opacity-100">
                    {tSafe("roles.starters.heading", "{type}: starter roles", { type: tSafe(`roles.starters.types.${type}`, STARTER_BUSINESS_TYPE_LABELS[type]) })}
                  </SelectItem>,
                  ...ROLE_STARTERS.filter((entry) => entry.businessType === type).map((entry) => (
                    <SelectItem key={entry.key} value={`${STARTER_PREFIX}${entry.key}`}>
                      <Sparkles className="me-1 inline h-3.5 w-3.5" />
                      {starterName(entry)}
                    </SelectItem>
                  )),
                ])}
              </SelectContent>
            </Select>
            {starter && starterKeys ? (
              <div className="text-muted-foreground space-y-1 text-xs">
                <p>{tSafe(`roles.starters.${starter.key}.description`, starter.description)}</p>
                <p>
                  {tSafe("roles.starters.keys", "{count, plural, one {# permission} other {# permissions}}, which you can change after adding it.", {
                    count: starterKeys.granted.length,
                  })}
                </p>
                {starterKeys.withheld.length > 0 ? (
                  <p className="text-status-warning-ink">
                    {tSafe(
                      "roles.starters.withheld",
                      "{count, plural, one {# permission you do not hold is left out.} other {# permissions you do not hold are left out.}}",
                      { count: starterKeys.withheld.length },
                    )}
                  </p>
                ) : null}
              </div>
            ) : null}
          </div>
        </div>
        <DialogFooter>
          <Button type="button" variant="outline" onClick={onClose} disabled={saving}>
            {tSafe("common.cancel", "Cancel")}
          </Button>
          <Button type="button" onClick={() => void submit()} disabled={!name.trim() || saving}>
            {saving ? <Loader2 className="me-2 h-4 w-4 animate-spin" /> : null}
            {tSafe("roles.create", "Add role")}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
