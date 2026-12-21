"use client";

import { useCallback, useEffect, useMemo, useState, type ReactNode } from "react";
import { Loader2 } from "@/components/icons/i/loader-2";
import { useTranslations } from "next-intl";
import { PERIOD_FIELD_TRIGGER, PeriodPicker, presetOfDays, type DayPreset, type DayRange } from "@/components/common/period-picker";
import { StatStrip, StatStripCell } from "@/components/common/stat-strip";
import { TableFrame } from "@/components/common/table-frame";
import { COLOUR_SWATCH, useDayFormat, useHoursFormat } from "@/components/hr/roster/roster-ui";
import { Badge } from "@/components/ui/badge";
import { TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { useFallbackTranslator } from "@/hooks/use-fallback-translator";
import { apiClient, describeApiError } from "@/lib/api/client";
import { isMissingHrFile, MyWorkLoadError } from "./load-error";
import { addDays } from "@/lib/dates/business-time";
import type { MyShifts } from "@/lib/hr/my-work";
import { paidMinutes, shiftTimeText } from "@/lib/hr/roster-rules";
import { cn } from "@/lib/utils";

/** The period presets: this week and the weeks around it, as a roster is read. */
function shiftPresets(today: string, weekStart: string, label: (key: string, fallback: string) => string): DayPreset[] {
  return [
    { id: "thisAndNext", label: label("myWork.shifts.thisAndNext", "This week and next"), from: weekStart, to: addDays(weekStart, 13) },
    { id: "thisWeek", label: label("myWork.shifts.thisWeek", "This week"), from: weekStart, to: addDays(weekStart, 6) },
    { id: "nextWeek", label: label("myWork.shifts.nextWeek", "Next week"), from: addDays(weekStart, 7), to: addDays(weekStart, 13) },
    { id: "lastWeek", label: label("myWork.shifts.lastWeek", "Last week"), from: addDays(weekStart, -7), to: addDays(weekStart, -1) },
    { id: "last30", label: label("myWork.shifts.last30", "Last 30 days"), from: addDays(today, -29), to: today },
  ];
}

/**
 * My work → Shifts (P32): the signed-in person's published shifts, this week
 * and next unless another period is picked, each on its branch's clock.
 * Drafts never show: a roster reaches people when it is published.
 */
export function MyShiftsTab(): ReactNode {
  const tSafe = useFallbackTranslator(useTranslations());
  const { long } = useDayFormat();
  const hours = useHoursFormat();
  const [answer, setAnswer] = useState<MyShifts | null>(null);
  const [range, setRange] = useState<DayRange | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [noFile, setNoFile] = useState(false);
  const [loading, setLoading] = useState(true);

  const load = useCallback(
    async (next: DayRange | null) => {
      setLoading(true);
      try {
        const result = await apiClient.get<MyShifts>("/api/my-work/shifts", { query: next ? { from: next.from, to: next.to } : undefined });
        setAnswer(result);
        setRange({ from: result.from, to: result.to });
        setError(null);
      } catch (failure) {
        setNoFile(isMissingHrFile(failure));
        setError(describeApiError(failure, tSafe("myWork.loadFailed", "This could not be loaded. Try again.")));
      } finally {
        setLoading(false);
      }
    },
    [tSafe],
  );

  useEffect(() => {
    void load(null);
  }, [load]);

  const presets = useMemo(() => (answer ? shiftPresets(answer.today, answer.weekStart, tSafe) : []), [answer, tSafe]);

  if (!answer || !range) {
    return error ? (
      <MyWorkLoadError message={error} noFile={noFile} />
    ) : (
      <div className="text-muted-foreground flex items-center gap-2 py-6 text-sm">
        <Loader2 className="h-4 w-4 animate-spin" />
      </div>
    );
  }

  const total = answer.shifts.reduce((sum, shift) => sum + paidMinutes(shift), 0);
  const next = answer.shifts.find((shift) => shift.day >= answer.today);

  return (
    <div className="space-y-4" data-testid="my-work-shifts">
      <div className="flex flex-wrap items-center gap-2">
        <div className="w-full sm:w-72">
          <PeriodPicker
            presets={presets}
            activePresetId={presetOfDays(presets, range)?.id}
            value={range}
            // A roster is planned ahead: the calendar reaches a year forward.
            today={addDays(answer.today, 366)}
            onSelectPreset={(preset) => void load({ from: preset.from, to: preset.to })}
            onApplyRange={(picked) => void load(picked)}
            triggerClassName={PERIOD_FIELD_TRIGGER}
            showDays
          />
        </div>
        {loading ? <Loader2 className="text-muted-foreground h-4 w-4 animate-spin" /> : null}
      </div>

      <StatStrip>
        <StatStripCell label={tSafe("myWork.shifts.count", "Shifts")} value={String(answer.shifts.length)} />
        <StatStripCell label={tSafe("myWork.shifts.hours", "Hours")} value={hours(total)} strong />
        <StatStripCell
          label={tSafe("myWork.shifts.next", "Next shift")}
          value={next ? `${long(next.day)} · ${shiftTimeText(next, next.timeZone)}` : tSafe("myWork.shifts.noneNext", "None planned")}
        />
      </StatStrip>

      {answer.shifts.length === 0 ? (
        <p className="text-muted-foreground rounded-md border p-6 text-sm">
          {tSafe("myWork.shifts.empty", "No published shifts in this period. Your manager publishes the roster.")}
        </p>
      ) : (
        <TableFrame>
          <TableHeader>
            <TableRow>
              <TableHead>{tSafe("myWork.shifts.day", "Day")}</TableHead>
              <TableHead>{tSafe("myWork.shifts.branch", "Branch")}</TableHead>
              <TableHead>{tSafe("myWork.shifts.times", "Times")}</TableHead>
              <TableHead className="text-right">{tSafe("myWork.shifts.break", "Break")}</TableHead>
              <TableHead className="text-right">{tSafe("myWork.shifts.hours", "Hours")}</TableHead>
              <TableHead>{tSafe("myWork.shifts.label", "Label")}</TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {answer.shifts.map((shift) => {
              const today = shift.day === answer.today;
              const past = shift.day < answer.today;
              return (
                <TableRow key={shift.id} className={cn(past && "text-muted-foreground")}>
                  <TableCell className="whitespace-nowrap">
                    <span className="flex items-center gap-2">
                      {long(shift.day)}
                      {today ? <Badge variant="secondary">{tSafe("myWork.shifts.today", "Today")}</Badge> : null}
                    </span>
                  </TableCell>
                  <TableCell>{shift.branchName}</TableCell>
                  <TableCell className="tabular-nums">
                    <span className="flex items-center gap-2">
                      <span className={cn("h-2.5 w-2.5 shrink-0 rounded-full", COLOUR_SWATCH[shift.colour])} />
                      {shiftTimeText(shift, shift.timeZone)}
                    </span>
                  </TableCell>
                  <TableCell className="text-right tabular-nums">{tSafe("myWork.minutes", "{count} min", { count: shift.breakMinutes })}</TableCell>
                  <TableCell className="text-right tabular-nums">{hours(paidMinutes(shift))}</TableCell>
                  <TableCell>{shift.label ?? ""}</TableCell>
                </TableRow>
              );
            })}
          </TableBody>
        </TableFrame>
      )}
    </div>
  );
}
