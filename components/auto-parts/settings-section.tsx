"use client";

import { useState } from "react";
import { useTranslations } from "next-intl";
import { FormActionBar } from "@/components/common/action-bar";
import { EmptyState } from "@/components/common/empty-state";
import { FormField } from "@/components/common/form-dialog";
import { SettingsCard } from "@/components/common/form-layout";
import { ToggleRow } from "@/components/common/toggle-row";
import { UnitInput } from "@/components/gym/gym-ui";
import { Skeleton } from "@/components/ui/skeleton";
import { Textarea } from "@/components/ui/textarea";
import { toast } from "@/components/ui/toast-notification";
import { describeApiError } from "@/lib/api/client";
import { apPut } from "@/lib/auto-parts/auto-parts-api";
import { reminderPreview } from "@/lib/auto-parts/auto-parts-view";
import { useAutoPartsRead } from "@/lib/auto-parts/use-auto-parts-read";
import type { AutoPartsCan } from "./auto-parts-page";

/**
 * BT P Auto Parts (D-777): the shop's auto parts settings: the days a core may come back, the service plan a vehicle starts
 * with (every km, every days), the reminders (on, how many days or km ahead, the km a day assumed, the SMS words).
 * POS-107 3D: two cards (core deposits, service reminders), label over each field, the words of the message with a preview of
 * how it reads, and one Save bar that shows once something changed.
 */

interface Settings {
  coreReturnDays: number;
  remindersOn: boolean;
  reminderLeadDays: number;
  reminderLeadKm: number;
  serviceEveryKm: number;
  serviceEveryDays: number;
  kmPerDay: number;
  reminderTemplate: string | null;
}

type NumberKey = "coreReturnDays" | "serviceEveryKm" | "serviceEveryDays" | "reminderLeadDays" | "reminderLeadKm" | "kmPerDay";

export function SettingsSection({ can }: { can: AutoPartsCan }) {
  const t = useTranslations("autoParts.settings");
  const { data, failure, reload } = useAutoPartsRead<Settings>("/settings");
  const [settings, setSettings] = useState<Settings | null>(null);
  const [saved, setSaved] = useState("");
  const [saving, setSaving] = useState(false);

  const [seen, setSeen] = useState<Settings | null>(null);
  if (data && data !== seen) {
    setSeen(data);
    setSettings(data);
    setSaved(JSON.stringify(data));
  }

  const save = async () => {
    if (!settings) return;
    setSaving(true);
    try {
      const answer = await apPut<Settings>("/settings", settings);
      setSettings(answer);
      setSaved(JSON.stringify(answer));
      toast.success(t("saved"));
    } catch (error) {
      toast.error(describeApiError(error, t("saveFailed")));
    } finally {
      setSaving(false);
    }
  };

  if (failure && !settings) return <EmptyState kind="error" title={t("loadFailed")} failure={failure} onRetry={() => void reload()} retryLabel={t("retry")} />;
  if (!settings) {
    return (
      <div className="space-y-4" aria-busy="true">
        <Skeleton className="h-32 w-full" />
        <Skeleton className="h-96 w-full" />
      </div>
    );
  }

  const editable = can.editSettings;
  const field = (key: NumberKey, label: string, unit: string, help?: string) => (
    <FormField id={`auto-parts-setting-${key}`} label={label} help={help}>
      <UnitInput id={`auto-parts-setting-${key}`} unit={unit} className="pe-14" inputMode="numeric" disabled={!editable} value={String(settings[key])} onChange={(event) => setSettings({ ...settings, [key]: Number(event.target.value.replace(/\D/g, "") || 0) })} />
    </FormField>
  );
  const words = settings.reminderTemplate ?? "";

  return (
    <div className="space-y-4" data-testid="auto-parts-settings">
      <SettingsCard title={t("cardCores")} description={t("cardCoresText")}>
        <div className="grid gap-4 py-4 sm:grid-cols-3">{field("coreReturnDays", t("coreReturnDays"), t("unitDays"), t("coreReturnHelp"))}</div>
      </SettingsCard>
      <SettingsCard title={t("cardReminders")} description={t("cardRemindersText")}>
        <ToggleRow title={t("remindersOn")} description={t("remindersOnHelp")} checked={settings.remindersOn} disabled={!editable} onCheckedChange={(checked) => setSettings({ ...settings, remindersOn: checked })} />
        <div className="space-y-3 py-4">
          <p className="text-small font-semibold text-ink">{t("rowPlan")}</p>
          <div className="grid gap-4 sm:grid-cols-3">
            {field("serviceEveryKm", t("serviceEveryKm"), t("unitKm"))}
            {field("serviceEveryDays", t("serviceEveryDays"), t("unitDays"))}
            {field("kmPerDay", t("kmPerDay"), t("unitKmDay"), t("kmPerDayHelp"))}
          </div>
        </div>
        <div className="space-y-3 py-4">
          <p className="text-small font-semibold text-ink">{t("rowRemind")}</p>
          <div className="grid gap-4 sm:grid-cols-3">
            {field("reminderLeadDays", t("reminderLeadDays"), t("unitDays"))}
            {field("reminderLeadKm", t("reminderLeadKm"), t("unitKm"))}
          </div>
        </div>
        <div className="space-y-3 py-4">
          <FormField id="auto-parts-setting-template" label={t("template")} help={t("templateHelp")}>
            <Textarea id="auto-parts-setting-template" rows={3} maxLength={500} value={words} placeholder={t("templateDefault")} disabled={!editable} onChange={(event) => setSettings({ ...settings, reminderTemplate: event.target.value || null })} />
          </FormField>
          <div className="rounded-field border border-border bg-subtle px-3 py-2" data-testid="auto-parts-reminder-preview">
            <p className="text-caption text-ink-3">{t("preview")}</p>
            <p className="text-body text-ink">{reminderPreview(words || t("templateDefault"), { customer: t("sampleCustomer"), vehicle: t("sampleVehicle"), due: t("sampleDue"), shop: t("sampleShop") })}</p>
          </div>
        </div>
      </SettingsCard>
      {editable ? (
        <FormActionBar mode="edit" dirty={JSON.stringify(settings) !== saved} saving={saving} note={t("unsaved")} saveLabel={t("save")} cancelLabel={t("discard")} onSave={() => void save()} onCancel={() => setSettings(JSON.parse(saved) as Settings)} />
      ) : null}
    </div>
  );
}
