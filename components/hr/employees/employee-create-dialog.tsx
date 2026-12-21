"use client";

import { useState } from "react";
import { useTranslations } from "next-intl";
import { Loader2 } from "@/components/icons/i/loader-2";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { toast } from "@/components/ui/toast-notification";
import { generateId } from "@/components/catalog/option-helpers";
import { useFallbackTranslator } from "@/hooks/use-fallback-translator";
import { apiClient, describeApiError } from "@/lib/api/client";
import type { DepartmentView } from "@/lib/hr/departments";
import type { EmployeeView } from "@/lib/hr/employee-view";
import type { LocationRow } from "@/lib/locations/locations";
import { EmployeeWorkFields, workChanges, type WorkForm } from "./employee-form";

function today(): string {
  const now = new Date();
  return `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, "0")}-${String(now.getDate()).padStart(2, "0")}`;
}

function blankForm(homeLocationId: string): WorkForm {
  return {
    code: "",
    name: "",
    legalGivenName: "",
    legalFamilyName: "",
    phone: "",
    email: "",
    jobTitle: "",
    departmentId: "",
    managerId: "",
    managerLabel: "",
    homeLocationId,
    otherLocationIds: [],
    employmentType: "full_time",
    hireDate: today(),
    payFrequency: "monthly",
    workDays: [1, 2, 3, 4, 5],
    overtimeEligible: true,
    emergencyName: "",
    emergencyPhone: "",
    emergencyRelation: "",
  };
}

/**
 * Employees → Add employee (docs/HRM_PLAN.md §4.2): someone without a login, a
 * cleaner or a packer. A name, a home branch and a start date; the rest is
 * filled in on their file. A login can be given later from the file.
 */
export function EmployeeCreateDialog({
  open,
  onOpenChange,
  branches,
  departments,
  onCreated,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  branches: readonly LocationRow[];
  departments: readonly DepartmentView[];
  onCreated: (employee: EmployeeView) => void;
}) {
  const tSafe = useFallbackTranslator(useTranslations());
  const [form, setForm] = useState<WorkForm>(() => blankForm(branches[0]?.id ?? ""));
  const [requestKey, setRequestKey] = useState(() => `employee-${generateId()}`);
  const [saving, setSaving] = useState(false);
  const home = form.homeLocationId || branches.find((branch) => branch.isDefault)?.id || branches[0]?.id || "";
  const valid = form.name.trim() && home && form.hireDate;

  const close = (next: boolean) => {
    if (saving) return;
    if (!next) {
      setForm(blankForm(branches[0]?.id ?? ""));
      setRequestKey(`employee-${generateId()}`);
    }
    onOpenChange(next);
  };

  const submit = async () => {
    if (!valid) return;
    setSaving(true);
    try {
      const body = workChanges({ ...form, homeLocationId: home }, null);
      if (!form.code.trim()) delete body.code;
      const { employee } = await apiClient.post<{ employee: EmployeeView }>("/api/hr/employees", body, { headers: { "Idempotency-Key": requestKey } });
      toast.success(tSafe("hr.employees.created", "{name} was added as {code}", { name: employee.name, code: employee.code }));
      setSaving(false);
      close(false);
      onCreated(employee);
    } catch (error) {
      toast.error(describeApiError(error, tSafe("hr.employees.createFailed", "The employee was not added")));
      setSaving(false);
    }
  };

  return (
    <Dialog open={open} onOpenChange={close}>
      <DialogContent className="max-h-[90vh] overflow-y-auto sm:max-w-2xl" data-testid="hr-employee-create">
        <DialogHeader>
          <DialogTitle>{tSafe("hr.employees.add", "Add employee")}</DialogTitle>
          <DialogDescription>
            {tSafe("hr.employees.addHint", "Someone without a login: they clock in with their own PIN. You can give them a login later from their file.")}
          </DialogDescription>
        </DialogHeader>
        <EmployeeWorkFields
          form={{ ...form, homeLocationId: home }}
          onChange={setForm}
          branches={branches}
          departments={departments}
          disabled={saving}
          section="essentials"
          idPrefix="new-employee"
        />
        <DialogFooter>
          <Button type="button" variant="outline" disabled={saving} onClick={() => close(false)}>
            {tSafe("common.cancel", "Cancel")}
          </Button>
          <Button type="button" disabled={saving || !valid} onClick={() => void submit()}>
            {saving ? <Loader2 className="me-2 h-4 w-4 animate-spin" /> : null}
            {tSafe("hr.employees.add", "Add employee")}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
