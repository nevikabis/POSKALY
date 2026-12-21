"use client";

import { useCallback, useEffect, useState } from "react";
import { useTranslations } from "next-intl";
import { ExternalLink } from "@/components/icons/i/external-link";
import { Loader2 } from "@/components/icons/i/loader-2";
import { Pencil } from "@/components/icons/i/pencil";
import { Plus } from "@/components/icons/i/plus";
import { Trash2 } from "@/components/icons/i/trash-2";
import { Users } from "@/components/icons/i/users";
import { buildAdminCommerceTableHeader } from "@/components/common/admin-commerce-table-header";
import { DataTable, type DataTableAction, type DataTableColumn } from "@/components/ui/data-table";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { NumberInput } from "@/components/ui/number-input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { toast } from "@/components/ui/toast-notification";
import { useConfirmation } from "@/components/ui/confirmation-dialog";
import { useFallbackTranslator } from "@/hooks/use-fallback-translator";
import { apiClient, describeApiError } from "@/lib/api/client";
import type { CustomerGroupRow } from "@/lib/customers/customer-types";
import type { BadgeColour } from "@/lib/marketing/marketing-values";
import { BadgeColourPicker, ColourBadge } from "./badge-colour-picker";
import { CustomerGroupDeleteDialog } from "./customer-group-delete-dialog";

/**
 * Customer groups: labels like Wholesale or Staff that the customer list
 * filters by and the reports group by, with a price discount for their
 * customers (set by `customers.manage_credit`; a product's own group price
 * wins over it, lib/customers/group-pricing.ts). A group with customers in it is not
 * deleted; they are moved to another group first. Its badge takes one of the
 * fixed colours (docs/CRM_PLAN.md P8), grey when none is picked.
 */
export function CustomerGroupsContent({
  canEdit,
  canDelete,
  canManageCredit = false,
}: {
  canEdit: boolean;
  canDelete: boolean;
  /** `customers.manage_credit`: may set a group's price discount (the server refuses it otherwise). */
  canManageCredit?: boolean;
}) {
  const tSafe = useFallbackTranslator(useTranslations());
  const { confirm } = useConfirmation();
  const [groups, setGroups] = useState<CustomerGroupRow[]>([]);
  const [isLoading, setIsLoading] = useState(true);
  const [editing, setEditing] = useState<CustomerGroupRow | "new" | null>(null);
  const [name, setName] = useState("");
  const [description, setDescription] = useState("");
  const [discountPercent, setDiscountPercent] = useState(0);
  const [colour, setColour] = useState<BadgeColour | null>(null);
  const [saving, setSaving] = useState(false);
  const [deleting, setDeleting] = useState<CustomerGroupRow | null>(null);

  const load = useCallback(async () => {
    setIsLoading(true);
    try {
      setGroups((await apiClient.get<{ groups: CustomerGroupRow[] }>("/api/customer-groups")).groups);
    } catch (error) {
      toast.error(describeApiError(error, tSafe("customers.groups.loadFailed", "Groups could not be loaded")));
    } finally {
      setIsLoading(false);
    }
  }, [tSafe]);

  useEffect(() => {
    void load();
  }, [load]);

  const open = (group: CustomerGroupRow | "new") => {
    setEditing(group);
    setName(group === "new" ? "" : group.name);
    setDescription(group === "new" ? "" : group.description);
    setDiscountPercent(group === "new" ? 0 : group.discountPercent);
    setColour(group === "new" ? null : group.colour);
  };

  const save = async () => {
    if (!editing || !name.trim()) return;
    setSaving(true);
    try {
      // The discount is sent only by someone who may set it: for anyone else it stays as stored.
      const body = { name: name.trim(), description: description.trim(), colour, ...(canManageCredit ? { discountPercent } : {}) };
      if (editing === "new") await apiClient.post("/api/customer-groups", body);
      else await apiClient.patch(`/api/customer-groups/${editing.id}`, body);
      toast.success(tSafe("customers.groups.saved", "Group saved"));
      setEditing(null);
      await load();
    } catch (error) {
      toast.error(describeApiError(error, tSafe("customers.groups.saveFailed", "The group was not saved")));
    } finally {
      setSaving(false);
    }
  };

  const remove = useCallback(
    async (group: CustomerGroupRow) => {
      // Customers in it (gap B): moved somewhere first, in the same request.
      if (group.customerCount > 0) {
        setDeleting(group);
        return;
      }
      const confirmed = await confirm({
        title: tSafe("customers.groups.deleteTitle", "Delete the group {name}?", { name: group.name }),
        description: tSafe("customers.groups.deleteDescription", "Only a group with nobody in it can be deleted."),
        confirmText: tSafe("customers.delete", "Delete"),
        cancelText: tSafe("common.cancel", "Cancel"),
        variant: "destructive",
      });
      if (!confirmed) return;
      try {
        await apiClient.delete(`/api/customer-groups/${group.id}`);
        toast.success(tSafe("customers.groups.deleted", "Group deleted"));
        await load();
      } catch (error) {
        toast.error(describeApiError(error, tSafe("customers.groups.deleteFailed", "The group was not deleted")));
      }
    },
    [confirm, load, tSafe],
  );

  const columns: DataTableColumn<CustomerGroupRow>[] = [
    {
      id: "name",
      header: tSafe("customers.groups.name", "Group"),
      cell: (row) => (
        <div className="min-w-0">
          <ColourBadge colour={row.colour} className="text-sm">
            {row.name}
          </ColourBadge>
          {row.description ? <span className="text-muted-foreground block truncate text-xs">{row.description}</span> : null}
        </div>
      ),
    },
    {
      id: "discount",
      header: tSafe("customers.groups.discountColumn", "Price discount"),
      className: "w-[140px] text-end",
      headerClassName: "text-end",
      cell: (row) =>
        row.discountPercent > 0 ? (
          <span className="text-sm tabular-nums">−{row.discountPercent}%</span>
        ) : (
          <span className="text-muted-foreground text-sm">{tSafe("customers.groups.noDiscount", "None")}</span>
        ),
    },
    {
      id: "customers",
      header: tSafe("customers.groups.customers", "Customers"),
      className: "w-[140px] text-end",
      headerClassName: "text-end",
      cell: (row) => <span className="text-sm tabular-nums">{row.customerCount}</span>,
    },
  ];

  const rowActions = (row: CustomerGroupRow): DataTableAction[] => [
    {
      id: "customers",
      next: true,
      label: tSafe("customers.groups.viewCustomers", "View customers"),
      icon: <ExternalLink className="h-4 w-4" />,
      href: `/customers?groupId=${row.id}`,
    },
    ...(canEdit
      ? [{ id: "edit", label: tSafe("customers.groups.edit", "Edit"), icon: <Pencil className="h-4 w-4" />, onClick: () => open(row) }]
      : []),
    ...(canDelete
      ? [
          {
            id: "delete",
            label: tSafe("customers.delete", "Delete"),
            icon: <Trash2 className="h-4 w-4" />,
            variant: "destructive" as const,
            // Moving its customers edits them: without that permission they are moved by hand first.
            disabled: row.customerCount > 0 && !canEdit,
            hint: row.customerCount > 0 && !canEdit ? tSafe("customers.groups.notEmpty", "Move its customers first") : undefined,
            onClick: () => void remove(row),
          },
        ]
      : []),
  ];

  // The customer list's own header and look (docs/CRM_PLAN.md §14 U1).
  const tableHeader = buildAdminCommerceTableHeader({
    title: tSafe("customers.groups.title", "Customer groups"),
    addAction: canEdit
      ? { id: "add", label: tSafe("customers.groups.add", "Add group"), icon: <Plus className="h-4 w-4" />, onClick: () => open("new") }
      : undefined,
  });

  return (
    <>
      <DataTable
        data={groups}
        columns={columns}
        keyField="id"
        isLoading={isLoading}
        {...tableHeader}
        rowActions={rowActions}
        rowActionsHeader={tSafe("customers.columns.actions", "Actions")}
        emptyMessage={tSafe("customers.groups.empty", "No groups yet. Wholesale, Staff or VIP are common ones.")}
        emptyIcon={<Users className="h-10 w-10" />}
      />
      <Dialog open={editing !== null} onOpenChange={(next) => (next ? null : setEditing(null))}>
        <DialogContent className="grid-cols-1">
          <DialogHeader>
            <DialogTitle>
              {editing === "new" ? tSafe("customers.groups.add", "Add group") : tSafe("customers.groups.edit", "Edit")}
            </DialogTitle>
            <DialogDescription>{tSafe("customers.groups.hint", "A group's name is unique, whatever its case.")}</DialogDescription>
          </DialogHeader>
          <div className="grid gap-4 py-2">
            <div className="grid gap-1.5">
              <Label htmlFor="group-name" required>{tSafe("customers.groups.name", "Group")}</Label>
              <Input id="group-name" value={name} maxLength={60} onChange={(event) => setName(event.target.value)} />
            </div>
            <div className="grid gap-1.5">
              <Label htmlFor="group-description">{tSafe("customers.groups.description", "Description")}</Label>
              <Textarea id="group-description" rows={2} value={description} maxLength={300} onChange={(event) => setDescription(event.target.value)} />
            </div>
            <div className="grid gap-1.5">
              <Label htmlFor="group-colour">{tSafe("customers.marketing.groupColour", "Badge colour")}</Label>
              <BadgeColourPicker id="group-colour" value={colour} onChange={setColour} />
              <div className="flex items-center gap-2">
                <span className="text-muted-foreground text-xs">{tSafe("customers.marketing.groupColourPreview", "Shown as")}</span>
                <ColourBadge colour={colour}>{name.trim() || tSafe("customers.groups.name", "Group")}</ColourBadge>
              </div>
              <p className="text-muted-foreground text-xs">
                {tSafe(
                  "customers.marketing.groupColourHint",
                  "Staff see the group's badge beside the customer's name. Customers never see it.",
                )}
              </p>
            </div>
            <div className="grid gap-1.5">
              <Label htmlFor="group-discount">{tSafe("customers.groups.discountLabel", "Price discount for this group, %")}</Label>
              <NumberInput
                id="group-discount"
                value={discountPercent}
                min={0}
                max={100}
                step={0.01}
                whenEmpty={0}
                normalize={(value) => Math.round(value * 100) / 100}
                onValueChange={(value) => setDiscountPercent(value ?? 0)}
                disabled={!canManageCredit}
                className="max-w-[10rem] text-end"
              />
              <p className="text-muted-foreground text-xs">
                {canManageCredit
                  ? tSafe(
                      "customers.groups.discountHint",
                      "Its customers pay this much less than the shelf price, at the POS and on invoices. A product's own price for the group wins over it.",
                    )
                  : tSafe("customers.groups.discountLocked", "Only someone who may set credit terms can change a group's price discount.")}
              </p>
            </div>
          </div>
          <DialogFooter>
            <Button type="button" variant="secondary" onClick={() => setEditing(null)}>
              {tSafe("common.cancel", "Cancel")}
            </Button>
            <Button type="button" disabled={saving || !name.trim()} onClick={() => void save()}>
              {saving ? <Loader2 className="h-4 w-4 animate-spin" /> : null}
              {tSafe("common.save", "Save")}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
      <CustomerGroupDeleteDialog group={deleting} groups={groups} onClose={() => setDeleting(null)} onDeleted={load} />
    </>
  );
}
