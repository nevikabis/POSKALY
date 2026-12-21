"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
import { useLocale, useTranslations } from "next-intl";
import { Download } from "@/components/icons/i/download";
import { KeyRound } from "@/components/icons/i/key-round";
import { Mail } from "@/components/icons/i/mail";
import { Pencil } from "@/components/icons/i/pencil";
import { Plus } from "@/components/icons/i/plus";
import { ShieldCheck } from "@/components/icons/i/shield-check";
import { Trash2 } from "@/components/icons/i/trash-2";
import { UserRoundCheck } from "@/components/icons/i/user-round-check";
import { UserRoundX } from "@/components/icons/i/user-round-x";
import { Users } from "@/components/icons/i/users";
import {
  DataTable,
  StatusCell,
  type DataTableAction,
  type DataTableColumn,
  type DataTableFilter,
} from "@/components/ui/data-table";
import { Badge } from "@/components/ui/badge";
import { toast } from "@/components/ui/toast-notification";
import { useConfirmation } from "@/components/ui/confirmation-dialog";
import { useRouter } from "@/hooks/use-locale-navigation";
import { useFallbackTranslator } from "@/hooks/use-fallback-translator";
import { apiClient, describeApiError } from "@/lib/api/client";
import { USER_ACCOUNT_STATUS } from "@/config/app.config";
import { resolveMemberStatus, type MemberStatus } from "@/lib/access/staff-member-status";
import type { StaffListItem, StaffListResult } from "@/lib/access/staff-list";
import type { RoleRow } from "@/lib/access/roles";
import { roleDisplayName } from "@/lib/access/role-presets";
import type { LocationRow } from "@/lib/locations/locations";
import { StaffAvatar } from "./staff-avatar";
import { StaffAccessBadges } from "./staff-access-card";

const badgeClass = "px-1.5 py-0 text-[10px]";
const ANY = "all";
const PAGE_SIZE = 20;

/**
 * Staff: everyone who works here and may sign in (ported from main-app's
 * staff table). One status per person — active, invited (no password yet),
 * suspended — as the CSV names it too. The rows only offer what the server
 * would allow; every write goes through the staff routes' guards.
 */
export function StaffListContent({
  currentUserId,
  canManageRoles,
  canCreate = false,
  canEdit = false,
  canSuspend = false,
  canDelete = false,
}: {
  currentUserId: string;
  canManageRoles: boolean;
  /** Roles review 19: each action by its own key (staff.create, .edit, .suspend, .delete). */
  canCreate?: boolean;
  canEdit?: boolean;
  canSuspend?: boolean;
  canDelete?: boolean;
}) {
  const tSafe = useFallbackTranslator(useTranslations());
  const locale = useLocale();
  const router = useRouter();
  const { confirm } = useConfirmation();

  const [result, setResult] = useState<StaffListResult | null>(null);
  const [roles, setRoles] = useState<RoleRow[]>([]);
  const [branches, setBranches] = useState<LocationRow[]>([]);
  const [isLoading, setIsLoading] = useState(true);
  const [tab, setTab] = useState<MemberStatus | typeof ANY>(ANY);
  const [search, setSearch] = useState("");
  const [roleId, setRoleId] = useState(ANY);
  const [locationId, setLocationId] = useState(ANY);
  const [page, setPage] = useState(1);
  const [pageSize, setPageSize] = useState(PAGE_SIZE);

  const query = useMemo(() => {
    const params = new URLSearchParams();
    if (search.trim()) params.set("search", search.trim());
    if (tab !== ANY) params.set("status", tab);
    if (roleId !== ANY) params.set("roleId", roleId);
    if (locationId !== ANY) params.set("locationId", locationId);
    return params;
  }, [search, tab, roleId, locationId]);

  const load = useCallback(async () => {
    setIsLoading(true);
    try {
      const params = new URLSearchParams(query);
      params.set("page", String(page));
      params.set("limit", String(pageSize));
      setResult(await apiClient.get<StaffListResult>(`/api/staff?${params.toString()}`));
    } catch (error) {
      toast.error(describeApiError(error, tSafe("team.loadFailed", "The team could not be loaded")));
    } finally {
      setIsLoading(false);
    }
  }, [page, pageSize, query, tSafe]);

  useEffect(() => {
    void load();
  }, [load]);

  useEffect(() => {
    void Promise.all([
      apiClient.get<{ roles: RoleRow[] }>("/api/staff/roles"),
      apiClient.get<{ locations: LocationRow[] }>("/api/locations"),
    ])
      .then(([roleData, branchData]) => {
        setRoles(roleData.roles);
        setBranches(branchData.locations);
      })
      .catch(() => undefined);
  }, []);

  const branchName = useMemo(() => new Map(branches.map((branch) => [branch.id, branch.name])), [branches]);

  const patch = useCallback(
    async (user: StaffListItem, body: Record<string, unknown>, done: string) => {
      try {
        await apiClient.patch(`/api/staff/${user.id}`, body);
        toast.success(done);
        await load();
      } catch (error) {
        toast.error(describeApiError(error, tSafe("team.updateFailed", "The change was not saved")));
      }
    },
    [load, tSafe],
  );

  const sendLink = useCallback(
    async (user: StaffListItem) => {
      try {
        await apiClient.post(`/api/staff/${user.id}/invite?locale=${encodeURIComponent(locale)}`);
        toast.success(
          user.hasPassword
            ? tSafe("team.resetSent", "A password reset link went to {email}", { email: user.email })
            : tSafe("team.inviteSent", "An invitation went to {email}", { email: user.email }),
        );
      } catch (error) {
        toast.error(describeApiError(error, tSafe("team.linkFailed", "The email was not sent")));
      }
    },
    [locale, tSafe],
  );

  const remove = useCallback(
    async (user: StaffListItem) => {
      const confirmed = await confirm({
        title: tSafe("team.removeTitle", "Remove {name}?", { name: user.name }),
        description: tSafe(
          "team.removeDescription",
          "Their account is deleted and every signed-in session ends. Sales and changes they recorded keep their name.",
        ),
        confirmText: tSafe("team.remove", "Remove"),
        cancelText: tSafe("common.cancel", "Cancel"),
        variant: "destructive",
      });
      if (!confirmed) return;
      try {
        await apiClient.delete(`/api/staff/${user.id}`);
        toast.success(tSafe("team.removed", "{name} was removed", { name: user.name }));
        await load();
      } catch (error) {
        toast.error(describeApiError(error, tSafe("team.removeFailed", "The account was not removed")));
      }
    },
    [confirm, load, tSafe],
  );

  const statusLabels: Record<MemberStatus, string> = useMemo(
    () => ({
      active: tSafe("team.status.active", "Active"),
      invited: tSafe("team.status.invited", "Invited"),
      suspended: tSafe("team.status.suspended", "Suspended"),
    }),
    [tSafe],
  );

  const columns = useMemo<DataTableColumn<StaffListItem>[]>(
    () => [
      {
        id: "person",
        header: tSafe("team.columns.person", "Person"),
        cell: (row) => (
          <div className="flex min-w-0 items-center gap-2.5">
            <StaffAvatar name={row.name} image={row.image} id={row.id} />
            <div className="min-w-0">
              <div className="flex flex-wrap items-center gap-1.5">
                <span className="text-sm font-medium">{row.name}</span>
                {row.isOwner ? (
                  <Badge variant="outline" className={`${badgeClass} gap-1`}>
                    <ShieldCheck className="h-3 w-3" />
                    {tSafe("team.owner", "Owner")}
                  </Badge>
                ) : null}
                {row.id === currentUserId ? (
                  <Badge variant="secondary" className={badgeClass}>
                    {tSafe("team.you", "You")}
                  </Badge>
                ) : null}
              </div>
              <span className="text-muted-foreground block truncate text-xs">
                {row.jobTitle ? `${row.jobTitle} · ${row.email}` : row.email}
              </span>
            </div>
          </div>
        ),
      },
      {
        id: "role",
        header: tSafe("team.columns.role", "Role"),
        className: "w-[150px]",
        cell: (row) => (
          <div className="flex flex-col gap-0.5">
            <span className="text-sm">
              {row.isOwner ? tSafe("team.owner", "Owner") : row.role ? roleDisplayName(row.role, tSafe) : tSafe("team.noRole", "No role")}
            </span>
            {/* Roles review 20: the roles carried beside the main one. */}
            {!row.isOwner && (row.extraRoles ?? []).length > 0 ? (
              <span className="text-muted-foreground text-xs">
                {tSafe("team.extraRolesShort", "+ {roles}", {
                  roles: (row.extraRoles ?? []).map((role) => roleDisplayName(role, tSafe)).join(", "),
                })}
              </span>
            ) : null}
          </div>
        ),
      },
      {
        id: "branches",
        header: tSafe("team.columns.branches", "Branches"),
        className: "w-[180px]",
        cell: (row) => {
          if (row.isOwner || row.locationIds.length === 0) {
            return <span className="text-muted-foreground text-sm">{tSafe("team.scope.everyBranch", "Every branch")}</span>;
          }
          const names = row.locationIds.map((id) => branchName.get(id) ?? "…");
          return (
            <span className="line-clamp-2 text-sm">
              {names.slice(0, 2).join(", ")}
              {names.length > 2 ? ` +${names.length - 2}` : ""}
            </span>
          );
        },
      },
      {
        id: "status",
        header: tSafe("team.columns.status", "Status"),
        className: "w-[170px]",
        cell: (row) => {
          const status = resolveMemberStatus(row);
          return (
            <div className="flex flex-wrap items-center gap-1">
              <StatusCell
                status={status}
                statusMap={{
                  active: { label: statusLabels.active, variant: "default" },
                  invited: { label: statusLabels.invited, variant: "secondary" },
                  suspended: { label: statusLabels.suspended, variant: "destructive" },
                }}
              />
              {row.twoFactorEnabled ? (
                <Badge variant="outline" className={badgeClass}>
                  {tSafe("team.twoFactor", "2FA")}
                </Badge>
              ) : null}
              {row.hasPin ? (
                <Badge variant="outline" className={`${badgeClass} gap-1`}>
                  <KeyRound className="h-3 w-3" />
                  {tSafe("team.pinBadge", "PIN")}
                </Badge>
              ) : null}
              {/* Roles review 13 + 14: two-step still to set up; when their access ends. */}
              <StaffAccessBadges accessEndsAt={row.accessEndsAt} needsTwoFactor={row.needsTwoFactor} className={badgeClass} />
            </div>
          );
        },
      },
    ],
    [branchName, currentUserId, statusLabels, tSafe],
  );

  const rowActions = useCallback(
    (row: StaffListItem): DataTableAction[] => {
      const self = row.id === currentUserId;
      const list: DataTableAction[] = [
        {
          id: "open",
          label: tSafe("team.open", "Open"),
          icon: <Pencil className="h-4 w-4" />,
          onClick: () => router.push(`/staff/${row.id}`),
        },
      ];
      if (row.isOwner || self) return list;
      const suspended = row.status === USER_ACCOUNT_STATUS.SUSPENDED;
      if (!suspended && (canCreate || canEdit)) {
        list.push({
          id: "link",
          label: row.hasPassword ? tSafe("team.sendReset", "Send a password reset") : tSafe("team.resendInvite", "Send the invitation again"),
          icon: <Mail className="h-4 w-4" />,
          onClick: () => void sendLink(row),
        });
      }
      // Suspend and remove only where the server would allow them: someone
      // whose every permission the viewer holds (G6).
      if (!row.canChange) return list;
      if (canSuspend) list.push({
        id: "status",
        label: suspended ? tSafe("team.reactivate", "Reactivate") : tSafe("team.suspend", "Suspend"),
        icon: suspended ? <UserRoundCheck className="h-4 w-4" /> : <UserRoundX className="h-4 w-4" />,
        onClick: () =>
          void patch(
            row,
            { status: suspended ? USER_ACCOUNT_STATUS.ACTIVE : USER_ACCOUNT_STATUS.SUSPENDED },
            suspended ? tSafe("team.reactivated", "Sign-in allowed again") : tSafe("team.suspended", "Sign-in suspended"),
          ),
      });
      if (canDelete) list.push({
        id: "remove",
        label: tSafe("team.remove", "Remove"),
        icon: <Trash2 className="h-4 w-4" />,
        variant: "destructive",
        onClick: () => void remove(row),
      });
      return list;
    },
    [canCreate, canDelete, canEdit, canSuspend, currentUserId, patch, remove, router, sendLink, tSafe],
  );

  const counts = result?.counts;
  const tabs = [
    { id: ANY, label: tSafe("common.all", "All"), count: counts?.all },
    { id: "active", label: statusLabels.active, count: counts?.active },
    { id: "invited", label: statusLabels.invited, count: counts?.invited },
    { id: "suspended", label: statusLabels.suspended, count: counts?.suspended },
  ];

  const filters: DataTableFilter[] = [
    {
      id: "role",
      label: tSafe("team.columns.role", "Role"),
      type: "select",
      options: [
        { label: tSafe("team.allRoles", "All roles"), value: ANY },
        ...roles.map((role) => ({ label: roleDisplayName(role, tSafe), value: role.id })),
      ],
    },
    ...(branches.length > 1
      ? [
          {
            id: "branch",
            label: tSafe("team.columns.branches", "Branches"),
            type: "select" as const,
            options: [
              { label: tSafe("registers.allBranches", "All branches"), value: ANY },
              ...branches.map((branch) => ({ label: branch.name, value: branch.id })),
            ],
          },
        ]
      : []),
  ];

  const actions: DataTableAction[] = [
    ...(canManageRoles
      ? [
          {
            id: "roles",
            label: tSafe("nav.roles", "Roles"),
            icon: <ShieldCheck className="h-4 w-4" />,
            variant: "outline" as const,
            onClick: () => router.push("/staff/roles"),
          },
        ]
      : []),
    {
      id: "export",
      label: tSafe("team.export", "Export CSV"),
      icon: <Download className="h-4 w-4" />,
      variant: "outline",
      // A file download, not a page: the browser saves it and stays here.
      onClick: () => window.location.assign(`/api/staff/export?${query.toString()}`),
    },
    ...(canCreate
      ? [
          {
            id: "add",
            label: tSafe("team.add", "Add person"),
            icon: <Plus className="h-4 w-4" />,
            onClick: () => router.push("/staff/new"),
          },
        ]
      : []),
  ];

  return (
    <DataTable
      data={result?.items ?? []}
      columns={columns}
      keyField="id"
      isLoading={isLoading}
      title={tSafe("team.title", "Staff")}
      titleIcon={<Users className="h-5 w-5" />}
      tabs={tabs}
      activeTab={tab}
      onTabChange={(next) => {
        setTab(next as MemberStatus | typeof ANY);
        setPage(1);
      }}
      actions={actions}
      searchable
      searchPlaceholder={tSafe("team.searchPlaceholder", "Search by name, email or job title…")}
      searchValue={search}
      onSearchChange={(value) => {
        setSearch(value);
        setPage(1);
      }}
      filters={filters}
      filterValues={{ role: roleId, branch: locationId }}
      onFilterChange={(id, value) => {
        if (id === "role") setRoleId(value || ANY);
        if (id === "branch") setLocationId(value || ANY);
        setPage(1);
      }}
      pagination={
        result
          ? { page: result.page, pageSize: result.limit, total: result.total, totalPages: result.totalPages }
          : undefined
      }
      onPageChange={setPage}
      onPageSizeChange={(size) => {
        setPageSize(size);
        setPage(1);
      }}
      onRowClick={(row) => router.push(`/staff/${row.id}`)}
      rowActions={rowActions}
      rowActionsHeader={tSafe("team.columns.actions", "Actions")}
      emptyMessage={tSafe("team.empty", "Nobody yet. Add the first person.")}
      emptyIcon={<Users className="h-10 w-10" />}
    />
  );
}
