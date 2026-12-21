"use client";

import { IconTile } from "@/components/common/icon-tile";
import { useCallback, useEffect, useMemo, useState } from "react";
import { useTranslations } from "next-intl";
import { MonitorSmartphone } from "@/components/icons/i/monitor-smartphone";
import { Pencil } from "@/components/icons/i/pencil";
import { Plus } from "@/components/icons/i/plus";
import { ToggleLeft } from "@/components/icons/i/toggle-left";
import { ToggleRight } from "@/components/icons/i/toggle-right";
import { Trash2 } from "@/components/icons/i/trash-2";
import {
  DataTable,
  StatusCell,
  type DataTableAction,
  type DataTableColumn,
} from "@/components/ui/data-table";
import { Badge } from "@/components/ui/badge";
import { toast } from "@/components/ui/toast-notification";
import { useConfirmation } from "@/components/ui/confirmation-dialog";
import { useSettingsContext } from "@/components/settings/settings-context";
import { useFallbackTranslator } from "@/hooks/use-fallback-translator";
import { apiClient, describeApiError } from "@/lib/api/client";
import { documentNumbering } from "@/lib/settings/sections/numbering";
import type { LocationRow } from "@/lib/locations/locations";
import type { RegisterRow } from "@/lib/locations/registers";
import { RegisterFormDialog } from "./register-form-dialog";

const badgeClass = "px-1.5 py-0 text-[10px]";
const ALL_BRANCHES = "all";

/**
 * Settings → Registers: the tills of every branch the account works at. A
 * register replaces main-app's device terminal id: each device picks one,
 * and its sessions, receipt numbers and printer are its own.
 */
export function RegistersContent() {
  const tSafe = useFallbackTranslator(useTranslations());
  const { confirm } = useConfirmation();
  const { settings } = useSettingsContext();
  const saleNumbering = documentNumbering(settings?.numbering, "sale");

  const [registers, setRegisters] = useState<RegisterRow[]>([]);
  const [branches, setBranches] = useState<LocationRow[]>([]);
  const [isLoading, setIsLoading] = useState(true);
  const [searchValue, setSearchValue] = useState("");
  const [branchFilter, setBranchFilter] = useState(ALL_BRANCHES);
  const [dialogOpen, setDialogOpen] = useState(false);
  const [editing, setEditing] = useState<RegisterRow | null>(null);

  const load = useCallback(async () => {
    setIsLoading(true);
    try {
      const [registerData, branchData] = await Promise.all([
        apiClient.get<{ registers: RegisterRow[] }>("/api/registers"),
        apiClient.get<{ locations: LocationRow[] }>("/api/locations"),
      ]);
      setRegisters(registerData.registers);
      setBranches(branchData.locations);
    } catch (error) {
      toast.error(describeApiError(error, tSafe("registers.fetchError", "The registers could not be loaded")));
    } finally {
      setIsLoading(false);
    }
  }, [tSafe]);

  useEffect(() => {
    void load();
  }, [load]);

  const sellingBranches = useMemo(
    () => branches.filter((branch) => branch.isActive && branch.sellsAtCounter),
    [branches],
  );

  const filtered = useMemo(() => {
    let rows = registers;
    if (branchFilter !== ALL_BRANCHES) rows = rows.filter((row) => row.locationId === branchFilter);
    const query = searchValue.trim().toLowerCase();
    if (query) {
      rows = rows.filter(
        (row) =>
          row.name.toLowerCase().includes(query) ||
          row.code.toLowerCase().includes(query) ||
          row.locationName.toLowerCase().includes(query),
      );
    }
    return rows;
  }, [registers, branchFilter, searchValue]);

  const patch = useCallback(
    async (register: RegisterRow, body: Record<string, unknown>, done: string) => {
      try {
        await apiClient.patch(`/api/registers/${register.id}`, body);
        toast.success(done);
        await load();
      } catch (error) {
        toast.error(describeApiError(error, tSafe("registers.saveError", "The register was not saved")));
      }
    },
    [load, tSafe],
  );

  const remove = useCallback(
    async (register: RegisterRow) => {
      const confirmed = await confirm({
        title: tSafe("registers.deleteTitle", "Delete register"),
        description: tSafe(
          "registers.deleteDescription",
          "Delete {name}? Only a register nothing refers to can be deleted; switch it off to keep its sessions and sales.",
          { name: register.name },
        ),
        confirmText: tSafe("common.delete", "Delete"),
        cancelText: tSafe("common.cancel", "Cancel"),
        variant: "destructive",
      });
      if (!confirmed) return;
      try {
        await apiClient.delete(`/api/registers/${register.id}`);
        toast.success(tSafe("registers.deleted", "Register deleted"));
        await load();
      } catch (error) {
        toast.error(describeApiError(error, tSafe("registers.deleteError", "The register was not deleted")));
      }
    },
    [confirm, load, tSafe],
  );

  const columns = useMemo<DataTableColumn<RegisterRow>[]>(
    () => [
      {
        id: "name",
        header: tSafe("registers.name", "Name"),
        cell: (row) => (
          <div className="flex min-w-0 items-center gap-2.5">
            <IconTile icon={<MonitorSmartphone />} size="sm" />
            <div className="min-w-0">
              <div className="flex flex-wrap items-center gap-1.5">
                <span className="text-sm font-medium">{row.name}</span>
                <Badge variant="outline" className={badgeClass}>
                  {row.code}
                </Badge>
              </div>
              <span className="text-muted-foreground text-xs">{row.locationName}</span>
            </div>
          </div>
        ),
      },
      {
        id: "setup",
        header: tSafe("registers.setup", "Set up"),
        className: "w-[220px]",
        cell: (row) => (
          <div className="flex flex-wrap items-center gap-1">
            <Badge variant="outline" className={badgeClass}>
              {row.receiptPrefix || saleNumbering.prefix}
            </Badge>
            <Badge variant="outline" className={badgeClass}>
              {row.printerProfile || tSafe("registers.browserPrint", "Browser print")}
            </Badge>
            {row.drawerKick ? (
              <Badge variant="secondary" className={badgeClass}>
                {tSafe("registers.drawerKick", "Cash drawer")}
              </Badge>
            ) : null}
            {!row.locationSells ? (
              <Badge variant="outline" className={`${badgeClass} text-status-warning-ink`}>
                {tSafe("registers.branchNotSelling", "Branch not selling")}
              </Badge>
            ) : null}
          </div>
        ),
      },
      {
        id: "status",
        header: tSafe("common.status", "Status"),
        className: "w-[120px]",
        cell: (row) => (
          <StatusCell
            status={row.isActive ? "active" : "inactive"}
            statusMap={{
              active: { label: tSafe("registers.active", "Active"), variant: "default" },
              inactive: { label: tSafe("registers.inactive", "Inactive"), variant: "secondary" },
            }}
          />
        ),
      },
    ],
    [saleNumbering.prefix, tSafe],
  );

  const actions = useMemo<DataTableAction[]>(
    () => [
      {
        id: "add",
        label: tSafe("registers.addRegister", "Add register"),
        icon: <Plus className="h-4 w-4" />,
        disabled: sellingBranches.length === 0,
        hint: sellingBranches.length === 0 ? tSafe("registers.noSellingBranch", "No active branch sells over a counter. Switch that on for a branch first.") : undefined,
        onClick: () => {
          setEditing(null);
          setDialogOpen(true);
        },
      },
    ],
    [sellingBranches.length, tSafe],
  );

  const rowActions = useCallback(
    (row: RegisterRow): DataTableAction[] => [
      {
        id: "edit",
        label: tSafe("common.edit", "Edit"),
        icon: <Pencil className="h-4 w-4" />,
        onClick: () => {
          setEditing(row);
          setDialogOpen(true);
        },
      },
      {
        id: "toggle",
        label: row.isActive ? tSafe("registers.deactivate", "Switch off") : tSafe("registers.activate", "Switch on"),
        icon: row.isActive ? <ToggleLeft className="h-4 w-4" /> : <ToggleRight className="h-4 w-4" />,
        onClick: () =>
          void patch(
            row,
            { isActive: !row.isActive },
            row.isActive ? tSafe("registers.deactivated", "Register switched off") : tSafe("registers.activated", "Register switched on"),
          ),
      },
      {
        id: "delete",
        label: tSafe("common.delete", "Delete"),
        icon: <Trash2 className="h-4 w-4" />,
        variant: "destructive",
        onClick: () => void remove(row),
      },
    ],
    [patch, remove, tSafe],
  );

  const filters = useMemo(
    () =>
      branches.length > 1
        ? [
            {
              id: "branch",
              label: tSafe("registers.branch", "Branch"),
              type: "select" as const,
              options: [
                { label: tSafe("registers.allBranches", "All branches"), value: ALL_BRANCHES },
                ...branches.map((branch) => ({ label: branch.name, value: branch.id })),
              ],
            },
          ]
        : [],
    [branches, tSafe],
  );

  return (
    <div className="space-y-4">
      <DataTable
        data={filtered}
        columns={columns}
        keyField="id"
        isLoading={isLoading}
        title={tSafe("admin.settings.registers.title", "Registers")}
        description={tSafe(
          "registers.description",
          "The POS terminals of each branch. A device picks the register it stands at; its sessions, receipt numbers and printer are that register's.",
        )}
        actions={actions}
        searchable
        searchPlaceholder={tSafe("registers.searchPlaceholder", "Search registers…")}
        searchValue={searchValue}
        onSearchChange={setSearchValue}
        filters={filters}
        filterValues={{ branch: branchFilter }}
        onFilterChange={(id, value) => {
          if (id === "branch") setBranchFilter(value || ALL_BRANCHES);
        }}
        rowActions={rowActions}
        rowActionsHeader={tSafe("common.actions", "Actions")}
        emptyMessage={tSafe("registers.empty", "No registers yet")}
        emptyIcon={<MonitorSmartphone className="h-10 w-10" />}
        dense
      />
      <RegisterFormDialog
        open={dialogOpen}
        onOpenChange={(open) => {
          setDialogOpen(open);
          if (!open) setEditing(null);
        }}
        register={editing}
        branches={sellingBranches}
        saleNumbering={saleNumbering}
        defaultLocationId={branchFilter !== ALL_BRANCHES ? branchFilter : undefined}
        onSaved={() => {
          setDialogOpen(false);
          setEditing(null);
          void load();
        }}
      />
    </div>
  );
}
