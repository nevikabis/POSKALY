"use client";

import * as React from "react";
import { useTranslations } from "next-intl";
import { Clock } from "@/components/icons/i/clock";
import { Button } from "@/components/ui/button";
import { toast } from "@/components/ui/toast-notification";
import { useFallbackTranslator } from "@/hooks/use-fallback-translator";
import { apiClient } from "@/lib/api/client";
import type { OwnClockState } from "@/lib/hr/time-clock-rules";
import { openTimeClock, timeClockEnabled, useTimeClockStore } from "./time-clock-store";

/**
 * Two small reminders of the time clock (docs/HRM_PLAN.md §4.3): the shift
 * gate says "You have not clocked in yet", and a cashier who takes over the
 * till with their PIN hears the same. Both only while the clock is on at this
 * till and online, and only for someone with an HR file here who is out.
 */

async function ownState(registerId: string): Promise<OwnClockState | null> {
  try {
    return await apiClient.get<OwnClockState | null>("/api/hr/clock/me", { query: { registerId } });
  } catch {
    return null;
  }
}

/** The shift gate's line: shown when the person working the till has not clocked in. */
export function ShiftGateClockReminder({ isOffline }: { isOffline: boolean }) {
  const tSafe = useFallbackTranslator(useTranslations());
  const { enabled, registerId } = useTimeClockStore();
  const [state, setState] = React.useState<OwnClockState | null>(null);
  React.useEffect(() => {
    if (!enabled || !registerId || isOffline) return;
    let cancelled = false;
    void ownState(registerId).then((next) => {
      if (!cancelled) setState(next);
    });
    return () => {
      cancelled = true;
    };
  }, [enabled, registerId, isOffline]);
  if (!enabled || isOffline || !state || state.state !== "out") return null;
  return (
    <div className="flex items-center justify-between gap-3 rounded-lg bg-sky-500/10 px-3 py-2 text-xs text-sky-900 dark:text-sky-200" data-testid="shift-gate-clock-reminder">
      <span>{tSafe("pos.timeClock.reminder.gate", "You have not clocked in yet.")}</span>
      <Button type="button" variant="outline" size="sm" className="h-8 shrink-0 rounded-lg" onClick={() => openTimeClock(state.employeeId)}>
        <Clock className="me-1.5 h-3.5 w-3.5" />
        {tSafe("pos.timeClock.actions.clock_in", "Clock in")}
      </Button>
    </div>
  );
}

/** After a cashier switch: a short "Rahim, you have not clocked in · Clock in". */
export function useClockInReminder() {
  const tSafe = useFallbackTranslator(useTranslations());
  return React.useCallback(
    (isOffline: boolean) => {
      const { enabled, registerId } = timeClockEnabled();
      if (!enabled || !registerId || isOffline) return;
      void ownState(registerId).then((state) => {
        if (!state || state.state !== "out") return;
        toast.info(tSafe("pos.timeClock.reminder.switched", "{name}, you have not clocked in", { name: state.name }), {
          duration: 8000,
          action: { label: tSafe("pos.timeClock.actions.clock_in", "Clock in"), onClick: () => openTimeClock(state.employeeId) },
        });
      });
    },
    [tSafe],
  );
}
