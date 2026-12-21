"use client";

import { useCallback, useEffect, useState } from "react";
import { CalendarPlus } from "@/components/icons/i/calendar-plus";
import { SlidersHorizontal } from "@/components/icons/i/sliders-horizontal";
import { StatStrip, StatStripCell, StatStripSkeleton } from "@/components/common/stat-strip";
import { TableFrame } from "@/components/common/table-frame";
import type { EmployeeTabProps } from "@/components/hr/hr-tab-props";
import { LeaveAdjustDialog } from "@/components/hr/leave/leave-adjust-dialog";
import { LeaveDecisionDialog } from "@/components/hr/leave/leave-decision-dialog";
import { LeaveRequestDialog } from "@/components/hr/leave/leave-request-dialog";
import { ColourDot, LeaveStatusBadge, useLeaveSetup, useLeaveText } from "@/components/hr/leave/leave-ui";
import { Button } from "@/components/ui/button";
import { TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { toast } from "@/components/ui/toast-notification";
import { hasPermission } from "@/lib/access/permissions";
import { apiClient } from "@/lib/api/client";
import type { LeaveBalanceRow, LeaveRequestView } from "@/lib/hr/leave-requests";

/**
 * An employee's leave (§6.3 W1-C item 4): this leave year's balance of each
 * type, with what was taken and what waits; every request, newest first,
 * each opening to approve, refuse or cancel; and, for `hr.manage_leave`,
 * leave entered for them and their balance changed by hand.
 */
export function EmployeeLeaveTab({ employeeId, permissions }: EmployeeTabProps) {
  const text = useLeaveText();
  const { tSafe } = text;
  const { setup } = useLeaveSetup();
  const canManage = hasPermission(permissions, "hr.manage_leave");
  const [data, setData] = useState<{ balances: LeaveBalanceRow | null; requests: LeaveRequestView[] } | null>(null);
  const [opened, setOpened] = useState<string | null>(null);
  const [entering, setEntering] = useState(false);
  const [adjusting, setAdjusting] = useState(false);

  const load = useCallback(async () => {
    try {
      setData(await apiClient.get<{ balances: LeaveBalanceRow | null; requests: LeaveRequestView[] }>(`/api/hr/leave/employees/${employeeId}`));
    } catch (error) {
      toast.error(text.error(error));
    }
  }, [employeeId, text]);

  useEffect(() => {
    void load();
  }, [load]);

  const types = setup?.types.filter((type) => type.isActive) ?? [];
  const balances = data?.balances;
  const name = balances?.employeeName ?? "";

  return (
    <div className="space-y-4" data-testid="employee-leave">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <p className="text-sm text-muted-foreground">
          {balances ? tSafe("hr.leave.employee.year", "Leave year {range}", { range: text.range(balances.year.start, balances.year.end) }) : null}
        </p>
        {canManage && setup ? (
          <div className="flex flex-wrap gap-2">
            <Button type="button" variant="outline" size="sm" onClick={() => setAdjusting(true)} disabled={!balances}>
              <SlidersHorizontal className="mr-1.5 h-4 w-4" />
              {tSafe("hr.leave.adjust.title", "Change a balance")}
            </Button>
            <Button type="button" size="sm" onClick={() => setEntering(true)}>
              <CalendarPlus className="mr-1.5 h-4 w-4" />
              {tSafe("hr.leave.request.title", "Enter leave")}
            </Button>
          </div>
        ) : null}
      </div>

      {!data || !setup ? (
        <StatStripSkeleton items={3} />
      ) : types.length === 0 ? (
        <p className="rounded-md border border-dashed p-4 text-center text-sm text-muted-foreground">{tSafe("hr.leave.types.noneHere", "No leave types yet. They are added on HR → Leave.")}</p>
      ) : (
        <StatStrip>
          {types.map((type) => {
            const cell = balances?.types.find((entry) => entry.leaveTypeId === type.id);
            return (
              <StatStripCell
                key={type.id}
                label={type.name}
                value={cell?.limited ? text.days(cell.balance) : tSafe("hr.leave.noLimit", "No limit")}
                tone={cell?.limited && cell.balance < 0 ? "rose" : undefined}
                hint={
                  cell
                    ? `${tSafe("hr.leave.balances.taken", "{days} taken", { days: cell.taken })}${cell.pending > 0 ? ` · ${tSafe("hr.leave.balances.pending", "{days} pending", { days: cell.pending })}` : ""}`
                    : undefined
                }
              />
            );
          })}
        </StatStrip>
      )}

      {data ? (
        data.requests.length === 0 ? (
          <p className="rounded-md border border-dashed p-6 text-center text-sm text-muted-foreground">{tSafe("hr.leave.employee.none", "No leave requests yet.")}</p>
        ) : (
          <TableFrame>
            <TableHeader>
              <TableRow>
                <TableHead>{tSafe("hr.leave.decision.when", "When")}</TableHead>
                <TableHead>{tSafe("hr.leave.request.type", "Leave type")}</TableHead>
                <TableHead className="text-right">{tSafe("hr.leave.list.days", "Days")}</TableHead>
                <TableHead>{tSafe("hr.leave.decision.status", "Status")}</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {data.requests.map((request) => (
                <TableRow key={request.id} className="cursor-pointer" onClick={() => setOpened(request.id)}>
                  <TableCell className="whitespace-nowrap">{text.range(request.fromDay, request.toDay)}</TableCell>
                  <TableCell>
                    <span className="flex items-center gap-2">
                      <ColourDot colour={request.colour} />
                      {request.leaveTypeName}
                    </span>
                  </TableCell>
                  <TableCell className="text-right tabular-nums">{request.days}</TableCell>
                  <TableCell>
                    <LeaveStatusBadge status={request.status} />
                  </TableCell>
                </TableRow>
              ))}
            </TableBody>
          </TableFrame>
        )
      ) : null}

      <LeaveDecisionDialog requestId={opened} onOpenChange={(open) => !open && setOpened(null)} canManage={canManage} onDone={() => void load()} />
      {canManage && setup ? (
        <>
          <LeaveRequestDialog open={entering} onOpenChange={setEntering} setup={setup} employeeId={employeeId} onSaved={() => void load()} />
          <LeaveAdjustDialog
            employee={adjusting ? { id: employeeId, name } : null}
            types={setup.types}
            onOpenChange={(open) => !open && setAdjusting(false)}
            onSaved={() => void load()}
          />
        </>
      ) : null}
    </div>
  );
}
