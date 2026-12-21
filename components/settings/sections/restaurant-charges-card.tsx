"use client";

import { useState } from "react";
import { useTranslations } from "next-intl";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { SettingList, SettingRow, SettingSwitchItem, SettingUnit } from "@/components/settings/fields/setting-row";
import { SERVICE_CHARGE_ORDERS, TIP_BOUNDS, type RestaurantSettings } from "@/lib/settings/sections/restaurant";

/** The tip presets as typed ("5, 10, 15"): 1 to 4 percentages above 0 and up to 100, ascending, each once; null otherwise. */
function presetsOf(text: string): number[] | null {
  const values = text.split(/[,\s]+/).filter(Boolean).map(Number);
  const { min, max, value } = TIP_BOUNDS.tipPresets;
  if (values.length < min || values.length > max) return null;
  for (let index = 0; index < values.length; index += 1) {
    const entry = values[index]!;
    if (!Number.isFinite(entry) || entry <= value.min || entry > value.max || Math.round(entry * 100) / 100 !== entry) return null;
    if (index > 0 && entry <= values[index - 1]!) return null;
  }
  return values;
}

/**
 * rst-t3 (Posmic RST8 D-373, D-549): Settings → Restaurant's service charge (its percent, the orders it is added to,
 * whether it is taxed) and the tip percentages the checkout offers.
 */
export function RestaurantChargesCard({ settings, updateField }: { settings: RestaurantSettings; updateField: (path: string, value: unknown) => void }) {
  const t = useTranslations("restaurant.settings");
  const [percentDraft, setPercentDraft] = useState<string | null>(null);
  const [presetsDraft, setPresetsDraft] = useState<string | null>(null);
  const percentInvalid = percentDraft !== null && !(Number(percentDraft) >= 0 && Number(percentDraft) <= TIP_BOUNDS.serviceChargePercent.max);
  const presetsInvalid = presetsDraft !== null && presetsOf(presetsDraft) === null;

  const typePercent = (text: string) => {
    setPercentDraft(text);
    const value = Number(text);
    if (text.trim() !== "" && value >= 0 && value <= TIP_BOUNDS.serviceChargePercent.max) updateField("restaurant.serviceChargePercent", Math.round(value * 100) / 100);
  };
  const typePresets = (text: string) => {
    setPresetsDraft(text);
    const presets = presetsOf(text);
    if (presets) updateField("restaurant.tipPresets", presets);
  };
  const toggleOrder = (order: (typeof SERVICE_CHARGE_ORDERS)[number], on: boolean) => {
    const next = SERVICE_CHARGE_ORDERS.filter((entry) => (entry === order ? on : settings.serviceChargeOn.includes(entry)));
    updateField("restaurant.serviceChargeOn", next);
  };

  return (
    <Card data-restaurant-charges="">
      <CardHeader>
        <CardTitle>{t("serviceCharge.title")}</CardTitle>
      </CardHeader>
      <CardContent>
        <SettingList>
          <SettingRow inputId="restaurant-service-charge" label={t("serviceCharge.percent")} hint={t("serviceCharge.percentHint", { max: TIP_BOUNDS.serviceChargePercent.max })} align="start">
            <div className="space-y-1">
              <div className="flex items-center gap-2">
                <Input
                  id="restaurant-service-charge"
                  inputMode="decimal"
                  className="w-24"
                  value={percentDraft ?? String(settings.serviceChargePercent)}
                  onChange={(event) => typePercent(event.target.value)}
                  onBlur={() => !percentInvalid && setPercentDraft(null)}
                  aria-invalid={percentInvalid || undefined}
                />
                <SettingUnit>%</SettingUnit>
              </div>
            </div>
          </SettingRow>
          {settings.serviceChargePercent > 0 ? (
            <>
              {SERVICE_CHARGE_ORDERS.map((order) => (
                <SettingSwitchItem
                  key={order}
                  title={t(`serviceCharge.orders.${order}`)}
                  description={t("serviceCharge.on")}
                  checked={settings.serviceChargeOn.includes(order)}
                  onCheckedChange={(on) => toggleOrder(order, on)}
                />
              ))}
              <SettingSwitchItem
                title={t("serviceCharge.taxed")}
                description={t("serviceCharge.taxedHint")}
                checked={settings.serviceChargeTaxed}
                onCheckedChange={(on) => updateField("restaurant.serviceChargeTaxed", on)}
              />
              <p className="text-caption text-ink-3">{t("serviceCharge.rules")}</p>
            </>
          ) : null}
          <SettingRow inputId="restaurant-tip-presets" label={t("till.tipPresets")} hint={t("till.tipPresetsHint")} align="start">
            <div className="space-y-1">
              <Input
                id="restaurant-tip-presets"
                className="w-40"
                value={presetsDraft ?? settings.tipPresets.join(", ")}
                onChange={(event) => typePresets(event.target.value)}
                onBlur={() => !presetsInvalid && setPresetsDraft(null)}
                aria-invalid={presetsInvalid || undefined}
              />
              {presetsInvalid ? (
                <p role="alert" className="text-sm text-destructive">
                  {t("till.tipPresetsInvalid")}
                </p>
              ) : null}
            </div>
          </SettingRow>
        </SettingList>
      </CardContent>
    </Card>
  );
}
