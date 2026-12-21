"use client";

import { useCallback, useEffect, useMemo, useState, type ReactNode } from "react";
import { Loader2 } from "@/components/icons/i/loader-2";
import { useTranslations } from "next-intl";
import Link from "@/components/language/link";
import { PERIOD_FIELD_TRIGGER, PeriodPicker, presetOfDays, type DayPreset, type DayRange } from "@/components/common/period-picker";
import { StatStrip, StatStripCell } from "@/components/common/stat-strip";
import { TableFrame } from "@/components/common/table-frame";
import type { EmployeeTabProps } from "@/components/hr/hr-tab-props";
import { COLOUR_SWATCH, useDayFormat, useHoursFormat } from "@/components/hr/roster/roster-ui";
import { Badge } from "@/components/ui/badge";
import { TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { useFallbackTranslator } from "@/hooks/use-fallback-translator";
import { apiClient, describeApiError } from "@/lib/api/client";
import { addDays } from "@/lib/dates/business-time";
import type { EmployeeShiftRow } from "@/lib/hr/roster";
import { paidMinutes, shiftTimeText } from "@/lib/hr/roster-rules";
import { cn } from "@/lib/utils";

interface ShiftsAnswer {
  from: string;
  to: string;
  today: string;
  weekStart: string;
  shifts: EmployeeShiftRow[];
}

/** The period presets: around this week, as a roster is read. */
function shiftPresets(today: string, weekStart: string, label: (key: string, fallback: string) => string): DayPreset[] {
  return [
    { id: "thisWeek", label: label("hr.roster.shiftsTab.thisWeek", "This week"), from: weekStart, to: addDays(weekStart, 6) },
    { id: "nextWeek", label: label("hr.roster.shiftsTab.nextWeek", "Next week"), from: addDays(weekStart, 7), to: addDays(weekStart, 13) },
    { id: "next4Weeks", label: label("hr.roster.shiftsTab.next4Weeks", "This week and the next three"), from: weekStart, to: addDays(weekStart, 27) },
    { id: "lastWeek", label: label("hr.roster.shiftsTab.lastWeek", "Last week"), from: addDays(weekStart, -7), to: addDays(weekStart, -1) },
    { id: "last30", label: label("hr.roster.shiftsTab.last30", "Last 30 days"), from: addDays(today, -29), to: today },
  ];
}

// i18n-prefix: hr.roster.status.
const STATUS_FALLBACK = { draft: "Draft", published: "Published", cancelled: "Cancelled" } as const;

/**
 * An employee's Shifts tab (§4.5): their shifts in a period, at the branches
 * the viewer works at, each on its branch's clock; cancelled ones struck
 * through, drafts only for those who plan the roster.
 */
export function EmployeeShiftsTab({ employeeId }: EmployeeTabProps): ReactNode {
  const tSafe = useFallbackTranslator(useTranslations());
  const { long } = useDayFormat();
  const hours = useHoursFormat();
  const [range, setRange] = useState<DayRange | null>(null);
  const [answer, setAnswer] = useState<ShiftsAnswer | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);

  const load = useCallback(
    async (next: DayRange | null) => {
      setLoading(true);
      try {
        const result = await apiClient.get<ShiftsAnswer>(`/api/hr/roster/employees/${employeeId}`, { query: next ? { from: next.from, to: next.to } : undefined });
        setAnswer(result);
        setRange({ from: result.from, to: result.to });
        setError(null);
      } catch (failure) {
        setError(describeApiError(failure, tSafe("hr.roster.shiftsTab.loadFailed", "The shifts could not be loaded")));
      } finally {
        setLoading(false);
      }
    },
    [employeeId, tSafe],
  );

  useEffect(() => {
    void load(null);
  }, [load]);

  const presets = useMemo(() => (answer ? shiftPresets(answer.today, answer.weekStart, tSafe) : []), [answer, tSafe]);

  if (!answer || !range) {
    return error ? (
      <p className="text-muted-foreground rounded-md border p-6 text-sm">{error}</p>
    ) : (
      <div className="text-muted-foreground flex items-center gap-2 py-6 text-sm">
        <Loader2 className="h-4 w-4 animate-spin" />
      </div>
    );
  }

  const live = answer.shifts.filter((shift) => shift.status !== "cancelled");
  const worked = live.reduce((sum, shift) => sum + paidMinutes(shift), 0);
  // The calendar may reach a year ahead: a roster is planned forward.
  const lastPickable = addDays(answer.today, 366);

  return (
    <div className="space-y-4" data-testid="hr-employee-shifts">
      <div className="flex flex-wrap items-center gap-2">
        <div className="w-full sm:w-72">
          <PeriodPicker
            presets={presets}
            activePresetId={presetOfDays(presets, range)?.id}
            value={range}
            today={lastPickable}
            onSelectPreset={(preset) => void load({ from: preset.from, to: preset.to })}
            onApplyRange={(next) => void load(next)}
            triggerClassName={PERIOD_FIELD_TRIGGER}
            showDays
          />
        </div>
        {loading ? <Loader2 className="text-muted-foreground h-4 w-4 animate-spin" /> : null}
        <Link href="/hr/roster" className="text-action-ink ms-auto text-sm hover:underline">
          {tSafe("hr.roster.shiftsTab.openRoster", "Open the roster")}
        </Link>
      </div>

      <StatStrip>
        <StatStripCell label={tSafe("hr.roster.stats.shifts", "Shifts")} value={String(live.length)} />
        <StatStripCell label={tSafe("hr.roster.stats.hours", "Hours")} value={hours(worked)} />
        <StatStripCell label={tSafe("hr.roster.shiftsTab.cancelled", "Cancelled")} value={String(answer.shifts.length - live.length)} />
      </StatStrip>

      {answer.shifts.length === 0 ? (
        <p className="text-muted-foreground rounded-md border p-6 text-sm">{tSafe("hr.roster.shiftsTab.empty", "No shifts in this period.")}</p>
      ) : (
        <TableFrame>
          <TableHeader>
            <TableRow>
              <TableHead>{tSafe("hr.roster.shiftsTab.day", "Day")}</TableHead>
              <TableHead>{tSafe("hr.roster.branch", "Branch")}</TableHead>
              <TableHead>{tSafe("hr.roster.templates.times", "Times")}</TableHead>
              <TableHead className="text-right">{tSafe("hr.roster.templates.breakShort", "Break")}</TableHead>
              <TableHead className="text-right">{tSafe("hr.roster.print.hours", "Hours")}</TableHead>
              <TableHead>{tSafe("hr.roster.dialog.label", "Label")}</TableHead>
              <TableHead>{tSafe("hr.roster.shiftsTab.status", "Status")}</TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {answer.shifts.map((shift) => {
              const cancelled = shift.status === "cancelled";
              return (
                <TableRow key={shift._id} className={cn(cancelled && "text-muted-foreground")}>
                  <TableCell className={cn(cancelled && "line-through")}>{long(shift.day)}</TableCell>
                  <TableCell>{shift.branchName}</TableCell>
                  <TableCell className={cn("tabular-nums", cancelled && "line-through")}>
                    <span className="flex items-center gap-2">
                      <span className={cn("h-2.5 w-2.5 shrink-0 rounded-full", COLOUR_SWATCH[shift.colour])} />
                      {shiftTimeText(shift, shift.timeZone)}
                    </span>
                  </TableCell>
                  <TableCell className="text-right tabular-nums">{tSafe("hr.roster.templates.minutes", "{count} min", { count: shift.breakMinutes })}</TableCell>
                  <TableCell className="text-right tabular-nums">{cancelled ? "" : hours(paidMinutes(shift))}</TableCell>
                  <TableCell>{shift.label ?? ""}</TableCell>
                  <TableCell>
                    <Badge variant={shift.status === "published" ? "secondary" : "outline"}>
                      {tSafe(`hr.roster.status.${shift.status}`, STATUS_FALLBACK[shift.status])}
                    </Badge>
                  </TableCell>
                </TableRow>
              );
            })}
          </TableBody>
        </TableFrame>
      )}
    </div>
  );
}
