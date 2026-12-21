"use client";

import { useState } from "react";
import { useTranslations } from "next-intl";
import { Loader2 } from "@/components/icons/i/loader-2";
import { Plus } from "@/components/icons/i/plus";
import { Trash2 } from "@/components/icons/i/trash-2";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Switch } from "@/components/ui/switch";
import { toast } from "@/components/ui/toast-notification";
import { useConfirmation } from "@/components/ui/confirmation-dialog";
import { generateId } from "@/components/catalog/option-helpers";
import { useFallbackTranslator } from "@/hooks/use-fallback-translator";
import { apiClient, describeApiError } from "@/lib/api/client";
import type { DepartmentView } from "@/lib/hr/departments";

/**
 * Employees → Departments (docs/HRM_PLAN.md P6): a short list, kept by hand.
 * A department can be renamed, retired (kept on the files that name it,
 * offered to nobody new) or removed (those files then have none).
 */
export function DepartmentsDialog({
  open,
  onOpenChange,
  departments,
  canManage,
  onChanged,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  departments: readonly DepartmentView[];
  canManage: boolean;
  onChanged: () => Promise<void> | void;
}) {
  const tSafe = useFallbackTranslator(useTranslations());
  const { confirm } = useConfirmation();
  const [name, setName] = useState("");
  const [busy, setBusy] = useState<string | null>(null);
  const [names, setNames] = useState<Record<string, string>>({});

  const run = async (key: string, action: () => Promise<unknown>, failed: string) => {
    setBusy(key);
    try {
      await action();
      await onChanged();
      return true;
    } catch (error) {
      toast.error(describeApiError(error, failed));
      return false;
    } finally {
      setBusy(null);
    }
  };

  const add = async () => {
    if (!name.trim()) return;
    const done = await run(
      "add",
      () => apiClient.post("/api/hr/departments", { name: name.trim() }, { headers: { "Idempotency-Key": `department-${generateId()}` } }),
      tSafe("hr.employees.departments.saveFailed", "The department was not saved"),
    );
    if (done) setName("");
  };

  const rename = (department: DepartmentView) => {
    const next = (names[department.id] ?? department.name).trim();
    if (!next || next === department.name) return;
    void run(
      department.id,
      () => apiClient.patch(`/api/hr/departments/${department.id}`, { name: next }, { headers: { "Idempotency-Key": `department-${generateId()}` } }),
      tSafe("hr.employees.departments.saveFailed", "The department was not saved"),
    );
  };

  const remove = async (department: DepartmentView) => {
    const sure = await confirm({
      title: tSafe("hr.employees.departments.removeTitle", "Remove {name}?", { name: department.name }),
      description:
        department.employees > 0
          ? tSafe("hr.employees.departments.removeInUse", "{count, plural, one {# person is} other {# people are}} in it: they will have no department.", {
              count: department.employees,
            })
          : tSafe("hr.employees.departments.removeEmpty", "Nobody is in it."),
      confirmText: tSafe("hr.employees.departments.remove", "Remove"),
      cancelText: tSafe("common.cancel", "Cancel"),
      variant: "destructive",
    });
    if (!sure) return;
    await run(department.id, () => apiClient.delete(`/api/hr/departments/${department.id}`), tSafe("hr.employees.departments.removeFailed", "The department was not removed"));
  };

  return (
    <Dialog open={open} onOpenChange={(next) => (busy ? undefined : onOpenChange(next))}>
      <DialogContent className="max-h-[90vh] overflow-y-auto sm:max-w-lg" data-testid="hr-departments-dialog">
        <DialogHeader>
          <DialogTitle>{tSafe("hr.employees.departments.title", "Departments")}</DialogTitle>
          <DialogDescription>
            {tSafe("hr.employees.departments.hint", "Group people by where they work in the shop. A retired department stays on the files that name it.")}
          </DialogDescription>
        </DialogHeader>
        {canManage ? (
          <form
            className="flex gap-2"
            onSubmit={(event) => {
              event.preventDefault();
              void add();
            }}
          >
            <Input
              value={name}
              maxLength={80}
              placeholder={tSafe("hr.employees.departments.placeholder", "e.g. Front, Store, Delivery")}
              onChange={(event) => setName(event.target.value)}
            />
            <Button type="submit" disabled={busy !== null || !name.trim()}>
              {busy === "add" ? <Loader2 className="me-2 h-4 w-4 animate-spin" /> : <Plus className="me-2 h-4 w-4" />}
              {tSafe("hr.employees.departments.add", "Add")}
            </Button>
          </form>
        ) : null}
        {departments.length === 0 ? (
          <p className="text-muted-foreground py-4 text-center text-sm">{tSafe("hr.employees.departments.empty", "No departments yet.")}</p>
        ) : (
          <ul className="divide-y rounded-lg border">
            {departments.map((department) => (
              <li key={department.id} className="flex flex-wrap items-center gap-2 p-2">
                <Input
                  className="min-w-0 flex-1"
                  value={names[department.id] ?? department.name}
                  maxLength={80}
                  disabled={!canManage || busy !== null}
                  aria-label={tSafe("hr.employees.departments.name", "Name")}
                  onChange={(event) => setNames((current) => ({ ...current, [department.id]: event.target.value }))}
                  onBlur={() => rename(department)}
                />
                <Badge variant="outline">
                  {tSafe("hr.employees.departments.people", "{count, plural, one {# person} other {# people}}", { count: department.employees })}
                </Badge>
                {canManage ? (
                  <>
                    <label className="flex items-center gap-1.5 text-xs">
                      <Switch
                        checked={department.isActive}
                        disabled={busy !== null}
                        onCheckedChange={(on) =>
                          void run(
                            department.id,
                            () =>
                              apiClient.patch(`/api/hr/departments/${department.id}`, { isActive: on }, { headers: { "Idempotency-Key": `department-${generateId()}` } }),
                            tSafe("hr.employees.departments.saveFailed", "The department was not saved"),
                          )
                        }
                      />
                      {tSafe("hr.employees.departments.inUse", "Offered")}
                    </label>
                    <Button
                      type="button"
                      variant="ghost"
                      size="icon"
                      disabled={busy !== null}
                      aria-label={tSafe("hr.employees.departments.remove", "Remove")}
                      onClick={() => void remove(department)}
                    >
                      <Trash2 className="h-4 w-4" />
                    </Button>
                  </>
                ) : null}
              </li>
            ))}
          </ul>
        )}
      </DialogContent>
    </Dialog>
  );
}
