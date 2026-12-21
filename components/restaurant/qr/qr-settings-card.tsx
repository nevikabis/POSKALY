"use client";

import { useTranslations } from "next-intl";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Segmented } from "@/components/settings/fields/segmented";
import { SettingList, SettingRow, SettingSwitchItem } from "@/components/settings/fields/setting-row";
import { QR_CARD_BOUNDS, QR_ORDER_INTAKES, type RestaurantSettings } from "@/lib/settings/sections/restaurant";

/**
 * rst-t6 (posmic qr-card-panel, cut down): Settings → Restaurant's QR ordering card: whether a guest's order waits for a
 * person or goes straight to the kitchen, and what the table's printed QR card says (headline, subline, the three steps,
 * the shop's ways to pay from Settings → Payments).
 */
export function QrSettingsCard({ settings, updateField }: { settings: RestaurantSettings; updateField: (path: string, value: unknown) => void }) {
  const t = useTranslations("restaurant.qr.settings");
  const card = settings.qrCard;
  return (
    <Card data-restaurant-qr="">
      <CardHeader>
        <CardTitle>{t("title")}</CardTitle>
      </CardHeader>
      <CardContent>
        <SettingList>
          <SettingRow label={<span id="restaurant-qr-intake-label">{t("intake")}</span>} hint={t("intakeHint")}>
            <Segmented
              labelledBy="restaurant-qr-intake-label"
              className="w-full grid-cols-2"
              value={settings.qrOrders}
              options={QR_ORDER_INTAKES.map((intake) => ({ id: intake, label: t(`intakes.${intake}`) }))}
              onChange={(intake) => updateField("restaurant.qrOrders", intake)}
            />
          </SettingRow>
          <SettingRow inputId="restaurant-qr-headline" label={t("headline")} hint={t("headlineHint")}>
            <Input id="restaurant-qr-headline" maxLength={QR_CARD_BOUNDS.headline} value={card.headline} onChange={(event) => updateField("restaurant.qrCard", { ...card, headline: event.target.value })} />
          </SettingRow>
          <SettingRow inputId="restaurant-qr-subline" label={t("subline")} hint={t("sublineHint")}>
            <Input id="restaurant-qr-subline" maxLength={QR_CARD_BOUNDS.subline} value={card.subline} onChange={(event) => updateField("restaurant.qrCard", { ...card, subline: event.target.value })} />
          </SettingRow>
          <SettingSwitchItem title={t("showSteps")} description={t("showStepsHint")} checked={card.showSteps} onCheckedChange={(on) => updateField("restaurant.qrCard", { ...card, showSteps: on })} />
          <SettingSwitchItem title={t("showPayNames")} description={t("showPayNamesHint")} checked={card.showPayNames} onCheckedChange={(on) => updateField("restaurant.qrCard", { ...card, showPayNames: on })} />
        </SettingList>
      </CardContent>
    </Card>
  );
}
