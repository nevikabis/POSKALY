"use client";

import { useMemo, useState } from "react";
import { Loader2 } from "@/components/icons/i/loader-2";
import { Printer } from "@/components/icons/i/printer";
import { useTranslations } from "next-intl";
import { Button } from "@/components/ui/button";
import { Card, CardContent } from "@/components/ui/card";
import { NativeSelect } from "@/components/ui/native-select";
import { toast } from "@/components/ui/toast-notification";
import { describeApiError } from "@/lib/api/client";
import { isRestaurantSettingsConflict, saveRestaurantSection } from "@/lib/restaurant/restaurant-settings-save";
import type { PrintTillChoice } from "@/lib/restaurant/restaurant-view";
import type { PrintTill } from "@/lib/settings/sections/restaurant";

/**
 * CG-KP (D-473): "Printing till" on Restaurant → Kitchen stations: the register at this branch whose till, while it is
 * open, prints on the stations' printers the kitchen tickets no till printed (a QR order confirmed on Restaurant → Tables
 * or sent straight to the kitchen, a re-fire on the kitchen display, an Android till's send). One per branch, or none.
 * It is Settings → Restaurant's `printTills`: the page reads the whole list with the settings document and saves it
 * whole with this branch's entry changed, so it takes the Restaurant settings' right (a role without it, or without a
 * right to read the branch's registers, is told so rather than shown an empty choice).
 */
export function PrintTillCard({
  branchId,
  registers,
  initial,
  version,
  onSaved,
}: {
  branchId: string;
  /** The branch's switched-on registers; null when the person may not read them. */
  registers: readonly PrintTillChoice[] | null;
  /** Every branch's printing till; null when the person may not read Settings → Restaurant. */
  initial: readonly PrintTill[] | null;
  /** The Restaurant section's fingerprint the page read: the save is refused when someone else changed it since. */
  version: string | null;
  onSaved: (tills: PrintTill[], version: string | null) => void;
}) {
  const t = useTranslations("restaurant.stations.printTill");
  const [saved, setSaved] = useState<PrintTill[]>(() => [...(initial ?? [])]);
  const current = useMemo(() => saved.find((entry) => entry.locationId === branchId)?.registerId ?? "", [saved, branchId]);
  const [chosen, setChosen] = useState(current);
  const [isSaving, setIsSaving] = useState(false);

  if (initial === null || registers === null) {
    return (
      <Card data-print-till="unavailable">
        <CardContent className="space-y-1 px-4">
          <h2 className="font-medium">{t("title")}</h2>
          <p className="text-small text-ink-3">{t("unavailable")}</p>
        </CardContent>
      </Card>
    );
  }

  // A till chosen before and since switched off or moved stays named, so it can be changed.
  const known = registers.some((register) => register.id === current);
  const save = async () => {
    setIsSaving(true);
    const next = [...saved.filter((entry) => entry.locationId !== branchId), ...(chosen ? [{ locationId: branchId, registerId: chosen }] : [])];
    try {
      const nextVersion = await saveRestaurantSection({ printTills: next }, version);
      setSaved(next);
      onSaved(next, nextVersion);
      toast.success(chosen ? t("saved") : t("cleared"));
    } catch (error) {
      toast.error(isRestaurantSettingsConflict(error) ? t("conflict") : describeApiError(error, t("saveFailed")));
    } finally {
      setIsSaving(false);
    }
  };

  return (
    <Card data-print-till={current || "none"}>
      <CardContent className="space-y-3 px-4">
        <div className="space-y-1">
          <h2 className="flex items-center gap-2 font-medium">
            <Printer className="size-4 text-ink-3" aria-hidden />
            {t("title")}
          </h2>
          <p className="text-small text-ink-3">{t("description")}</p>
        </div>
        {registers.length === 0 ? (
          <p className="text-small text-ink-3" data-print-till-no-registers="">
            {t("noRegisters")}
          </p>
        ) : (
          <div className="flex flex-wrap items-end gap-3">
            <label className="grid gap-1.5 text-small">
              <span className="font-medium">{t("label")}</span>
              <NativeSelect value={chosen} onChange={(event) => setChosen(event.target.value)} aria-label={t("label")} className="min-w-56" data-print-till-select="">
                <option value="">{t("none")}</option>
                {registers.map((register) => (
                  <option key={register.id} value={register.id}>
                    {register.code ? `${register.name} (${register.code})` : register.name}
                  </option>
                ))}
                {current && !known ? <option value={current}>{t("unknownRegister")}</option> : null}
              </NativeSelect>
            </label>
            <Button type="button" variant={chosen === current ? "outline" : "primary"} onClick={() => void save()} disabled={chosen === current || isSaving} data-save-print-till="">
              {isSaving ? <Loader2 className="size-4 animate-spin" /> : null}
              {t("save")}
            </Button>
          </div>
        )}
        <p className="text-caption text-ink-3">{t("hint")}</p>
      </CardContent>
    </Card>
  );
}
