"use client";

import { cn } from "@/lib/utils";
import { clockOf, TIME_GROUPS, useSay } from "./format";
import type { Slot } from "./appointments-client";

/**
 * CG3 W3-T4 (SV7, SV9, SV10, SV11): the free times of a day as chips (pill 36) under Morning, Afternoon and Evening: a radio
 * group (arrow keys move, the browser's own radio behaviour). `value` is the chosen instant.
 */
export function SlotChips({ slots, value, onPick, zone, locale, minWidth = 88 }: { slots: Slot[]; value: string | null; onPick: (slot: Slot) => void; zone: string; locale?: string; minWidth?: number }) {
  const say = useSay();
  const names: Record<(typeof TIME_GROUPS)[number], string> = { morning: say("slots.morning", "Morning"), afternoon: say("slots.afternoon", "Afternoon"), evening: say("slots.evening", "Evening") };
  return (
    <div className="space-y-3" role="radiogroup" aria-label={say("slots.label", "Free times")}>
      {TIME_GROUPS.map((group) => {
        const list = slots.filter((slot) => slot.timeOfDay === group);
        if (list.length === 0) return null;
        return (
          <div key={group} className="space-y-1.5">
            <p className="text-caption font-medium text-ink-3">{names[group]}</p>
            <div className="flex flex-wrap gap-2">
              {list.map((slot) => {
                const chosen = value === slot.startsAt;
                return (
                  <label key={`${slot.startsAt}:${slot.employeeId}`} style={{ minWidth }} className={cn("inline-flex h-9 cursor-pointer items-center justify-center rounded-full border px-3 text-small tabular-nums transition-colors focus-within:ring-[3px] focus-within:ring-ring-soft", chosen ? "border-action bg-action text-action-foreground" : "border-border-strong bg-card text-ink hover:bg-subtle")}>
                    <input type="radio" className="sr-only" name="slot" checked={chosen} onChange={() => onPick(slot)} />
                    {clockOf(slot.startsAt, zone, locale)}
                  </label>
                );
              })}
            </div>
          </div>
        );
      })}
    </div>
  );
}
