"use client";

import { useEffect, useMemo, useState } from "react";
import { useTranslations } from "next-intl";
import { DateField } from "@/components/ui/date-field";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { SearchableSelect } from "@/components/ui/searchable-select";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Switch } from "@/components/ui/switch";
import { useFallbackTranslator } from "@/hooks/use-fallback-translator";
import { apiClient } from "@/lib/api/client";
import type { DepartmentView } from "@/lib/hr/departments";
import type { EmployeeListResult } from "@/lib/hr/employees";
import type { EmployeeView } from "@/lib/hr/employee-view";
import type { EmploymentType, PayFrequency } from "@/lib/hr/hr-values";
import type { LocationRow } from "@/lib/locations/locations";
import { EMPLOYMENT_TYPE_OPTIONS, PAY_FREQUENCY_OPTIONS, employmentTypeLabel, payFrequencyLabel, text, weekdayLabel } from "./employee-ui";

/**
 * The work tier of an HR file as a form (docs/HRM_PLAN.md P4, P6): who they
 * are, where and how they work, and who to call in an emergency. The add
 * dialog shows the essentials; the file's Overview shows all of it.
 */
export interface WorkForm {
  code: string;
  name: string;
  legalGivenName: string;
  legalFamilyName: string;
  phone: string;
  email: string;
  jobTitle: string;
  departmentId: string;
  managerId: string;
  managerLabel: string;
  homeLocationId: string;
  otherLocationIds: string[];
  employmentType: EmploymentType;
  hireDate: string;
  payFrequency: PayFrequency;
  workDays: number[];
  overtimeEligible: boolean;
  emergencyName: string;
  emergencyPhone: string;
  emergencyRelation: string;
}

export function workFormOf(employee: EmployeeView): WorkForm {
  return {
    code: employee.code,
    name: employee.name,
    legalGivenName: text(employee.legalGivenName),
    legalFamilyName: text(employee.legalFamilyName),
    phone: text(employee.phone),
    email: text(employee.email),
    jobTitle: text(employee.jobTitle),
    departmentId: text(employee.departmentId),
    managerId: text(employee.managerId),
    managerLabel: employee.manager ? `${employee.manager.name} · ${employee.manager.code}` : "",
    homeLocationId: employee.homeLocationId,
    otherLocationIds: employee.otherLocationIds,
    employmentType: employee.employmentType,
    hireDate: employee.hireDate,
    payFrequency: employee.payFrequency,
    workDays: [...employee.workDays],
    overtimeEligible: employee.overtimeEligible,
    emergencyName: text(employee.emergencyName),
    emergencyPhone: text(employee.emergencyPhone),
    emergencyRelation: text(employee.emergencyRelation),
  };
}

/** The request body of the fields that differ from `base` (all of them without a base). */
export function workChanges(form: WorkForm, base: WorkForm | null): Record<string, unknown> {
  const body: Record<string, unknown> = {
    code: form.code.trim(),
    name: form.name.trim(),
    legalGivenName: form.legalGivenName.trim() || null,
    legalFamilyName: form.legalFamilyName.trim() || null,
    phone: form.phone.trim() || null,
    email: form.email.trim() || null,
    jobTitle: form.jobTitle.trim() || null,
    departmentId: form.departmentId || null,
    managerId: form.managerId || null,
    homeLocationId: form.homeLocationId,
    otherLocationIds: form.otherLocationIds.filter((id) => id !== form.homeLocationId),
    employmentType: form.employmentType,
    hireDate: form.hireDate,
    payFrequency: form.payFrequency,
    workDays: [...form.workDays].sort(),
    overtimeEligible: form.overtimeEligible,
    emergencyName: form.emergencyName.trim() || null,
    emergencyPhone: form.emergencyPhone.trim() || null,
    emergencyRelation: form.emergencyRelation.trim() || null,
  };
  if (!base) return body;
  const was = workChanges(base, null);
  return Object.fromEntries(Object.entries(body).filter(([key, value]) => JSON.stringify(value) !== JSON.stringify(was[key])));
}

type Section = "essentials" | "all";

export function EmployeeWorkFields({
  form,
  onChange,
  branches,
  departments,
  disabled,
  section = "all",
  employeeId,
  hasLogin = false,
  idPrefix = "employee",
}: {
  form: WorkForm;
  onChange: (next: WorkForm) => void;
  branches: readonly LocationRow[];
  departments: readonly DepartmentView[];
  disabled?: boolean;
  section?: Section;
  /** The file being edited: left out of "reports to". */
  employeeId?: string;
  /** Their email is their login's then (P2). */
  hasLogin?: boolean;
  idPrefix?: string;
}) {
  const tSafe = useFallbackTranslator(useTranslations());
  const set = <K extends keyof WorkForm>(key: K, value: WorkForm[K]) => onChange({ ...form, [key]: value });
  const id = (name: string) => `${idPrefix}-${name}`;
  const liveDepartments = departments.filter((department) => department.isActive || department.id === form.departmentId);

  // Who they may report to: searched on the server, so a big team is not read whole.
  const [managerQuery, setManagerQuery] = useState("");
  const [managers, setManagers] = useState<Array<{ value: string; label: string }>>([]);
  useEffect(() => {
    if (section !== "all") return;
    const timer = setTimeout(() => {
      void apiClient
        .get<EmployeeListResult>("/api/hr/employees", { query: { search: managerQuery || undefined, status: "active", limit: 30 } })
        .then((result) =>
          setManagers(result.items.filter((row) => row.id !== employeeId).map((row) => ({ value: row.id, label: `${row.name} · ${row.code}` }))),
        )
        .catch(() => setManagers([]));
    }, 250);
    return () => clearTimeout(timer);
  }, [employeeId, managerQuery, section]);
  const managerOptions = useMemo(() => {
    const none = { value: "none", label: tSafe("hr.employees.fields.noManager", "Nobody") };
    const current = form.managerId && !managers.some((option) => option.value === form.managerId) ? [{ value: form.managerId, label: form.managerLabel }] : [];
    return [none, ...current, ...managers];
  }, [form.managerId, form.managerLabel, managers, tSafe]);

  const toggleBranch = (branchId: string, on: boolean) =>
    set("otherLocationIds", on ? [...form.otherLocationIds, branchId] : form.otherLocationIds.filter((other) => other !== branchId));
  const toggleDay = (day: number, on: boolean) => set("workDays", on ? [...form.workDays, day] : form.workDays.filter((other) => other !== day));

  return (
    <div className="grid gap-4 sm:grid-cols-2">
      <div className="grid gap-1.5">
        <Label htmlFor={id("name")} required>{tSafe("hr.employees.fields.name", "Name")}</Label>
        <Input id={id("name")} value={form.name} maxLength={100} disabled={disabled} onChange={(event) => set("name", event.target.value)} />
      </div>
      <div className="grid gap-1.5">
        <Label htmlFor={id("code")} required>{tSafe("hr.employees.fields.code", "Employee number")}</Label>
        <Input
          id={id("code")}
          value={form.code}
          maxLength={40}
          dir="ltr"
          disabled={disabled}
          placeholder={tSafe("hr.employees.fields.codeAuto", "Given automatically")}
          onChange={(event) => set("code", event.target.value)}
        />
      </div>
      {section === "all" ? (
        <>
          <div className="grid gap-1.5">
            <Label htmlFor={id("given")}>{tSafe("hr.employees.fields.legalGivenName", "Legal given name")}</Label>
            <Input id={id("given")} value={form.legalGivenName} maxLength={100} disabled={disabled} onChange={(event) => set("legalGivenName", event.target.value)} />
          </div>
          <div className="grid gap-1.5">
            <Label htmlFor={id("family")}>{tSafe("hr.employees.fields.legalFamilyName", "Legal family name")}</Label>
            <Input id={id("family")} value={form.legalFamilyName} maxLength={100} disabled={disabled} onChange={(event) => set("legalFamilyName", event.target.value)} />
          </div>
        </>
      ) : null}
      <div className="grid gap-1.5">
        <Label htmlFor={id("phone")}>{tSafe("hr.employees.fields.phone", "Mobile number")}</Label>
        <Input
          id={id("phone")}
          type="tel"
          inputMode="tel"
          dir="ltr"
          value={form.phone}
          maxLength={40}
          disabled={disabled}
          onChange={(event) => set("phone", event.target.value)}
        />
      </div>
      {hasLogin ? null : (
        <div className="grid gap-1.5">
          <Label htmlFor={id("email")}>{tSafe("hr.employees.fields.email", "Email (optional)")}</Label>
          <Input id={id("email")} type="email" value={form.email} maxLength={254} disabled={disabled} onChange={(event) => set("email", event.target.value)} />
        </div>
      )}
      <div className="grid gap-1.5">
        <Label htmlFor={id("title")}>{tSafe("hr.employees.fields.jobTitle", "Job title")}</Label>
        <Input
          id={id("title")}
          value={form.jobTitle}
          maxLength={80}
          disabled={disabled}
          placeholder={tSafe("hr.employees.fields.jobTitlePlaceholder", "e.g. Cleaner")}
          onChange={(event) => set("jobTitle", event.target.value)}
        />
      </div>
      <div className="grid gap-1.5">
        <Label htmlFor={id("department")}>{tSafe("hr.employees.fields.department", "Department")}</Label>
        <Select value={form.departmentId || "none"} onValueChange={(value) => set("departmentId", value === "none" ? "" : value)} disabled={disabled}>
          <SelectTrigger id={id("department")} className="w-full">
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            <SelectItem value="none">{tSafe("hr.employees.fields.noDepartment", "No department")}</SelectItem>
            {liveDepartments.map((department) => (
              <SelectItem key={department.id} value={department.id}>
                {department.name}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
      </div>
      <div className="grid gap-1.5">
        <Label htmlFor={id("home")} required>{tSafe("hr.employees.fields.homeBranch", "Home branch")}</Label>
        <Select value={form.homeLocationId} onValueChange={(value) => set("homeLocationId", value)} disabled={disabled}>
          <SelectTrigger id={id("home")} className="w-full">
            <SelectValue placeholder={tSafe("hr.employees.fields.pickBranch", "Pick a branch")} />
          </SelectTrigger>
          <SelectContent>
            {branches.map((branch) => (
              <SelectItem key={branch.id} value={branch.id}>
                {branch.name}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
      </div>
      <div className="grid gap-1.5">
        <Label htmlFor={id("hired")} required>{tSafe("hr.employees.fields.hireDate", "Started on")}</Label>
        <DateField id={id("hired")} value={form.hireDate} yearPicker onChange={(value) => set("hireDate", value)} disabled={disabled} />
      </div>
      <div className="grid gap-1.5">
        <Label htmlFor={id("type")}>{tSafe("hr.employees.fields.employmentType", "Employment")}</Label>
        <Select value={form.employmentType} onValueChange={(value) => set("employmentType", value as EmploymentType)} disabled={disabled}>
          <SelectTrigger id={id("type")} className="w-full">
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            {EMPLOYMENT_TYPE_OPTIONS.map((type) => (
              <SelectItem key={type} value={type}>
                {employmentTypeLabel(tSafe, type)}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
      </div>
      <div className="grid gap-1.5">
        <Label htmlFor={id("frequency")}>{tSafe("hr.employees.fields.payFrequency", "Paid")}</Label>
        <Select value={form.payFrequency} onValueChange={(value) => set("payFrequency", value as PayFrequency)} disabled={disabled}>
          <SelectTrigger id={id("frequency")} className="w-full">
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            {PAY_FREQUENCY_OPTIONS.map((frequency) => (
              <SelectItem key={frequency} value={frequency}>
                {payFrequencyLabel(tSafe, frequency)}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
      </div>
      {section === "all" ? (
        <>
          <div className="grid gap-1.5">
            <Label htmlFor={id("manager")}>{tSafe("hr.employees.fields.manager", "Reports to")}</Label>
            <SearchableSelect
              id={id("manager")}
              options={managerOptions}
              value={form.managerId || "none"}
              disabled={disabled}
              onSearch={setManagerQuery}
              searchPlaceholder={tSafe("hr.employees.search", "Search by name, number or phone")}
              emptyText={tSafe("hr.employees.empty", "No employees found")}
              onValueChange={(value) => {
                const option = managerOptions.find((entry) => entry.value === value);
                onChange({ ...form, managerId: value === "none" ? "" : value, managerLabel: value === "none" ? "" : (option?.label ?? "") });
              }}
            />
          </div>
          <fieldset className="grid gap-1.5 sm:col-span-2">
            <legend className="mb-1.5 text-sm font-medium">{tSafe("hr.employees.fields.otherBranches", "Also works at")}</legend>
            <div className="flex flex-wrap gap-x-5 gap-y-2">
              {branches
                .filter((branch) => branch.id !== form.homeLocationId)
                .map((branch) => (
                  <label key={branch.id} className="flex items-center gap-2 text-sm">
                    <input
                      type="checkbox"
                      className="accent-primary size-4"
                      checked={form.otherLocationIds.includes(branch.id)}
                      disabled={disabled}
                      onChange={(event) => toggleBranch(branch.id, event.target.checked)}
                    />
                    {branch.name}
                  </label>
                ))}
            </div>
          </fieldset>
          <fieldset className="grid gap-1.5 sm:col-span-2">
            <legend className="mb-1.5 text-sm font-medium">{tSafe("hr.employees.fields.workDays", "Usual work days")}</legend>
            <div className="flex flex-wrap gap-x-4 gap-y-2">
              {[1, 2, 3, 4, 5, 6, 0].map((day) => (
                <label key={day} className="flex items-center gap-2 text-sm">
                  <input
                    type="checkbox"
                    className="accent-primary size-4"
                    checked={form.workDays.includes(day)}
                    disabled={disabled}
                    onChange={(event) => toggleDay(day, event.target.checked)}
                  />
                  {weekdayLabel(tSafe, day)}
                </label>
              ))}
            </div>
          </fieldset>
          <div className="flex items-center justify-between gap-3 rounded-lg border p-3 sm:col-span-2">
            <div>
              <Label htmlFor={id("overtime")}>{tSafe("hr.employees.fields.overtimeEligible", "Paid overtime")}</Label>
              <p className="text-muted-foreground text-xs">
                {tSafe("hr.employees.fields.overtimeHint", "Counts once overtime is switched on in Settings → HR.")}
              </p>
            </div>
            <Switch id={id("overtime")} checked={form.overtimeEligible} disabled={disabled} onCheckedChange={(on) => set("overtimeEligible", on)} />
          </div>
          <div className="grid gap-4 sm:col-span-2 sm:grid-cols-3">
            <div className="grid gap-1.5">
              <Label htmlFor={id("emergency-name")}>{tSafe("hr.employees.fields.emergencyName", "Emergency contact")}</Label>
              <Input id={id("emergency-name")} value={form.emergencyName} maxLength={100} disabled={disabled} onChange={(event) => set("emergencyName", event.target.value)} />
            </div>
            <div className="grid gap-1.5">
              <Label htmlFor={id("emergency-phone")}>{tSafe("hr.employees.fields.emergencyPhone", "Their phone")}</Label>
              <Input
                id={id("emergency-phone")}
                type="tel"
                dir="ltr"
                value={form.emergencyPhone}
                maxLength={40}
                disabled={disabled}
                onChange={(event) => set("emergencyPhone", event.target.value)}
              />
            </div>
            <div className="grid gap-1.5">
              <Label htmlFor={id("emergency-relation")}>{tSafe("hr.employees.fields.emergencyRelation", "Relation")}</Label>
              <Input
                id={id("emergency-relation")}
                value={form.emergencyRelation}
                maxLength={60}
                disabled={disabled}
                placeholder={tSafe("hr.employees.fields.emergencyRelationPlaceholder", "e.g. Mother")}
                onChange={(event) => set("emergencyRelation", event.target.value)}
              />
            </div>
          </div>
        </>
      ) : null}
    </div>
  );
}
