"use client";

import { Plus } from "@/components/icons/i/plus";
import { Trash2 } from "@/components/icons/i/trash-2";
import { useTranslations } from "next-intl";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { NativeSelect } from "@/components/ui/native-select";
import { NumberInput } from "@/components/ui/number-input";
import { NO_SHOW_DEPOSITS, RST_T5_BOUNDS, TABLE_HOLD_MINUTES, type RestaurantSettings, type ServicePeriod } from "@/lib/settings/sections/restaurant";

/**
 * rst-t5 (Posmic CG-47, D-500; CG-18, D-463; CG3 W4-T7): Settings → Restaurant's service periods (menu windows and
 * waiters' shifts: breakfast, lunch, dinner by default, or the business's own, with their hours; an end at or before
 * the start runs past midnight), and the bookings' rules: how long a table is held before a booking, and what becomes
 * of a deposit when the guests do not come. Saved with the section.
 */
export function RestaurantPeriodsCard({ settings, updateField, readOnly = false }: { settings: RestaurantSettings; updateField: (path: string, value: unknown) => void; readOnly?: boolean }) {
  const t = useTranslations("restaurant.settings.service");
  const tb = useTranslations("restaurant.settings.deposits");
  const tPeriod = useTranslations("restaurant.periods");
  const setPeriods = (next: ServicePeriod[]) => updateField("restaurant.servicePeriods", next);
  const keyOf = (name: string, taken: readonly string[]) => {
    const base = name.toLowerCase().replace(/[^a-z0-9]+/g, "_").replace(/^_+|_+$/g, "").slice(0, 24) || "period";
    let key = base;
    for (let n = 2; taken.includes(key); n += 1) key = `${base}_${n}`;
    return key;
  };

  return (
    <>
      <Card data-restaurant-periods="">
        <CardHeader>
          <CardTitle>{t("periods")}</CardTitle>
          <CardDescription>{t("periodsHint")}</CardDescription>
        </CardHeader>
        <CardContent className="space-y-2">
          {settings.servicePeriods.map((period, index) => (
            <div key={period.key} className="flex flex-wrap items-center gap-2" data-period-row={period.key}>
              <Input
                value={period.name || (tPeriod.has(period.key) ? tPeriod(period.key) : period.key)}
                onChange={(event) => setPeriods(settings.servicePeriods.map((each, at) => (at === index ? { ...each, name: event.target.value } : each)))}
                maxLength={RST_T5_BOUNDS.servicePeriods.name}
                className="h-9 w-40"
                aria-label={t("periodName")}
                disabled={readOnly}
              />
              <Input type="time" value={period.start} onChange={(event) => setPeriods(settings.servicePeriods.map((each, at) => (at === index ? { ...each, start: event.target.value } : each)))} className="h-9 w-32" aria-label={t("periodStart")} disabled={readOnly} />
              <span className="text-muted-foreground">–</span>
              <Input type="time" value={period.end} onChange={(event) => setPeriods(settings.servicePeriods.map((each, at) => (at === index ? { ...each, end: event.target.value } : each)))} className="h-9 w-32" aria-label={t("periodEnd")} disabled={readOnly} />
              <Button type="button" size="icon" variant="ghost" aria-label={t("removePeriod")} onClick={() => setPeriods(settings.servicePeriods.filter((_, at) => at !== index))} disabled={readOnly}>
                <Trash2 className="size-4" />
              </Button>
            </div>
          ))}
          <Button
            type="button"
            size="sm"
            variant="secondary"
            disabled={readOnly || settings.servicePeriods.length >= RST_T5_BOUNDS.servicePeriods.max}
            onClick={() => {
              const name = t("newPeriod");
              setPeriods([...settings.servicePeriods, { key: keyOf(name, settings.servicePeriods.map((each) => each.key)), name, start: "18:00", end: "22:00" }]);
            }}
            data-period-add=""
          >
            <Plus className="size-4" />
            {t("addPeriod")}
          </Button>
        </CardContent>
      </Card>

      <Card data-restaurant-deposits="">
        <CardHeader>
          <CardTitle>{tb("title")}</CardTitle>
        </CardHeader>
        <CardContent className="space-y-5">
          <div className="max-w-xs space-y-2" data-hold-before-booking="">
            <Label htmlFor="restaurant-hold-before-booking">{tb("hold")}</Label>
            <div className="flex items-center gap-2">
              <NumberInput
                id="restaurant-hold-before-booking"
                min={TABLE_HOLD_MINUTES.min}
                max={TABLE_HOLD_MINUTES.max}
                step={5}
                whenEmpty={TABLE_HOLD_MINUTES.default}
                normalize={Math.trunc}
                value={settings.holdBeforeBookingMinutes}
                onValueChange={(value) => updateField("restaurant.holdBeforeBookingMinutes", value ?? TABLE_HOLD_MINUTES.default)}
                disabled={readOnly}
              />
              <span className="text-small text-ink-3">{tb("minutes")}</span>
            </div>
            <p className="text-caption text-ink-3">{tb("holdHint")}</p>
          </div>
          <div className="max-w-sm space-y-2">
            <Label htmlFor="restaurant-no-show-deposit">{tb("noShow")}</Label>
            <NativeSelect id="restaurant-no-show-deposit" value={settings.noShowDeposit} onChange={(event) => updateField("restaurant.noShowDeposit", event.target.value)} data-no-show-deposit={settings.noShowDeposit} disabled={readOnly}>
              {NO_SHOW_DEPOSITS.map((rule) => (
                <option key={rule} value={rule}>
                  {tb(`rules.${rule}`)}
                </option>
              ))}
            </NativeSelect>
            <p className="text-caption text-ink-3">{tb("noShowHint")}</p>
          </div>
          <div className="max-w-xs space-y-2">
            <Label htmlFor="restaurant-deposit-notice">{tb("notice")}</Label>
            <div className="flex items-center gap-2">
              <NumberInput
                id="restaurant-deposit-notice"
                min={RST_T5_BOUNDS.depositNoticeHours.min}
                max={RST_T5_BOUNDS.depositNoticeHours.max}
                step={1}
                whenEmpty={0}
                normalize={(value) => Math.round(value)}
                value={settings.depositNoticeHours}
                onValueChange={(value) => updateField("restaurant.depositNoticeHours", value ?? 0)}
                disabled={readOnly}
              />
              <span className="text-small text-ink-3">{tb("hours")}</span>
            </div>
            <p className="text-caption text-ink-3">{tb("noticeHint")}</p>
          </div>
        </CardContent>
      </Card>
    </>
  );
}
