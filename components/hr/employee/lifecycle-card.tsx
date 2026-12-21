"use client";

import { useCallback, useEffect, useState, type ReactNode } from "react";
import { useLocale } from "next-intl";
import { CalendarX2 } from "@/components/icons/i/calendar-x-2";
import { ListChecks } from "@/components/icons/i/list-checks";
import { Loader2 } from "@/components/icons/i/loader-2";
import { RotateCcw } from "@/components/icons/i/rotate-ccw";
import { Undo2 } from "@/components/icons/i/undo-2";
import { UserCheck } from "@/components/icons/i/user-check";
import { useMoney } from "@/components/accounting/accounting-ui";
import type { EmployeeTabProps } from "@/components/hr/hr-tab-props";
import { formatDay, useEmployee } from "@/components/hr/employees/employee-ui";
import { usePayLabels } from "@/components/hr/payroll/pay-ui";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Checkbox } from "@/components/ui/checkbox";
import { toast } from "@/components/ui/toast-notification";
import { hasPermission } from "@/lib/access/permissions";
import { apiClient, describeApiError } from "@/lib/api/client";
import type { ChecklistItemView, EmployeeChecklists } from "@/lib/hr/checklists";
import type { ChecklistList } from "@/lib/hr/hr-values";
import { EndEmploymentDialog, RehireDialog } from "./lifecycle-dialogs";

/**
 * Ending someone's employment and hiring them again, with the checklists
 * (docs/HRM_PLAN.md P33): where their employment stands, the button for the
 * next step, the joining and leaving checklists with who ticked each step,
 * and leave paid out on leaving that no pay run has taken yet.
 */

interface Payout {
  id: string;
  name: string;
  amount: number;
  createdAt: string;
}

function ChecklistBlock({
  list,
  items,
  canTick,
  canStart,
  busy,
  onTick,
  onStart,
}: {
  list: ChecklistList;
  items: ChecklistItemView[];
  canTick: boolean;
  canStart: boolean;
  busy: string | null;
  onTick: (item: ChecklistItemView, done: boolean) => void;
  onStart: (list: ChecklistList) => void;
}): ReactNode {
  const { tSafe } = usePayLabels();
  const locale = useLocale();
  const title = list === "onboarding" ? tSafe("hr.checklists.onboarding", "Joining checklist") : tSafe("hr.checklists.offboarding", "Leaving checklist");
  if (items.length === 0 && !canStart) return null;
  const done = items.filter((item) => item.doneAt).length;
  return (
    <div className="space-y-2" data-testid={`hr-checklist-${list}`}>
      <div className="flex items-center justify-between gap-2">
        <p className="flex items-center gap-2 text-sm font-medium">
          <ListChecks className="h-4 w-4" />
          {title}
        </p>
        {items.length > 0 ? <span className="text-muted-foreground text-xs tabular-nums">{tSafe("hr.checklists.progress", "{done} of {total} done", { done, total: items.length })}</span> : null}
      </div>
      {items.length === 0 ? (
        <Button type="button" variant="outline" size="sm" disabled={busy !== null} onClick={() => onStart(list)}>
          {busy === `start-${list}` ? <Loader2 className="me-2 h-4 w-4 animate-spin" /> : null}
          {tSafe("hr.checklists.add", "Add the checklist")}
        </Button>
      ) : (
        <ul className="space-y-1.5">
          {items.map((item) => (
            <li key={item.id} className="flex items-start gap-2 text-sm">
              <Checkbox
                id={`hr-checklist-${item.id}`}
                className="mt-0.5"
                checked={Boolean(item.doneAt)}
                disabled={!canTick || busy !== null}
                onCheckedChange={(on) => onTick(item, on === true)}
              />
              <label htmlFor={`hr-checklist-${item.id}`} className="flex-1">
                <span className={item.doneAt ? "text-muted-foreground line-through" : undefined}>{item.label}</span>
                {item.doneAt ? (
                  <span className="text-muted-foreground block text-xs">
                    {tSafe("hr.checklists.doneBy", "{name}, {day}", { name: item.doneByName ?? "—", day: formatDay(item.doneAt.slice(0, 10), locale) })}
                  </span>
                ) : null}
              </label>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

export function EmployeeLifecycleCard({ employeeId, permissions, features = [] }: EmployeeTabProps) {
  const { tSafe } = usePayLabels();
  const money = useMoney();
  const locale = useLocale();
  const can = (key: string) => hasPermission(permissions, key);
  const seesPay = hasPermission(permissions, "hr.view_pay");
  const { employee, reload } = useEmployee(employeeId);
  const [checklists, setChecklists] = useState<EmployeeChecklists | null>(null);
  const [payouts, setPayouts] = useState<Payout[]>([]);
  const [busy, setBusy] = useState<string | null>(null);
  const [ending, setEnding] = useState(false);
  const [rehiring, setRehiring] = useState(false);

  const load = useCallback(async () => {
    try {
      const [{ checklists: lists }, payoutAnswer] = await Promise.all([
        apiClient.get<{ checklists: EmployeeChecklists }>(`/api/hr/employees/${employeeId}/checklist`),
        seesPay ? apiClient.get<{ payouts: Payout[] }>(`/api/hr/employees/${employeeId}/end/payouts`) : Promise.resolve({ payouts: [] as Payout[] }),
      ]);
      setChecklists(lists);
      setPayouts(payoutAnswer.payouts);
    } catch (error) {
      toast.error(describeApiError(error, tSafe("hr.checklists.loadFailed", "The checklists could not be loaded")));
    }
  }, [employeeId, seesPay, tSafe]);

  useEffect(() => {
    void load();
  }, [load]);

  if (!employee) return null;
  const canManage = can("hr.manage_employees");
  const leaving = employee.status === "active" && Boolean(employee.endDate);
  const left = employee.status === "ended";

  const tick = async (item: ChecklistItemView, done: boolean) => {
    setBusy(item.id);
    try {
      const { checklists: lists } = await apiClient.patch<{ checklists: EmployeeChecklists }>(`/api/hr/employees/${employeeId}/checklist/${item.id}`, { done });
      setChecklists(lists);
    } catch (error) {
      toast.error(describeApiError(error, tSafe("hr.checklists.saveFailed", "The tick was not saved")));
    } finally {
      setBusy(null);
    }
  };

  const start = async (list: ChecklistList) => {
    setBusy(`start-${list}`);
    try {
      const { checklists: lists } = await apiClient.post<{ checklists: EmployeeChecklists }>(
        `/api/hr/employees/${employeeId}/checklist`,
        { list },
        { headers: { "Idempotency-Key": `checklist-${employeeId}-${list}-${Date.now()}` } },
      );
      setChecklists(lists);
    } catch (error) {
      toast.error(describeApiError(error, tSafe("hr.checklists.saveFailed", "The tick was not saved")));
    } finally {
      setBusy(null);
    }
  };

  const takeBack = async (payout: Payout) => {
    setBusy(payout.id);
    try {
      await apiClient.delete(`/api/hr/employees/${employeeId}/end/payouts/${payout.id}`);
      toast.success(tSafe("hr.lifecycle.payoutTakenBack", "The payout is taken back; the days are in their balance again"));
      await load();
    } catch (error) {
      toast.error(describeApiError(error, tSafe("hr.lifecycle.rehireFailed", "That did not work")));
    } finally {
      setBusy(null);
    }
  };

  // The rest of the file (status on the Overview, the shifts, leave) reads the change after a reload.
  const done = () => {
    void reload();
    window.location.reload();
  };

  return (
    <Card data-testid="hr-lifecycle-card">
      <CardHeader>
        <CardTitle className="flex items-center gap-2">
          <UserCheck className="h-4 w-4" />
          {tSafe("hr.lifecycle.title", "Employment")}
          {left ? (
            <Badge variant="secondary">{tSafe("hr.lifecycle.left", "Left")}</Badge>
          ) : leaving ? (
            <Badge variant="outline" className="border-amber-300 text-amber-800 dark:text-amber-300">
              {tSafe("hr.lifecycle.leaving", "Leaving")}
            </Badge>
          ) : null}
        </CardTitle>
        <CardDescription>
          {left
            ? tSafe("hr.lifecycle.leftOn", "Left on {day}: {reason}", { day: formatDay(employee.endDate, locale), reason: employee.endReason ?? "—" })
            : leaving
              ? tSafe("hr.lifecycle.leavingOn", "Last working day {day}: {reason}", { day: formatDay(employee.endDate, locale), reason: employee.endReason ?? "—" })
              : tSafe("hr.lifecycle.since", "Employed since {day}.", { day: formatDay(employee.hireDate, locale) })}
        </CardDescription>
      </CardHeader>
      <CardContent className="space-y-4">
        {employee.endNote ? <p className="text-muted-foreground text-sm whitespace-pre-line">{employee.endNote}</p> : null}
        {canManage ? (
          <div className="flex flex-wrap gap-2">
            {!employee.endDate ? (
              <Button type="button" variant="outline" onClick={() => setEnding(true)} data-testid="hr-end-employment">
                <CalendarX2 className="me-2 h-4 w-4" />
                {tSafe("hr.lifecycle.endTitle", "End employment")}
              </Button>
            ) : null}
            {leaving ? (
              <Button type="button" variant="outline" onClick={() => setRehiring(true)} data-testid="hr-withdraw-end">
                <Undo2 className="me-2 h-4 w-4" />
                {tSafe("hr.lifecycle.withdrawTitle", "Keep them on")}
              </Button>
            ) : null}
            {left ? (
              <Button type="button" variant="outline" onClick={() => setRehiring(true)} data-testid="hr-rehire">
                <RotateCcw className="me-2 h-4 w-4" />
                {tSafe("hr.lifecycle.rehireTitle", "Hire again")}
              </Button>
            ) : null}
          </div>
        ) : null}

        {payouts.length > 0 ? (
          <div className="space-y-1.5" data-testid="hr-leave-payouts">
            <p className="text-sm font-medium">{tSafe("hr.lifecycle.payouts", "Leave paid out on the next pay run")}</p>
            {payouts.map((payout) => (
              <div key={payout.id} className="flex items-center justify-between gap-2 text-sm">
                <span>
                  {payout.name} · <span className="tabular-nums">{money(payout.amount)}</span>
                </span>
                {can("hr.run_payroll") ? (
                  <Button type="button" variant="ghost" size="sm" disabled={busy !== null} onClick={() => void takeBack(payout)}>
                    {busy === payout.id ? <Loader2 className="me-2 h-4 w-4 animate-spin" /> : null}
                    {tSafe("hr.lifecycle.takeBack", "Take back")}
                  </Button>
                ) : null}
              </div>
            ))}
          </div>
        ) : null}

        {checklists ? (
          <div className="space-y-4">
            <ChecklistBlock
              list="onboarding"
              items={checklists.onboarding}
              canTick={checklists.canTick}
              canStart={checklists.canStart.onboarding}
              busy={busy}
              onTick={(item, on) => void tick(item, on)}
              onStart={(list) => void start(list)}
            />
            <ChecklistBlock
              list="offboarding"
              items={checklists.offboarding}
              canTick={checklists.canTick}
              canStart={checklists.canStart.offboarding && Boolean(employee.endDate)}
              busy={busy}
              onTick={(item, on) => void tick(item, on)}
              onStart={(list) => void start(list)}
            />
          </div>
        ) : null}
      </CardContent>

      <EndEmploymentDialog
        employeeId={employeeId}
        version={employee.version}
        open={ending}
        onOpenChange={setEnding}
        onDone={done}
        statutory={features.includes("pf") || features.includes("gratuity")}
      />
      <RehireDialog
        employeeId={employeeId}
        version={employee.version}
        left={left}
        endDate={employee.endDate}
        open={rehiring}
        onOpenChange={setRehiring}
        onDone={done}
      />
    </Card>
  );
}
