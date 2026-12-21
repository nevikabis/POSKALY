"use client";

import { AlertTriangle } from "@/components/icons/i/alert-triangle";
import { Ban } from "@/components/icons/i/ban";
import { StatStrip, StatStripCell } from "@/components/common/stat-strip";
import { Checkbox } from "@/components/ui/checkbox";
import type { LeaveCheck, LeaveShift } from "@/lib/hr/leave-requests";
import { useLeaveText } from "./leave-ui";

/**
 * What a request takes (P20, P21): its working days, the balance before and
 * after, and what refuses it (red) or only warns (amber), worded from the
 * server's `{ kind, params }`.
 */
export function LeaveCheckSummary({ check }: { check: LeaveCheck }) {
  const text = useLeaveText();
  const { tSafe } = text;
  return (
    <div className="space-y-2" data-testid="leave-check">
      <StatStrip>
        <StatStripCell label={tSafe("hr.leave.check.days", "Takes")} value={text.days(check.days)} strong />
        {check.balance === null ? (
          <StatStripCell label={tSafe("hr.leave.check.balance", "Balance now")} value={tSafe("hr.leave.noLimit", "No limit")} />
        ) : (
          <>
            <StatStripCell
              label={tSafe("hr.leave.check.balance", "Balance now")}
              value={text.days(check.balance)}
              hint={check.toAccrue > 0 ? tSafe("hr.leave.check.toAccrue", "+{days} still to come by then", { days: check.toAccrue }) : undefined}
            />
            <StatStripCell label={tSafe("hr.leave.check.after", "Left after")} value={text.days(check.after ?? 0)} tone={(check.after ?? 0) < 0 ? "rose" : undefined} />
          </>
        )}
      </StatStrip>
      {check.problems.length > 0 ? (
        <ul className="space-y-1 text-sm">
          {check.problems.map((problem) => (
            <li
              key={problem.kind}
              className={problem.blocking ? "flex items-start gap-2 text-rose-700 dark:text-rose-400" : "flex items-start gap-2 text-amber-700 dark:text-amber-400"}
            >
              {problem.blocking ? <Ban className="mt-0.5 h-4 w-4 shrink-0" /> : <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" />}
              <span>{text.problem(problem)}</span>
            </li>
          ))}
        </ul>
      ) : null}
    </div>
  );
}

/** A shift's day and hours on its branch's clock. */
function shiftTime(shift: LeaveShift, locale: string): string {
  const day = new Intl.DateTimeFormat(`${locale}-u-nu-latn`, { weekday: "short", day: "numeric", month: "short", timeZone: shift.timeZone });
  const time = new Intl.DateTimeFormat(`${locale}-u-nu-latn`, { hour: "2-digit", minute: "2-digit", timeZone: shift.timeZone });
  const start = new Date(shift.startsAt);
  return `${day.format(start)} · ${time.format(start)}–${time.format(new Date(shift.endsAt))}`;
}

/**
 * The shifts that fall in the leave (P21), each ticked to be cancelled with
 * the approval; without `onSelectedChange` only listed.
 */
export function LeaveShiftList({
  shifts,
  selected,
  onSelectedChange,
}: {
  shifts: LeaveShift[];
  selected?: Set<string>;
  onSelectedChange?: (next: Set<string>) => void;
}) {
  const text = useLeaveText();
  const { tSafe } = text;
  if (shifts.length === 0) return null;
  const toggle = (id: string, on: boolean) => {
    if (!selected || !onSelectedChange) return;
    const next = new Set(selected);
    if (on) next.add(id);
    else next.delete(id);
    onSelectedChange(next);
  };
  return (
    <div className="rounded-md border p-3" data-testid="leave-shifts">
      <p className="text-sm font-medium">{tSafe("hr.leave.shifts.title", "Shifts in this leave")}</p>
      <p className="mb-2 text-xs text-muted-foreground">
        {onSelectedChange
          ? tSafe("hr.leave.shifts.hint", "The ticked shifts are cancelled when the leave is approved, and the person is told.")
          : tSafe("hr.leave.shifts.listHint", "They are still on the roster.")}
      </p>
      <ul className="space-y-1.5 text-sm">
        {shifts.map((shift) => (
          <li key={shift.id}>
            <label className="flex items-center gap-2">
              {onSelectedChange ? <Checkbox checked={selected?.has(shift.id) ?? false} onCheckedChange={(on) => toggle(shift.id, on === true)} /> : null}
              <span className="tabular-nums">{shiftTime(shift, text.locale)}</span>
              <span className="text-muted-foreground">
                {shift.locationName ?? ""}
                {shift.status === "draft" ? ` · ${tSafe("hr.leave.shifts.draft", "draft")}` : ""}
              </span>
            </label>
          </li>
        ))}
      </ul>
    </div>
  );
}
