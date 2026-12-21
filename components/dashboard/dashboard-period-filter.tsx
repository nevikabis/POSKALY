"use client";

import { useMemo } from "react";
import { useSearchParams } from "next/navigation";
import { useTranslations } from "next-intl";
import { dashboardDayPresets, PERIOD_FIELD_TRIGGER, PeriodPicker } from "@/components/common/period-picker";
import { useFallbackTranslator } from "@/hooks/use-fallback-translator";
import { usePathname, useRouter } from "@/hooks/use-locale-navigation";
import type { DashboardDays } from "@/lib/dates/dashboard-period";
import { cn } from "@/lib/utils";

/**
 * The dashboard's period, held in the URL like its branch: `?period=` for a
 * named one (none for today), `?from=&to=` for a picked range. Changing it
 * re-renders on the server.
 */
export function DashboardPeriodFilter({ today, period, showDays = false }: { today: string; period: DashboardDays; showDays?: boolean }) {
  const tSafe = useFallbackTranslator(useTranslations());
  const router = useRouter();
  const pathname = usePathname();
  const searchParams = useSearchParams();
  const presets = useMemo(() => dashboardDayPresets(today, tSafe), [today, tSafe]);

  const go = (set: Record<string, string | null>) => {
    const params = new URLSearchParams(searchParams.toString());
    for (const [key, value] of Object.entries(set)) {
      if (value) params.set(key, value);
      else params.delete(key);
    }
    const query = params.toString();
    router.push(query ? `${pathname}?${query}` : pathname);
  };

  return (
    <div className={showDays ? "w-full sm:w-auto" : "w-full sm:w-52"} data-testid="dashboard-period">
      <PeriodPicker
        showDays={showDays}
        presets={presets}
        activePresetId={period.key === "custom" ? undefined : period.key}
        value={{ from: period.from, to: period.to }}
        today={today}
        align="end"
        // The overview's (its hero's top row): the period control's own pill (DESIGN 4.4); elsewhere a field the size of the filters beside it.
        triggerClassName={showDays ? "max-sm:w-full" : cn(PERIOD_FIELD_TRIGGER, "hover:bg-muted")}
        iconClassName="size-4"
        onSelectPreset={(preset) => go({ period: preset.id === "today" ? null : preset.id, from: null, to: null })}
        onApplyRange={(range) => go({ period: null, from: range.from, to: range.to })}
      />
    </div>
  );
}
