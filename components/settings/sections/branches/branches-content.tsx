"use client";

import { IconTile } from "@/components/common/icon-tile";
import { useCallback, useEffect, useMemo, useState } from "react";
import { useTranslations } from "next-intl";
import { Building2 } from "@/components/icons/i/building-2";
import { Pencil } from "@/components/icons/i/pencil";
import { Plus } from "@/components/icons/i/plus";
import { Star } from "@/components/icons/i/star";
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
import { useFallbackTranslator } from "@/hooks/use-fallback-translator";
import { apiClient, describeApiError } from "@/lib/api/client";
import type { LocationRow } from "@/lib/locations/locations";
import { BranchFormDialog } from "./branch-form-dialog";

const badgeClass = "px-1.5 py-0 text-[10px]";

/**
 * Settings → Branches: every branch of the business (main-app's locations
 * list, ported). The flags each row shows are the exceptions, because the
 * defaults are on: "No till" is the answer to "why is this branch missing
 * from the register picker".
 */
export function BranchesContent({ canAdminister }: { canAdminister: boolean }) {
  const tSafe = useFallbackTranslator(useTranslations());
  const { confirm } = useConfirmation();

  const [branches, setBranches] = useState<LocationRow[]>([]);
  const [taxGroups, setTaxGroups] = useState<Array<{ id: string; name: string }>>([]);
  const [isLoading, setIsLoading] = useState(true);
  const [searchValue, setSearchValue] = useState("");
  const [activeTab, setActiveTab] = useState("all");
  const [dialogOpen, setDialogOpen] = useState(false);
  const [editing, setEditing] = useState<LocationRow | null>(null);

  const load = useCallback(async () => {
    setIsLoading(true);
    try {
      const data = await apiClient.get<{ locations: LocationRow[]; taxGroups: Array<{ id: string; name: string }> }>(
        "/api/locations",
      );
      setBranches(data.locations);
      setTaxGroups(data.taxGroups);
    } catch (error) {
      toast.error(describeApiError(error, tSafe("branches.fetchError", "The branches could not be loaded")));
    } finally {
      setIsLoading(false);
    }
  }, [tSafe]);

  useEffect(() => {
    void load();
  }, [load]);

  const filtered = useMemo(() => {
    let rows = branches;
    if (activeTab === "active") rows = rows.filter((row) => row.isActive);
    else if (activeTab === "inactive") rows = rows.filter((row) => !row.isActive);
    const query = searchValue.trim().toLowerCase();
    if (query) {
      rows = rows.filter(
        (row) =>
          row.name.toLowerCase().includes(query) ||
          row.code.toLowerCase().includes(query) ||
          row.address.toLowerCase().includes(query),
      );
    }
    return rows;
  }, [branches, activeTab, searchValue]);

  const patch = useCallback(
    async (branch: LocationRow, body: Record<string, unknown>, done: string) => {
      try {
        await apiClient.patch(`/api/locations/${branch.id}`, body);
        toast.success(done);
        await load();
      } catch (error) {
        toast.error(describeApiError(error, tSafe("branches.saveError", "The branch was not saved")));
      }
    },
    [load, tSafe],
  );

  const remove = useCallback(
    async (branch: LocationRow) => {
      const confirmed = await confirm({
        title: tSafe("branches.deleteTitle", "Delete branch"),
        description: tSafe(
          "branches.deleteDescription",
          "Delete {name}? Only a branch nothing refers to can be deleted; switch it off to keep its history.",
          { name: branch.name },
        ),
        confirmText: tSafe("common.delete", "Delete"),
        cancelText: tSafe("common.cancel", "Cancel"),
        variant: "destructive",
      });
      if (!confirmed) return;
      try {
        await apiClient.delete(`/api/locations/${branch.id}`);
        toast.success(tSafe("branches.deleted", "Branch deleted"));
        await load();
      } catch (error) {
        toast.error(describeApiError(error, tSafe("branches.deleteError", "The branch was not deleted")));
      }
    },
    [confirm, load, tSafe],
  );

  const columns = useMemo<DataTableColumn<LocationRow>[]>(
    () => [
      {
        id: "name",
        header: tSafe("branches.name", "Name"),
        cell: (row) => (
          <div className="flex min-w-0 items-center gap-2.5">
            <IconTile icon={<Building2 />} size="sm" />
            <div className="min-w-0">
              <div className="flex flex-wrap items-center gap-1.5">
                <span className="text-sm font-medium">{row.name}</span>
                {row.code ? (
                  <Badge variant="outline" className={badgeClass}>
                    {row.code}
                  </Badge>
                ) : null}
                {row.isDefault ? (
                  <Badge variant="secondary" className={badgeClass}>
                    {tSafe("branches.default", "Default")}
                  </Badge>
                ) : null}
              </div>
              {row.address ? (
                <span className="text-muted-foreground line-clamp-1 text-xs">{row.address}</span>
              ) : null}
            </div>
          </div>
        ),
      },
      {
        id: "does",
        header: tSafe("branches.does", "What it does"),
        className: "w-[200px]",
        cell: (row) => (
          <div className="flex flex-wrap items-center gap-1">
            <Badge variant="outline" className={badgeClass}>
              {tSafe("branches.registerCount", "{count, plural, one {# register} other {# registers}}", { count: row.registerCount })}
            </Badge>
            {!row.sellsAtCounter ? (
              <Badge variant="outline" className={badgeClass}>
                {tSafe("branches.noTill", "No POS")}
              </Badge>
            ) : null}
            {!row.stocksInventory ? (
              <Badge variant="outline" className={badgeClass}>
                {/* Kiosk mode: the shelves it sells from, when it names some. */}
                {row.stockFromLocationId
                  ? tSafe("branches.sellsFrom", "Sells from {branch}", {
                      branch: branches.find((other) => other.id === row.stockFromLocationId)?.name ?? "—",
                    })
                  : tSafe("branches.noStock", "No stock")}
              </Badge>
            ) : null}
            {!row.acceptsReturns ? (
              <Badge variant="outline" className={badgeClass}>
                {tSafe("branches.noReturns", "No returns")}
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
              active: { label: tSafe("branches.active", "Active"), variant: "default" },
              inactive: { label: tSafe("branches.inactive", "Inactive"), variant: "secondary" },
            }}
          />
        ),
      },
    ],
    // \`branches\`: a kiosk's badge names the branch it sells from.
    [tSafe, branches],
  );

  const tabs = useMemo(
    () => [
      { id: "all", label: tSafe("common.all", "All"), count: branches.length },
      { id: "active", label: tSafe("branches.active", "Active"), count: branches.filter((row) => row.isActive).length },
      { id: "inactive", label: tSafe("branches.inactive", "Inactive"), count: branches.filter((row) => !row.isActive).length },
    ],
    [branches, tSafe],
  );

  const actions = useMemo<DataTableAction[]>(
    () =>
      canAdminister
        ? [
            {
              id: "add",
              label: tSafe("branches.addBranch", "Add branch"),
              icon: <Plus className="h-4 w-4" />,
              onClick: () => {
                setEditing(null);
                setDialogOpen(true);
              },
            },
          ]
        : [],
    [canAdminister, tSafe],
  );

  const rowActions = useCallback(
    (row: LocationRow): DataTableAction[] => {
      const list: DataTableAction[] = [
        {
          id: "edit",
          label: tSafe("common.edit", "Edit"),
          icon: <Pencil className="h-4 w-4" />,
          onClick: () => {
            setEditing(row);
            setDialogOpen(true);
          },
        },
      ];
      if (canAdminister && !row.isDefault && row.isActive) {
        list.push({
          id: "default",
          label: tSafe("branches.setDefault", "Make default"),
          icon: <Star className="h-4 w-4" />,
          onClick: () => void patch(row, { isDefault: true }, tSafe("branches.defaultMoved", "{name} is the default branch now", { name: row.name })),
        });
      }
      if (!row.isDefault) {
        list.push({
          id: "toggle",
          label: row.isActive ? tSafe("branches.deactivate", "Switch off") : tSafe("branches.activate", "Switch on"),
          icon: row.isActive ? <ToggleLeft className="h-4 w-4" /> : <ToggleRight className="h-4 w-4" />,
          onClick: () =>
            void patch(
              row,
              { isActive: !row.isActive },
              row.isActive ? tSafe("branches.deactivated", "Branch switched off") : tSafe("branches.activated", "Branch switched on"),
            ),
        });
      }
      if (canAdminister && !row.isDefault) {
        list.push({
          id: "delete",
          label: tSafe("common.delete", "Delete"),
          icon: <Trash2 className="h-4 w-4" />,
          variant: "destructive",
          onClick: () => void remove(row),
        });
      }
      return list;
    },
    [canAdminister, patch, remove, tSafe],
  );

  return (
    <div className="space-y-4">
      <DataTable
        data={filtered}
        columns={columns}
        keyField="id"
        isLoading={isLoading}
        title={tSafe("admin.settings.branches.title", "Branches")}
        description={tSafe(
          "branches.description",
          "The shops, kiosks and warehouses of this business. Registers stand at branches; staff may be limited to some of them.",
        )}
        tabs={tabs}
        activeTab={activeTab}
        onTabChange={setActiveTab}
        actions={actions}
        searchable
        searchPlaceholder={tSafe("branches.searchPlaceholder", "Search branches…")}
        searchValue={searchValue}
        onSearchChange={setSearchValue}
        rowActions={rowActions}
        rowActionsHeader={tSafe("common.actions", "Actions")}
        emptyMessage={tSafe("branches.empty", "No branches found")}
        emptyIcon={<Building2 className="h-10 w-10" />}
        dense
      />
      <BranchFormDialog
        open={dialogOpen}
        onOpenChange={(open) => {
          setDialogOpen(open);
          if (!open) setEditing(null);
        }}
        branch={editing}
        taxGroups={taxGroups}
        stockBranches={branches.filter((row) => row.isActive && row.stocksInventory).map((row) => ({ id: row.id, name: row.name }))}
        canAdminister={canAdminister}
        onSaved={() => {
          setDialogOpen(false);
          setEditing(null);
          void load();
        }}
      />
    </div>
  );
}
