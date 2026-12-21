"use client";

import { useEffect, useState } from "react";
import { useTranslations } from "next-intl";
import { Button } from "@/components/ui/button";
import { NativeSelect } from "@/components/ui/native-select";
import { toast } from "@/components/ui/toast-notification";
import { describeApiError } from "@/lib/api/client";
import { hGet, hPut } from "@/lib/hotel/hotel-api";

interface AuditSettings {
  auditHour: number;
  noShowRule: "at_audit" | "off";
}

const HOURS = Array.from({ length: 24 }, (_, hour) => hour);

/**
 * BT Wave 3 Lane H6 (D-790): the night audit's settings under the hotel settings (`hotel.setup`, the operations settings'
 * `PUT /ops-settings`): the hour it runs at on the shop's clock (at 12 or later it closes that day's night, before 12 the night
 * before), and whether it marks a confirmed booking not checked in by its first night a no-show.
 */
export function NightAuditSettings() {
  const t = useTranslations("hotel.frontOffice.settings");
  const [settings, setSettings] = useState<AuditSettings | null>(null);
  useEffect(() => {
    hGet<AuditSettings>("/ops-settings")
      .then((read) => setSettings({ auditHour: read.auditHour, noShowRule: read.noShowRule }))
      .catch((error) => toast.error(describeApiError(error, t("loadFailed"))));
  }, [t]);
  const save = async () => {
    if (!settings) return;
    try {
      const saved = await hPut<AuditSettings>("/ops-settings", settings);
      setSettings({ auditHour: saved.auditHour, noShowRule: saved.noShowRule });
      toast.success(t("saved"));
    } catch (error) {
      toast.error(describeApiError(error, t("saveFailed")));
    }
  };
  if (!settings) return null;
  return (
    <section className="space-y-3 rounded-card border border-border bg-card p-4 shadow-card" data-testid="hotel-night-audit-settings">
      <h3 className="text-body font-semibold text-ink">{t("title")}</h3>
      <label className="flex items-center justify-between gap-4">
        <span>{t("auditHour")}</span>
        <NativeSelect className="w-32" value={String(settings.auditHour)} onChange={(event) => setSettings({ ...settings, auditHour: Number(event.target.value) })}>
          {HOURS.map((hour) => (
            <option key={hour} value={hour}>
              {String(hour).padStart(2, "0")}:00
            </option>
          ))}
        </NativeSelect>
      </label>
      <label className="flex items-center justify-between gap-4">
        <span>{t("noShowRule")}</span>
        <NativeSelect className="w-56" value={settings.noShowRule} onChange={(event) => setSettings({ ...settings, noShowRule: event.target.value as AuditSettings["noShowRule"] })}>
          <option value="at_audit">{t("noShowAtAudit")}</option>
          <option value="off">{t("noShowOff")}</option>
        </NativeSelect>
      </label>
      <p className="text-ink-3">{t("help")}</p>
      <div className="flex justify-end">
        <Button onClick={() => void save()}>{t("save")}</Button>
      </div>
    </section>
  );
}
