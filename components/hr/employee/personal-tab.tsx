"use client";

import { useEffect, useState } from "react";
import { useTranslations } from "next-intl";
import { Loader2 } from "@/components/icons/i/loader-2";
import { Lock } from "@/components/icons/i/lock";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { DateField } from "@/components/ui/date-field";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { toast } from "@/components/ui/toast-notification";
import { DetailFormSkeleton } from "@/components/common/detail-form-skeleton";
import { generateId } from "@/components/catalog/option-helpers";
import type { EmployeeTabProps } from "@/components/hr/hr-tab-props";
import { text, useEmployee } from "@/components/hr/employees/employee-ui";
import { useFallbackTranslator } from "@/hooks/use-fallback-translator";
import { hasPermission } from "@/lib/access/permissions";
import { apiClient, describeApiError } from "@/lib/api/client";
import type { EmployeeView } from "@/lib/hr/employee-view";

interface PersonalForm {
  dateOfBirth: string;
  address: string;
  nationalId: string;
}

function personalOf(employee: EmployeeView): PersonalForm {
  return { dateOfBirth: text(employee.dateOfBirth), address: text(employee.address), nationalId: text(employee.nationalId) };
}

/**
 * An employee's personal details (docs/HRM_PLAN.md P4): date of birth,
 * address and national ID, the private tier. The tab shows only with
 * `hr.view_private`, and the server sends these fields to nobody else; the
 * activity log keeps the ID masked (••••1234).
 */
export function EmployeePersonalTab({ employeeId, permissions }: EmployeeTabProps) {
  const tSafe = useFallbackTranslator(useTranslations());
  const canEdit = hasPermission(permissions, "hr.manage_employees") && hasPermission(permissions, "hr.view_private");
  const { employee, setEmployee, failed } = useEmployee(employeeId);
  const [form, setForm] = useState<PersonalForm | null>(null);
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    if (employee) setForm(personalOf(employee));
  }, [employee]);

  if (failed) return <p className="text-muted-foreground py-12 text-center">{failed}</p>;
  if (!employee || !form) return <DetailFormSkeleton cards={1} />;

  const base = personalOf(employee);
  const changed = (Object.keys(form) as Array<keyof PersonalForm>).filter((key) => form[key].trim() !== base[key]);
  const locked = !canEdit || saving || Boolean(employee.erasedAt);

  const save = async () => {
    setSaving(true);
    try {
      const body = Object.fromEntries(changed.map((key) => [key, form[key].trim() || null]));
      const { employee: next } = await apiClient.patch<{ employee: EmployeeView }>(
        `/api/hr/employees/${employee.id}`,
        { ...body, version: employee.version },
        { headers: { "Idempotency-Key": `employee-${generateId()}` } },
      );
      setEmployee(next);
      toast.success(tSafe("hr.employees.saved", "Saved"));
    } catch (error) {
      toast.error(describeApiError(error, tSafe("hr.employees.saveFailed", "The change was not saved")));
    } finally {
      setSaving(false);
    }
  };

  return (
    <Card className="max-w-2xl" data-testid="hr-employee-personal">
      <CardHeader>
        <CardTitle className="flex items-center gap-2">
          <Lock className="h-4 w-4" />
          {tSafe("hr.employees.sections.personal", "Personal details")}
        </CardTitle>
        <CardDescription>
          {employee.erasedAt
            ? tSafe("hr.employees.personal.erased", "These details were erased.")
            : tSafe("hr.employees.personal.hint", "Seen only by people allowed to see personal details. The activity log never keeps the full ID number.")}
        </CardDescription>
      </CardHeader>
      <CardContent className="grid gap-4 sm:grid-cols-2">
        <div className="grid gap-1.5">
          <Label htmlFor="employee-dob">{tSafe("hr.employees.fields.dateOfBirth", "Date of birth")}</Label>
          <DateField id="employee-dob" value={form.dateOfBirth} yearPicker startMonth={new Date(1930, 0, 1)} disableAfter={new Date()} disabled={locked} onChange={(value) => setForm({ ...form, dateOfBirth: value })} />
        </div>
        <div className="grid gap-1.5">
          <Label htmlFor="employee-national-id">{tSafe("hr.employees.fields.nationalId", "National ID number")}</Label>
          <Input id="employee-national-id" dir="ltr" value={form.nationalId} maxLength={60} disabled={locked} onChange={(event) => setForm({ ...form, nationalId: event.target.value })} />
        </div>
        <div className="grid gap-1.5 sm:col-span-2">
          <Label htmlFor="employee-address">{tSafe("hr.employees.fields.address", "Address")}</Label>
          <Textarea id="employee-address" rows={3} value={form.address} maxLength={500} disabled={locked} onChange={(event) => setForm({ ...form, address: event.target.value })} />
        </div>
        {canEdit && !employee.erasedAt ? (
          <div className="flex justify-end gap-2 sm:col-span-2">
            <Button type="button" variant="outline" disabled={changed.length === 0 || saving} onClick={() => setForm(base)}>
              {tSafe("common.cancel", "Cancel")}
            </Button>
            <Button type="button" disabled={changed.length === 0 || saving} onClick={() => void save()}>
              {saving ? <Loader2 className="me-2 h-4 w-4 animate-spin" /> : null}
              {tSafe("common.save", "Save")}
            </Button>
          </div>
        ) : null}
      </CardContent>
    </Card>
  );
}
