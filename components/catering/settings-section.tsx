"use client";

import { useEffect, useState } from "react";
import { useTranslations } from "next-intl";
import { FormSection, SettingsCard } from "@/components/common/form-layout";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { NativeSelect } from "@/components/ui/native-select";
import { toast } from "@/components/ui/toast-notification";
import { describeApiError } from "@/lib/api/client";
import { BILL_GUESTS, cGet, cPut, type CateringSettings } from "@/lib/catering/catering-api";

/**
 * BT C1 Catering (D-805; §9.3): Settings → Catering (catering.manage): the first advance a confirm needs, the cancellation
 * steps (cancelled at least so many days ahead, keep this percent of the contract, never more than was paid), the guests
 * the final bill counts, the guest lock, the cooking plan's margin, the kitchen's daily capacity (a warning) and the
 * instalment reminder.
 */

const BOOKING_NUMBERS = ["minAdvancePercent", "guestLockDays", "reminderDaysBefore"] as const;
const KITCHEN_NUMBERS = ["productionBufferPercent"] as const;
const ROW = "flex items-center justify-between gap-4 py-3 first:pt-0 last:pb-0";
const digits = (value: string) => Number(value.replace(/\D/g, "") || 0);

export function CateringSettingsSection() {
  const t = useTranslations("catering.c1.settings");
  const [settings, setSettings] = useState<CateringSettings | null>(null);
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    cGet<CateringSettings>("/settings")
      .then(setSettings)
      .catch((error) => toast.error(describeApiError(error, t("loadFailed"))));
  }, [t]);

  const save = async () => {
    if (!settings) return;
    setSaving(true);
    try {
      setSettings(await cPut<CateringSettings>("/settings", settings));
      toast.success(t("saved"));
    } catch (error) {
      toast.error(describeApiError(error, t("saveFailed")));
    } finally {
      setSaving(false);
    }
  };

  if (!settings) return null;
  const steps = settings.cancelSteps;
  const setStep = (index: number, patch: Partial<{ daysBefore: number; keepPercent: number }>) => setSettings({ ...settings, cancelSteps: steps.map((step, at) => (at === index ? { ...step, ...patch } : step)) });
  const numberRow = (key: (typeof BOOKING_NUMBERS)[number] | (typeof KITCHEN_NUMBERS)[number]) => (
    <label key={key} className={ROW}>
      <span>
        {t(key)}
        <span className="block text-caption text-ink-3">{t(`${key}Hint`)}</span>
      </span>
      <Input className="w-28" inputMode="numeric" value={String(settings[key])} onChange={(event) => setSettings({ ...settings, [key]: digits(event.target.value) })} />
    </label>
  );
  return (
    <section className="max-w-2xl space-y-6 text-small" data-testid="catering-settings">
      <SettingsCard title={t("groups.booking")}>
      {BOOKING_NUMBERS.map(numberRow)}
      </SettingsCard>
      <SettingsCard title={t("groups.kitchen")}>
      {KITCHEN_NUMBERS.map(numberRow)}
      <label className={ROW}>
        <span>
          {t("dailyGuestCapacity")}
          <span className="block text-caption text-ink-3">{t("dailyGuestCapacityHint")}</span>
        </span>
        <Input
          className="w-28"
          inputMode="numeric"
          placeholder={t("noLimit")}
          value={settings.dailyGuestCapacity === null ? "" : String(settings.dailyGuestCapacity)}
          onChange={(event) => setSettings({ ...settings, dailyGuestCapacity: event.target.value.trim() === "" ? null : digits(event.target.value) || null })}
        />
      </label>
      <label className={ROW}>
        <span>
          {t("billGuests")}
          <span className="block text-caption text-ink-3">{t("billGuestsHint")}</span>
        </span>
        <NativeSelect className="w-56" value={settings.billGuests} onChange={(event) => setSettings({ ...settings, billGuests: event.target.value as CateringSettings["billGuests"] })}>
          {BILL_GUESTS.map((value) => <option key={value} value={value}>{t(`billGuestsOptions.${value}`)}</option>)}
        </NativeSelect>
      </label>
      </SettingsCard>
      <FormSection title={t("cancelSteps")} description={t("cancelStepsHint")} fullWidth>
        {steps.map((step, index) => (
          <div key={index} className="flex flex-wrap items-center gap-2">
            <span>{t("stepFrom")}</span>
            <Input className="w-20" inputMode="numeric" aria-label={t("daysBefore")} value={String(step.daysBefore)} onChange={(event) => setStep(index, { daysBefore: digits(event.target.value) })} />
            <span>{t("stepDays")}</span>
            <Input className="w-20" inputMode="numeric" aria-label={t("keepPercent")} value={String(step.keepPercent)} onChange={(event) => setStep(index, { keepPercent: digits(event.target.value) })} />
            <span>{t("stepKeep")}</span>
            {steps.length > 1 ? (
              <Button size="sm" variant="ghost" onClick={() => setSettings({ ...settings, cancelSteps: steps.filter((_, at) => at !== index) })}>
                {t("removeStep")}
              </Button>
            ) : null}
          </div>
        ))}
        {steps.length < 10 ? (
          <Button size="sm" variant="outline" onClick={() => setSettings({ ...settings, cancelSteps: [...steps, { daysBefore: 14, keepPercent: 25 }] })}>
            {t("addStep")}
          </Button>
        ) : null}
      </FormSection>
      <div className="flex justify-end">
        <Button onClick={() => void save()} disabled={saving}>{t("save")}</Button>
      </div>
    </section>
  );
}
