"use client";

import { useEffect, useState } from "react";
import { useTranslations } from "next-intl";
import { Loader2 } from "@/components/icons/i/loader-2";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Label } from "@/components/ui/label";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { toast } from "@/components/ui/toast-notification";
import { useFallbackTranslator } from "@/hooks/use-fallback-translator";
import { apiClient, describeApiError } from "@/lib/api/client";
import type { CustomerGroupRow } from "@/lib/customers/customer-types";

const NO_GROUP = "none";

/**
 * Deleting a group that still has customers (gap B): its customers are moved
 * to another group, or to No group, and the group deleted — one request, one
 * transaction (`DELETE /api/customer-groups/:id?moveTo=`).
 */
export function CustomerGroupDeleteDialog({
  group,
  groups,
  onClose,
  onDeleted,
}: {
  /** The group being deleted; null: closed. */
  group: CustomerGroupRow | null;
  groups: CustomerGroupRow[];
  onClose: () => void;
  onDeleted: () => void | Promise<void>;
}) {
  const tSafe = useFallbackTranslator(useTranslations());
  const [moveTo, setMoveTo] = useState(NO_GROUP);
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    if (group) setMoveTo(NO_GROUP);
  }, [group]);

  const others = groups.filter((entry) => entry.id !== group?.id);

  const submit = async () => {
    if (!group) return;
    setSaving(true);
    try {
      await apiClient.delete(`/api/customer-groups/${group.id}`, { query: { moveTo } });
      toast.success(tSafe("customers.groups.deletedMoved", "Group deleted; its {count} customers were moved", { count: group.customerCount }));
      onClose();
      await onDeleted();
    } catch (error) {
      toast.error(describeApiError(error, tSafe("customers.groups.deleteFailed", "The group was not deleted")));
    } finally {
      setSaving(false);
    }
  };

  return (
    <Dialog open={group !== null} onOpenChange={(next) => (next || saving ? null : onClose())}>
      <DialogContent className="grid-cols-1" data-testid="customer-group-delete-dialog">
        <DialogHeader>
          <DialogTitle>{tSafe("customers.groups.deleteTitle", "Delete the group {name}?", { name: group?.name ?? "" })}</DialogTitle>
          <DialogDescription>
            {tSafe("customers.groups.deleteMoveDescription", "{count} customers are in this group. Move them, then delete it.", {
              count: group?.customerCount ?? 0,
            })}
          </DialogDescription>
        </DialogHeader>
        <div className="grid gap-1.5 py-2">
          <Label htmlFor="customer-group-move-to">{tSafe("customers.groups.moveTo", "Move its customers to")}</Label>
          <Select value={moveTo} onValueChange={setMoveTo}>
            <SelectTrigger id="customer-group-move-to" className="w-full">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value={NO_GROUP}>{tSafe("customers.noGroup", "No group")}</SelectItem>
              {others.map((entry) => (
                <SelectItem key={entry.id} value={entry.id}>
                  {entry.name}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        </div>
        <DialogFooter>
          <Button type="button" variant="outline" disabled={saving} onClick={onClose}>
            {tSafe("common.cancel", "Cancel")}
          </Button>
          <Button type="button" variant="destructive" disabled={saving} onClick={() => void submit()}>
            {saving ? <Loader2 className="h-4 w-4 animate-spin" /> : null}
            {tSafe("customers.groups.moveAndDelete", "Move {count} customers and delete", { count: group?.customerCount ?? 0 })}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
