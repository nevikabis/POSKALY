"use client";

import { Plus } from "@/components/icons/i/plus";
import { X } from "@/components/icons/i/x";
import { Button, PlainButton } from "@/components/restaurant/ui/button";
import { DateField } from "@/components/ui/date-field";
import { dayToDate } from "@/components/accounting/owner-loans-shared";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/restaurant/ui/label";
import { Switch } from "@/components/ui/switch";
import { minuteOf, minuteText, type PriceWindow } from "./pl-api";
import { usePlText } from "./pl-text";

export interface ScheduleValue {
  validFrom: string | null;
  validTo: string | null;
  windows: PriceWindow[];
}

const DAYS = [
  [1, "Mon"],
  [2, "Tue"],
  [3, "Wed"],
  [4, "Thu"],
  [5, "Fri"],
  [6, "Sat"],
  [7, "Sun"],
] as const;

function monthRange(): { from: string; to: string } {
  const now = new Date();
  const first = new Date(now.getFullYear(), now.getMonth(), 1);
  const last = new Date(now.getFullYear(), now.getMonth() + 1, 0);
  const day = (date: Date) => `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, "0")}-${String(date.getDate()).padStart(2, "0")}`;
  return { from: day(first), to: day(last) };
}

/**
 * CG3 W3-T12 (COM-PL2 "When", COM-PL4 Schedule): valid from and until (with the presets "This month" and "No end date"),
 * and "Only at certain times": weekday chips and from-to time rows. Controlled; the page saves.
 */
export function ScheduleFields({ value, onChange, disabled = false, idPrefix = "sched" }: { value: ScheduleValue; onChange: (next: ScheduleValue) => void; disabled?: boolean; idPrefix?: string }) {
  const pt = usePlText();
  const timed = value.windows.length > 0;
  const setWindow = (index: number, patch: Partial<PriceWindow>) => onChange({ ...value, windows: value.windows.map((window, at) => (at === index ? { ...window, ...patch } : window)) });
  const toggleDay = (index: number, day: number) => {
    const window = value.windows[index]!;
    const days = window.days.includes(day) ? window.days.filter((entry) => entry !== day) : [...window.days, day].sort();
    if (days.length > 0) setWindow(index, { days });
  };
  return (
    <div className="flex flex-col gap-4">
      <div className="grid gap-4 sm:grid-cols-2">
        <div className="flex flex-col gap-1.5">
          <Label htmlFor={`${idPrefix}-from`}>{pt("schedule.validFrom", "Valid from")}</Label>
          <DateField id={`${idPrefix}-from`} disabled={disabled} value={value.validFrom ?? ""} disableAfter={dayToDate(value.validTo ?? "")} onChange={(next) => onChange({ ...value, validFrom: next || null })} />
        </div>
        <div className="flex flex-col gap-1.5">
          <Label htmlFor={`${idPrefix}-to`}>{pt("schedule.validUntil", "Valid until")}</Label>
          <DateField id={`${idPrefix}-to`} disabled={disabled} value={value.validTo ?? ""} disableBefore={dayToDate(value.validFrom ?? "")} onChange={(next) => onChange({ ...value, validTo: next || null })} />
        </div>
      </div>
      <div className="flex flex-wrap gap-2">
        <Button type="button" variant="secondary" size="sm" disabled={disabled} onClick={() => { const range = monthRange(); onChange({ ...value, validFrom: range.from, validTo: range.to }); }}>
          {pt("schedule.thisMonth", "This month")}
        </Button>
      </div>
      <label className="flex cursor-pointer items-center justify-between gap-3 border-t border-border pt-4">
        <span className="text-body font-medium">{pt("schedule.onlyAtTimes", "Only at certain times")}</span>
        <Switch
          checked={timed}
          disabled={disabled}
          aria-label={pt("schedule.onlyAtTimes", "Only at certain times")}
          onCheckedChange={(checked) => onChange({ ...value, windows: checked ? [{ days: [1, 2, 3, 4, 5], from: 9 * 60, to: 17 * 60 }] : [] })}
        />
      </label>
      {timed ? (
        <div className="flex flex-col gap-4">
          {value.windows.map((window, index) => (
            <div key={index} className="flex flex-col gap-3 rounded-control border border-border p-3">
              <div className="flex flex-wrap gap-1.5" role="group" aria-label={pt("schedule.days", "Days")}>
                {DAYS.map(([day, label]) => (
                  <PlainButton
                    key={day}
                    type="button"
                    disabled={disabled}
                    aria-pressed={window.days.includes(day)}
                    onClick={() => toggleDay(index, day)}
                    className={`h-8 min-w-11 rounded-full border px-3 text-small font-medium transition-colors ${window.days.includes(day) ? "border-action bg-action-soft text-action-ink" : "border-border-strong text-ink-2 hover:bg-muted"}`}
                  >
                    {pt(`schedule.day.${label.toLowerCase()}`, label)}
                  </PlainButton>
                ))}
              </div>
              <div className="flex flex-wrap items-center gap-2">
                <Input aria-label={pt("schedule.from", "From")} className="w-32" type="time" disabled={disabled} value={minuteText(window.from)} onChange={(event) => event.target.value && setWindow(index, { from: minuteOf(event.target.value) })} />
                <span aria-hidden className="text-ink-3">
                  –
                </span>
                <Input aria-label={pt("schedule.to", "To")} className="w-32" type="time" disabled={disabled} value={minuteText(window.to === 1440 ? 1439 : window.to)} onChange={(event) => event.target.value && setWindow(index, { to: minuteOf(event.target.value) })} />
                <Button type="button" variant="quiet" size="icon" disabled={disabled} aria-label={pt("schedule.removeTime", "Remove time")} onClick={() => onChange({ ...value, windows: value.windows.filter((_, at) => at !== index) })}>
                  <X aria-hidden className="size-4" />
                </Button>
              </div>
              {window.to <= window.from ? <p className="text-small text-status-danger-ink">{pt("schedule.endsBefore", "The end must be after the start.")}</p> : null}
            </div>
          ))}
          <div>
            <Button type="button" variant="quiet" size="sm" disabled={disabled || value.windows.length >= 14} onClick={() => onChange({ ...value, windows: [...value.windows, { days: [6, 7], from: 9 * 60, to: 17 * 60 }] })}>
              <Plus aria-hidden className="size-4" />
              {pt("schedule.addTime", "Add time")}
            </Button>
          </div>
        </div>
      ) : null}
    </div>
  );
}

export function scheduleInvalid(value: ScheduleValue): boolean {
  return (value.validFrom !== null && value.validTo !== null && value.validTo < value.validFrom) || value.windows.some((window) => window.to <= window.from);
}
