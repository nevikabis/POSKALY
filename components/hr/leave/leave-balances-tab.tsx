"use client";

import { useCallback, useEffect, useState } from "react";
import { SlidersHorizontal } from "@/components/icons/i/sliders-horizontal";
import { TableFrame } from "@/components/common/table-frame";
import { Button } from "@/components/ui/button";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Skeleton } from "@/components/ui/skeleton";
import { TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { toast } from "@/components/ui/toast-notification";
import Link from "@/components/language/link";
import { apiClient } from "@/lib/api/client";
import type { LeaveBalanceCell, LeaveBalanceRow } from "@/lib/hr/leave-requests";
import { LeaveAdjustDialog } from "./leave-adjust-dialog";
import { ColourDot, useLeaveText, type LeaveSetup, type LeaveText } from "./leave-ui";

/** One balance: what is left, and under it what was taken and what waits for a decision. */
export function BalanceFigure({ cell, text }: { cell: LeaveBalanceCell; text: LeaveText }) {
  const { tSafe } = text;
  return (
    <div className="text-right">
      <div className={cell.limited ? (cell.balance < 0 ? "font-semibold tabular-nums text-rose-600 dark:text-rose-400" : "font-semibold tabular-nums") : "text-muted-foreground"}>
        {cell.limited ? cell.balance : tSafe("hr.leave.noLimit", "No limit")}
      </div>
      <div className="text-xs text-muted-foreground tabular-nums">
        {tSafe("hr.leave.balances.taken", "{days} taken", { days: cell.taken })}
        {cell.pending > 0 ? ` · ${tSafe("hr.leave.balances.pending", "{days} pending", { days: cell.pending })}` : ""}
      </div>
    </div>
  );
}

/**
 * HR → Leave → Balances (P20): each person's days left this leave year, per
 * type, with what they took and what waits for a decision. Read through the
 * server's `ensureLeaveGrants`, so the grants are there even when the daily
 * job never ran. A manager changes a balance by hand, with a reason.
 */
export function LeaveBalancesTab({ setup, canManage }: { setup: LeaveSetup; canManage: boolean }) {
  const text = useLeaveText();
  const { tSafe } = text;
  const [location, setLocation] = useState("all");
  const [rows, setRows] = useState<LeaveBalanceRow[] | null>(null);
  const [adjusting, setAdjusting] = useState<{ id: string; name: string } | null>(null);
  const types = setup.types.filter((type) => type.isActive);

  const load = useCallback(async () => {
    try {
      const data = await apiClient.get<{ balances: LeaveBalanceRow[] }>("/api/hr/leave/balances", { query: { location: location === "all" ? undefined : location } });
      setRows(data.balances);
    } catch (error) {
      toast.error(text.error(error));
      setRows([]);
    }
  }, [location, text]);

  useEffect(() => {
    void load();
  }, [load]);

  return (
    <div className="space-y-3" data-testid="leave-balances">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <p className="text-sm text-muted-foreground">
          {tSafe("hr.leave.balances.hint", "Days left in each person's current leave year. Pending requests are not taken off yet.")}
        </p>
        {setup.branches.length > 1 ? (
          <Select value={location} onValueChange={setLocation}>
            <SelectTrigger className="w-48" aria-label={tSafe("hr.leave.list.branch", "Branch")}>
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value="all">{tSafe("hr.leave.list.allBranches", "All branches")}</SelectItem>
              {setup.branches.map((branch) => (
                <SelectItem key={branch.id} value={branch.id}>
                  {branch.name}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        ) : null}
      </div>
      {types.length === 0 ? (
        <p className="rounded-md border border-dashed p-6 text-center text-sm text-muted-foreground">
          {tSafe("hr.leave.types.none", "No leave types yet. Add them under Types.")}
        </p>
      ) : rows === null ? (
        <Skeleton className="h-40 w-full" />
      ) : rows.length === 0 ? (
        <p className="rounded-md border border-dashed p-6 text-center text-sm text-muted-foreground">{tSafe("hr.leave.balances.nobody", "Nobody here.")}</p>
      ) : (
        <TableFrame>
          <TableHeader>
            <TableRow>
              <TableHead>{tSafe("hr.leave.request.employee", "Employee")}</TableHead>
              {types.map((type) => (
                <TableHead key={type.id} className="text-right">
                  <span className="inline-flex items-center gap-1.5">
                    <ColourDot colour={type.colour} />
                    {type.name}
                  </span>
                </TableHead>
              ))}
              {canManage ? <TableHead className="w-0" /> : null}
            </TableRow>
          </TableHeader>
          <TableBody>
            {rows.map((row) => (
              <TableRow key={row.employeeId}>
                <TableCell>
                  <Link href={`/hr/employees/${row.employeeId}?tab=leave`} className="font-medium hover:underline">
                    {row.employeeName}
                  </Link>
                  <div className="text-xs text-muted-foreground">
                    {row.employeeCode}
                    {row.locationName ? ` · ${row.locationName}` : ""} · {text.range(row.year.start, row.year.end)}
                  </div>
                </TableCell>
                {types.map((type) => {
                  const cell = row.types.find((entry) => entry.leaveTypeId === type.id);
                  return <TableCell key={type.id}>{cell ? <BalanceFigure cell={cell} text={text} /> : null}</TableCell>;
                })}
                {canManage ? (
                  <TableCell className="text-right">
                    <Button type="button" variant="ghost" size="sm" onClick={() => setAdjusting({ id: row.employeeId, name: row.employeeName })}>
                      <SlidersHorizontal className="mr-1.5 h-4 w-4" />
                      {tSafe("hr.leave.adjust.open", "Change")}
                    </Button>
                  </TableCell>
                ) : null}
              </TableRow>
            ))}
          </TableBody>
        </TableFrame>
      )}
      <LeaveAdjustDialog employee={adjusting} types={setup.types} onOpenChange={(open) => !open && setAdjusting(null)} onSaved={() => void load()} />
    </div>
  );
}
