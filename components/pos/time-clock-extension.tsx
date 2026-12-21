"use client";

import * as React from "react";
import { useTranslations } from "next-intl";
import { Clock } from "@/components/icons/i/clock";
import { Button } from "@/components/ui/button";
import { registerTillExtension, type TillExtensionContext } from "@/components/pos/till-extensions";
import { TimeClockPanel } from "@/components/pos/time-clock/time-clock-panel";
import { closeTimeClock, configureTimeClock, openTimeClock, useTimeClockStore } from "@/components/pos/time-clock/time-clock-store";
import { useFallbackTranslator } from "@/hooks/use-fallback-translator";

/**
 * HR's time clock at the till (docs/HRM_PLAN.md §4.3, P10): a "Time clock"
 * button among the cart's toolbar buttons and the panel it opens, both only
 * while HR is switched on (`POSSettings.timeClock`). Off, nothing of it shows
 * and the till is as it was. Added through the till's extensions, so the
 * terminal itself is not touched.
 */

function TimeClockButton({ settings }: TillExtensionContext) {
  const tSafe = useFallbackTranslator(useTranslations());
  if (!settings.timeClock) return null;
  const label = tSafe("pos.timeClock.button", "Time clock");
  return (
    <Button
      variant="outline"
      size="sm"
      onClick={() => openTimeClock()}
      className="h-8 w-8 shrink-0 rounded-full border-border/60 p-0 text-muted-foreground"
      title={label}
      aria-label={label}
      data-testid="time-clock-button"
    >
      <Clock className="h-3.5 w-3.5" />
    </Button>
  );
}

function TimeClockHost({ settings, registerId, isOffline }: TillExtensionContext) {
  const enabled = settings.timeClock === true;
  const store = useTimeClockStore();
  // The reminders (shift gate, cashier switch) read whether the clock is on here.
  React.useEffect(() => {
    configureTimeClock(enabled, registerId || null);
  }, [enabled, registerId]);
  React.useEffect(() => () => configureTimeClock(false, null), []);
  if (!enabled || !registerId) return null;
  return (
    <TimeClockPanel
      open={store.open !== null}
      onClose={closeTimeClock}
      registerId={registerId}
      isOffline={isOffline}
      initialEmployeeId={store.open?.employeeId ?? null}
      cashierId={settings.cashierId}
    />
  );
}

registerTillExtension({ name: "time-clock", toolbar: TimeClockButton, host: TimeClockHost });
