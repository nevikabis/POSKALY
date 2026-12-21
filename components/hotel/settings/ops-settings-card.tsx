"use client";

import { useEffect, useState } from "react";
import { useTranslations } from "next-intl";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { toast } from "@/components/ui/toast-notification";
import { describeApiError } from "@/lib/api/client";
import { hGet, hPut } from "@/lib/hotel/hotel-api";

interface InspectionSettings {
  inspectionRequired: boolean;
  ownerSelfInspect: boolean;
}

/**
 * HC lane D (D-813, HC-23): a small hotel's inspection under the hotel settings (`hotel.setup`, the operations settings'
 * `PUT /ops-settings`): whether every cleaning waits for an inspection, and whether the owner may inspect a room they cleaned
 * themselves (off by default: someone else inspects).
 */
export function OpsSettingsCard() {
  const t = useTranslations("hotelDaily.opsSettings");
  const [settings, setSettings] = useState<InspectionSettings | null>(null);
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    hGet<InspectionSettings>("/ops-settings")
      .then((read) => setSettings({ inspectionRequired: read.inspectionRequired, ownerSelfInspect: read.ownerSelfInspect }))
      .catch((error) => toast.error(describeApiError(error, t("loadFailed"))));
  }, [t]);
  const save = async () => {
    if (!settings) return;
    setBusy(true);
    try {
      const saved = await hPut<InspectionSettings>("/ops-settings", settings);
      setSettings({ inspectionRequired: saved.inspectionRequired, ownerSelfInspect: saved.ownerSelfInspect });
      toast.success(t("saved"));
    } catch (error) {
      toast.error(describeApiError(error, t("saveFailed")));
    } finally {
      setBusy(false);
    }
  };
  if (!settings) return null;
  return (
    <section id="hotel-inspection" className="scroll-mt-20 space-y-3 rounded-card border border-border bg-card p-4 shadow-card" data-testid="hotel-ops-settings-card">
      <h3 className="text-body font-semibold text-ink">{t("title")}</h3>
      <label className="flex items-center gap-2">
        <Checkbox checked={settings.inspectionRequired} onCheckedChange={(checked) => setSettings({ ...settings, inspectionRequired: checked })} />
        <span>{t("inspectionRequired")}</span>
      </label>
      {/* Hotel T5 (QA §7, B14): what an inspection is and who may do it. */}
      <p className="text-ink-3" data-testid="hotel-inspection-explained">{t("explained")}</p>
      <label className="flex items-center gap-2">
        <Checkbox data-testid="hotel-owner-self-inspect" checked={settings.ownerSelfInspect} onCheckedChange={(checked) => setSettings({ ...settings, ownerSelfInspect: checked })} />
        <span>{t("ownerSelfInspect")}</span>
      </label>
      <p className="text-ink-3">{t("help")}</p>
      <div className="flex justify-end">
        <Button disabled={busy} onClick={() => void save()}>
          {t("save")}
        </Button>
      </div>
    </section>
  );
}
