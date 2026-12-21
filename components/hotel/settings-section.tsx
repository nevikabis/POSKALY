"use client";

import { useEffect, useState } from "react";
import { useTranslations } from "next-intl";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Skeleton } from "@/components/ui/skeleton";
import { toast } from "@/components/ui/toast-notification";
import { describeApiError } from "@/lib/api/client";
import { hGet, hPut, type HotelSettings } from "@/lib/hotel/hotel-api";
import { NightAuditSettings } from "./night-audit-settings";
import { BillingSettingsCard } from "./settings/billing-settings-card";
import { PolicySettingsCard } from "./settings/policy-settings-card";
import { OpsSettingsCard } from "./settings/ops-settings-card";

/**
 * BT H1 Hotel (D-781): the hotel's settings (hotel.setup): the nights priced at the weekend price, check-in and check-out
 * times, the age up to which a guest is a child, how long a hold keeps its rooms, the longest stay. BT H2 (D-784): the early
 * check-in and late check-out policy (grace minutes, the part of a night, the time from which a whole night is owed).
 */

/** The surface of each group of settings. */
const CARD = "space-y-3 rounded-card border border-border bg-card p-4 shadow-card";
const WEEKDAYS = [1, 2, 3, 4, 5, 6, 7] as const;
type TimeKey = "checkInTime" | "checkOutTime" | "earlyFullNightBefore" | "lateFullNightAfter";
const NUMBERS = ["childMaxAge", "holdHours", "maxStayNights", "earlyGraceMinutes", "earlyPercent", "lateGraceMinutes", "latePercent"] as const;

export function SettingsSection({ canSetup, canTax }: { canSetup: boolean; canTax: boolean }) {
  if (!canSetup) return canTax ? <section className="max-w-xl text-small"><BillingSettingsCard canSetup={false} canTax /></section> : null;
  return <HotelSetupSettings canTax={canTax} />;
}

function HotelSetupSettings({ canTax }: { canTax: boolean }) {
  const t = useTranslations("hotel.settings");
  const [settings, setSettings] = useState<HotelSettings | null>(null);

  useEffect(() => {
    hGet<HotelSettings>("/settings")
      .then(setSettings)
      .catch((error) => toast.error(describeApiError(error, t("loadFailed"))));
  }, [t]);

  const save = async () => {
    if (!settings) return;
    try {
      setSettings(await hPut<HotelSettings>("/settings", settings));
      toast.success(t("saved"));
    } catch (error) {
      toast.error(describeApiError(error, t("saveFailed")));
    }
  };

  if (!settings) return <div className="space-y-4" aria-busy="true"><Skeleton className="h-48 w-full" /><Skeleton className="h-48 w-full" /></div>;
  const row = (key: TimeKey | (typeof NUMBERS)[number]) => (
    <div key={key} className="flex items-center justify-between gap-4">
      <Label htmlFor={`hs-${key}`} className="font-normal">{t(key)}</Label>
      {(NUMBERS as readonly string[]).includes(key) ? (
        <Input id={`hs-${key}`} className="w-24 shrink-0 text-end tabular-nums" inputMode="numeric" value={String(settings[key])} onChange={(event) => setSettings({ ...settings, [key]: Number(event.target.value.replace(/\D/g, "") || 0) })} />
      ) : (
        <Input id={`hs-${key}`} className="w-36 shrink-0" type="time" value={String(settings[key])} onChange={(event) => setSettings({ ...settings, [key]: event.target.value })} />
      )}
    </div>
  );
  return (
    <section className="grid items-start gap-4 text-small xl:grid-cols-2" data-testid="hotel-settings">
      <div className={CARD}>
        <h2 className="text-body font-semibold text-ink">{t("groups.stays")}</h2>
        {(["checkInTime", "checkOutTime", "childMaxAge", "holdHours", "maxStayNights"] as const).map(row)}
        <fieldset className="space-y-2 border-t border-border pt-3">
          <legend className="sr-only">{t("weekendNights")}</legend>
          <p aria-hidden className="font-medium text-ink">{t("weekendNights")}</p>
          <div className="flex flex-wrap gap-x-4 gap-y-2">
            {WEEKDAYS.map((day) => (
              <Label key={day} className="flex items-center gap-2 font-normal">
                <Checkbox checked={settings.weekendNights.includes(day)} onCheckedChange={(checked) => setSettings({ ...settings, weekendNights: checked ? [...settings.weekendNights, day].sort((a, b) => a - b) : settings.weekendNights.filter((entry) => entry !== day) })} />
                {t(`weekdays.${day}`)}
              </Label>
            ))}
          </div>
        </fieldset>
        <div className="flex justify-end"><Button onClick={() => void save()}>{t("save")}</Button></div>
      </div>
      <div className={CARD}>
        <h2 className="text-body font-semibold text-ink">{t("groups.early")}</h2>
        {(["earlyGraceMinutes", "earlyPercent", "earlyFullNightBefore", "lateGraceMinutes", "latePercent", "lateFullNightAfter"] as const).map(row)}
        <div className="flex justify-end"><Button onClick={() => void save()}>{t("save")}</Button></div>
      </div>
      {/* BT H6 (D-790): the night audit's hour and no-show rule. */}
      <NightAuditSettings />
      <BillingSettingsCard canSetup canTax={canTax} />
      <PolicySettingsCard />
      {/* HC lane D (D-813, HC-23): inspection and the owner's own inspection. */}
      <OpsSettingsCard />
    </section>
  );
}
