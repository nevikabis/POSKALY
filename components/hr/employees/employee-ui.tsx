"use client";

import { createContext, useCallback, useContext, useEffect, useMemo, useState, type ReactNode } from "react";
import { useTranslations } from "next-intl";
import { Badge } from "@/components/ui/badge";
import { useFallbackTranslator } from "@/hooks/use-fallback-translator";
import { apiClient, describeApiError } from "@/lib/api/client";
import type { DepartmentView } from "@/lib/hr/departments";
import type { EmployeeView } from "@/lib/hr/employee-view";
import { EMPLOYMENT_TYPES, PAY_FREQUENCIES, type EmployeeStatus, type EmploymentType, type PayFrequency } from "@/lib/hr/hr-values";
import type { LocationRow } from "@/lib/locations/locations";

/**
 * What the employee file's screens share (docs/HRM_PLAN.md §6.3 W1-A): the
 * words for the stored values, the branches and departments to pick from,
 * and the file itself, read through its API (which strips what the viewer
 * may not see, P4).
 */

export type Translate = ReturnType<typeof useFallbackTranslator>;

const EMPLOYMENT_TYPE_FALLBACK: Record<EmploymentType, string> = {
  full_time: "Full time",
  part_time: "Part time",
  casual: "Casual",
  contract: "Contract",
};

const PAY_FREQUENCY_FALLBACK: Record<PayFrequency, string> = { monthly: "Monthly", biweekly: "Every two weeks", weekly: "Weekly" };

const WEEKDAY_FALLBACK = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"] as const;

export function employmentTypeLabel(tSafe: Translate, type: EmploymentType): string {
  // i18n-prefix: hr.employees.types.
  return tSafe(`hr.employees.types.${type}`, EMPLOYMENT_TYPE_FALLBACK[type]);
}

export function payFrequencyLabel(tSafe: Translate, frequency: PayFrequency): string {
  // i18n-prefix: hr.employees.frequencies.
  return tSafe(`hr.employees.frequencies.${frequency}`, PAY_FREQUENCY_FALLBACK[frequency]);
}

export function weekdayLabel(tSafe: Translate, day: number): string {
  // i18n-prefix: hr.employees.weekdays.
  return tSafe(`hr.employees.weekdays.d${day}`, WEEKDAY_FALLBACK[day] ?? String(day));
}

export const EMPLOYMENT_TYPE_OPTIONS = EMPLOYMENT_TYPES;
export const PAY_FREQUENCY_OPTIONS = PAY_FREQUENCIES;

export function EmployeeStatusBadge({ status }: { status: EmployeeStatus }) {
  const tSafe = useFallbackTranslator(useTranslations());
  return status === "active" ? (
    <Badge variant="default">{tSafe("hr.employees.status.active", "Employed")}</Badge>
  ) : (
    <Badge variant="secondary">{tSafe("hr.employees.status.ended", "Left")}</Badge>
  );
}

/** The branches the viewer may see, and the departments: the lookups' own fetch (`enabled` false reads nothing). */
function useLookupsSource(enabled: boolean) {
  const tSafe = useFallbackTranslator(useTranslations());
  const [branches, setBranches] = useState<LocationRow[]>([]);
  const [departments, setDepartments] = useState<DepartmentView[]>([]);
  const reloadDepartments = useCallback(async () => {
    const { departments: rows } = await apiClient.get<{ departments: DepartmentView[] }>("/api/hr/departments");
    setDepartments(rows);
  }, []);
  useEffect(() => {
    if (!enabled) return;
    void Promise.all([apiClient.get<{ locations: LocationRow[] }>("/api/locations"), reloadDepartments()])
      .then(([branchData]) => setBranches(branchData.locations))
      .catch((error) => console.error(describeApiError(error, tSafe("hr.employees.loadFailed", "The employees could not be loaded"))));
  }, [enabled, reloadDepartments, tSafe]);
  return { branches, departments, reloadDepartments };
}

/** One HR file, as its API gives it to this viewer: the file's own fetch (`enabled` false reads nothing). */
function useEmployeeSource(employeeId: string, enabled: boolean) {
  const tSafe = useFallbackTranslator(useTranslations());
  const [employee, setEmployee] = useState<EmployeeView | null>(null);
  const [failed, setFailed] = useState<string | null>(null);
  const reload = useCallback(async () => {
    if (!enabled) return;
    try {
      const { employee: next } = await apiClient.get<{ employee: EmployeeView }>(`/api/hr/employees/${employeeId}`);
      setEmployee(next);
      setFailed(null);
    } catch (error) {
      setFailed(describeApiError(error, tSafe("hr.employees.notFound", "This employee was not found.")));
    }
  }, [enabled, employeeId, tSafe]);
  useEffect(() => {
    void reload();
  }, [reload]);
  return { employee, setEmployee, failed, reload };
}

/** What the open employee file shares with its header and tabs, so the file is read once and a change shows everywhere. */
const EmployeeFileContext = createContext<{
  employeeId: string;
  file: ReturnType<typeof useEmployeeSource>;
  lookups: ReturnType<typeof useLookupsSource>;
} | null>(null);

/** Reads the file and the lookups once for everything inside it: the header, the tabs and their cards. */
export function EmployeeFileProvider({ employeeId, children }: { employeeId: string; children: ReactNode }) {
  const file = useEmployeeSource(employeeId, true);
  const lookups = useLookupsSource(true);
  const value = useMemo(() => ({ employeeId, file, lookups }), [employeeId, file, lookups]);
  return <EmployeeFileContext.Provider value={value}>{children}</EmployeeFileContext.Provider>;
}

/** The branches the viewer may see, and the departments, for the pickers. */
export function useEmployeeLookups() {
  const shared = useContext(EmployeeFileContext);
  const own = useLookupsSource(!shared);
  return shared ? shared.lookups : own;
}

/** One HR file, as its API gives it to this viewer; `reload` after a change. Inside an open file it is the file's one copy. */
export function useEmployee(employeeId: string) {
  const shared = useContext(EmployeeFileContext);
  const useShared = shared?.employeeId === employeeId;
  const own = useEmployeeSource(employeeId, !useShared);
  return useShared ? shared.file : own;
}

/** A stored day ("YYYY-MM-DD") in the viewer's words; a day has no clock, so no timezone moves it. */
export function formatDay(day: string | null | undefined, locale: string): string {
  if (!day) return "—";
  const date = new Date(`${day}T00:00:00Z`);
  return Number.isNaN(date.getTime()) ? day : new Intl.DateTimeFormat(locale, { dateStyle: "medium", timeZone: "UTC" }).format(date);
}

/** "" for a blank box, the value otherwise: what a form starts from. */
export function text(value: string | null | undefined): string {
  return value ?? "";
}
