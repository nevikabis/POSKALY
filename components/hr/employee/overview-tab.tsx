"use client";

import { useEffect, useMemo, useState } from "react";
import { useLocale, useTranslations } from "next-intl";
import { KeyRound } from "@/components/icons/i/key-round";
import { Link2 } from "@/components/icons/i/link-2";
import { Loader2 } from "@/components/icons/i/loader-2";
import { UserPlus } from "@/components/icons/i/user-plus";
import Link from "@/components/language/link";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Label } from "@/components/ui/label";
import { SearchableSelect } from "@/components/ui/searchable-select";
import { toast } from "@/components/ui/toast-notification";
import { DetailFormSkeleton } from "@/components/common/detail-form-skeleton";
import { StickySaveFooter } from "@/components/settings/sections/sticky-save-footer";
import { generateId } from "@/components/catalog/option-helpers";
import type { EmployeeTabProps } from "@/components/hr/hr-tab-props";
import { EmployeeWorkFields, workChanges, workFormOf, type WorkForm } from "@/components/hr/employees/employee-form";
import { formatDay, useEmployee, useEmployeeLookups } from "@/components/hr/employees/employee-ui";
import { useFallbackTranslator } from "@/hooks/use-fallback-translator";
import { hasPermission } from "@/lib/access/permissions";
import { apiClient, ApiClientError, describeApiError } from "@/lib/api/client";
import type { EmployeeView } from "@/lib/hr/employee-view";

/**
 * An employee's work details (docs/HRM_PLAN.md P4, P6, §4.2): who they are,
 * where and how they work, who they report to, the emergency contact, and
 * their login: "Give a login" opens the Team's Add person with the file's
 * details filled in; "Link an existing login" joins a login whose own HR file
 * is empty.
 */
export function EmployeeOverviewTab({ employeeId, permissions }: EmployeeTabProps) {
  const tSafe = useFallbackTranslator(useTranslations());
  const locale = useLocale();
  const can = (key: string) => hasPermission(permissions, key);
  const canManage = can("hr.manage_employees");
  const { employee, setEmployee, failed } = useEmployee(employeeId);
  const { branches, departments } = useEmployeeLookups();
  const [form, setForm] = useState<WorkForm | null>(null);
  const [saving, setSaving] = useState(false);
  const [linking, setLinking] = useState(false);

  const base = useMemo(() => (employee ? workFormOf(employee) : null), [employee]);
  useEffect(() => {
    if (base) setForm(base);
  }, [base]);

  if (failed) return <p className="text-muted-foreground py-12 text-center">{failed}</p>;
  if (!employee || !form || !base) return <DetailFormSkeleton cards={2} />;

  const changes = workChanges(form, base);
  const changed = Object.keys(changes).length > 0;

  const save = async () => {
    setSaving(true);
    try {
      const { employee: next } = await apiClient.patch<{ employee: EmployeeView }>(
        `/api/hr/employees/${employee.id}`,
        { ...changes, version: employee.version },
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
    <div className="space-y-4" data-testid="hr-employee-overview">
      {/* The number, department, branch, type and start are in the file's header now; a left file says when (S-C-8). */}
      {employee.endDate ? (
        <p className="text-small text-ink-2">{tSafe("hr.employees.leftOn", "Left on {day}", { day: formatDay(employee.endDate, locale) })}</p>
      ) : null}

      <div className="grid gap-4 lg:grid-cols-3">
        <Card className="lg:col-span-2">
          <CardHeader>
            <CardTitle>{tSafe("hr.employees.sections.work", "Work details")}</CardTitle>
            {employee.login ? (
              <CardDescription>
                {tSafe("hr.employees.sections.workLoginHint", "Name, phone and job title are their login's too: a change here shows on the Team page.")}
              </CardDescription>
            ) : null}
          </CardHeader>
          <CardContent className="space-y-4">
            <EmployeeWorkFields
              form={form}
              onChange={setForm}
              branches={branches}
              departments={departments}
              disabled={!canManage || saving}
              employeeId={employee.id}
              hasLogin={Boolean(employee.login)}
            />
          </CardContent>
        </Card>

        <Card>
          <CardHeader>
            <CardTitle className="flex items-center gap-2">
              <KeyRound className="h-4 w-4" />
              {tSafe("hr.employees.login.title", "Login")}
            </CardTitle>
            <CardDescription>
              {employee.login
                ? tSafe("hr.employees.login.linked", "Signs in as {email}.", { email: employee.login.email })
                : tSafe("hr.employees.login.noneHint", "No login: they clock in with their own PIN and see nothing else.")}
            </CardDescription>
          </CardHeader>
          <CardContent className="flex flex-col gap-2">
            {employee.login ? (
              can("staff.view") ? (
                <Button asChild variant="outline">
                  <Link href={`/staff/${employee.login.id}`}>{tSafe("hr.employees.login.openTeam", "Open on the Team page")}</Link>
                </Button>
              ) : null
            ) : (
              <>
                {canManage && can("staff.create") ? (
                  <Button asChild data-testid="hr-give-login">
                    <Link href={`/staff/new?employee=${employee.id}`}>
                      <UserPlus className="me-2 h-4 w-4" />
                      {tSafe("hr.employees.login.give", "Give a login")}
                    </Link>
                  </Button>
                ) : null}
                {canManage && can("staff.edit") ? (
                  <Button type="button" variant="outline" onClick={() => setLinking(true)} data-testid="hr-link-login">
                    <Link2 className="me-2 h-4 w-4" />
                    {tSafe("hr.employees.login.link", "Link an existing login")}
                  </Button>
                ) : null}
              </>
            )}
          </CardContent>
        </Card>
      </div>

      {canManage ? (
        <StickySaveFooter
          label={tSafe("common.save", "Save")}
          isSaving={saving}
          isDirty={changed}
          disabled={!form.name.trim() || !form.code.trim()}
          onSave={save}
          onDiscard={() => setForm(base)}
        />
      ) : null}

      <LinkLoginDialog open={linking} onOpenChange={setLinking} employee={employee} onLinked={setEmployee} />
    </div>
  );
}

interface StaffOption {
  id: string;
  name: string;
  email: string;
}

/** Picks a Team login to join this file; refused when that login's own file has records (§4.2). */
function LinkLoginDialog({
  open,
  onOpenChange,
  employee,
  onLinked,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  employee: EmployeeView;
  onLinked: (employee: EmployeeView) => void;
}) {
  const tSafe = useFallbackTranslator(useTranslations());
  const [query, setQuery] = useState("");
  const [options, setOptions] = useState<StaffOption[]>([]);
  const [userId, setUserId] = useState("");
  const [saving, setSaving] = useState(false);
  const [blockedBy, setBlockedBy] = useState<{ employeeId: string; code: string } | null>(null);

  useEffect(() => {
    if (!open) return;
    const timer = setTimeout(() => {
      void apiClient
        .get<{ items: StaffOption[] }>("/api/staff", { query: { search: query || undefined, limit: 30 } })
        .then((result) => setOptions(result.items))
        .catch(() => setOptions([]));
    }, 250);
    return () => clearTimeout(timer);
  }, [open, query]);

  const link = async () => {
    setSaving(true);
    setBlockedBy(null);
    try {
      const { employee: next } = await apiClient.post<{ employee: EmployeeView }>(
        `/api/hr/employees/${employee.id}/link-login`,
        { userId },
        { headers: { "Idempotency-Key": `link-${generateId()}` } },
      );
      toast.success(tSafe("hr.employees.login.linkedDone", "{name} can now sign in with that login", { name: next.name }));
      onLinked(next);
      onOpenChange(false);
    } catch (error) {
      const details = error instanceof ApiClientError ? (error.details as { employeeId?: string; code?: string } | undefined) : undefined;
      if (details?.employeeId && details.code) setBlockedBy({ employeeId: details.employeeId, code: details.code });
      else toast.error(describeApiError(error, tSafe("hr.employees.login.linkFailed", "The login was not linked")));
    } finally {
      setSaving(false);
    }
  };

  return (
    <Dialog open={open} onOpenChange={(next) => (saving ? undefined : onOpenChange(next))}>
      <DialogContent className="sm:max-w-md">
        <DialogHeader>
          <DialogTitle>{tSafe("hr.employees.login.link", "Link an existing login")}</DialogTitle>
          <DialogDescription>
            {tSafe(
              "hr.employees.login.linkHint",
              "Only a login whose own HR file is empty: no hours, leave, pay or notes. That empty file is removed and the login joins this one.",
            )}
          </DialogDescription>
        </DialogHeader>
        <div className="grid gap-1.5">
          <Label htmlFor="hr-link-login-user" required>{tSafe("hr.employees.login.pick", "Login")}</Label>
          <SearchableSelect
            id="hr-link-login-user"
            modal
            options={options.map((option) => ({ value: option.id, label: `${option.name} · ${option.email}` }))}
            value={userId}
            onValueChange={setUserId}
            onSearch={setQuery}
            placeholder={tSafe("hr.employees.login.pickPlaceholder", "Search the team")}
            searchPlaceholder={tSafe("hr.employees.login.pickPlaceholder", "Search the team")}
          />
        </div>
        {blockedBy ? (
          <p className="text-destructive text-sm" role="alert">
            {tSafe("hr.employees.login.hasRecords", "That login has its own HR file with records on it ({code}).", { code: blockedBy.code })}{" "}
            <Link className="underline" href={`/hr/employees/${blockedBy.employeeId}`}>
              {tSafe("hr.employees.login.openOther", "Open that file")}
            </Link>
          </p>
        ) : null}
        <DialogFooter>
          <Button type="button" variant="outline" disabled={saving} onClick={() => onOpenChange(false)}>
            {tSafe("common.cancel", "Cancel")}
          </Button>
          <Button type="button" disabled={saving || !userId} onClick={() => void link()}>
            {saving ? <Loader2 className="me-2 h-4 w-4 animate-spin" /> : null}
            {tSafe("hr.employees.login.linkConfirm", "Link")}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
