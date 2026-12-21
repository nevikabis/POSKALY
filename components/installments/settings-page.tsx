"use client";

import { useEffect, useState } from "react";
import { useLocale } from "next-intl";
import Link from "@/components/language/link";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { NativeSelect } from "@/components/ui/native-select";
import { Skeleton } from "@/components/ui/skeleton";
import { Switch } from "@/components/ui/switch";
import { Textarea } from "@/components/ui/textarea";
import { toast } from "@/components/ui/toast-notification";
import { PageHeader } from "@/components/common/page-header";
import { FormActionBar } from "@/components/common/action-bar";
import { StatusMark } from "@/components/patterns/status-mark";
import { describeApiError } from "@/lib/api/client";
import type { StatusEntry } from "@/lib/status-registry";
import { CircleAlert } from "@/components/icons/filled/circle-alert";
import { CircleCheck } from "@/components/icons/filled/circle-check";
import { CircleMinus } from "@/components/icons/i/circle-minus";
import { formatDay, useSay } from "./format";
import { getSettings, listPlans, saveSettings, type InstallmentSettings, type Plan, type SettingsAnswer } from "./installments-client";
import { LicenceBanner } from "./licence-gate";
import { Card, LoadError, PageFrame, Row } from "./parts";
import { useLoad } from "./use-load";


type Channel = "sms" | "email" | "push";
const CHANNELS: Array<[Channel, string]> = [["sms", "SMS"], ["email", "Email"], ["push", "Portal push"]];

/**
 * IN14 Installment settings (`/installments/settings`, A4 760): rules every contract shares: reminders, late payments, signing,
 * the till, numbering and the licence (read-only). Needs `installments.approve` (nearest rule). One save bar counts unsaved changes.
 */
export function InstallmentSettingsPage() {
  const say = useSay();
  const { load, reload, set } = useLoad<SettingsAnswer>(getSettings, []);
  const [plans, setPlans] = useState<Plan[]>([]);
  useEffect(() => {
    listPlans({ status: "active" }).then((page) => setPlans(page.items)).catch(() => setPlans([]));
  }, []);
  return (
    <PageFrame width={760} testid="installment-settings">
      <PageHeader title={say("settings.title", "Installment settings")} description={say("settings.line", "Rules every installment contract shares.")} />
      {load.state === "loading" ? (
        <div className="space-y-4" aria-busy="true">{[0, 1, 2].map((card) => <Skeleton key={card} className="h-40 w-full" />)}</div>
      ) : load.state === "error" ? (
        <LoadError message={load.message} {...(load.status !== undefined ? { status: load.status } : {})} onRetry={reload} what={say("settings.what", "installment settings")} />
      ) : (
        // A save returns the new version: the form starts again from it, so the bar goes down and the next save sends the current version.
        <Form key={load.data.settings.version} answer={load.data} plans={plans} onSaved={set} />
      )}
    </PageFrame>
  );
}

const LICENCE_LOOK: Record<string, StatusEntry> = {
  licensed: { family: "success", icon: CircleCheck, labelKey: "cg3In.licence.licensed" },
  not_regulated: { family: "neutral", icon: CircleMinus, labelKey: "cg3In.licence.notRegulated" },
  needs_licence: { family: "warning", icon: CircleAlert, labelKey: "cg3In.licence.needs" },
};

function Form({ answer, plans, onSaved }: { answer: SettingsAnswer; plans: Plan[]; onSaved: (answer: SettingsAnswer) => void }) {
  const say = useSay();
  const locale = useLocale();
  const [form, setForm] = useState<InstallmentSettings>(answer.settings);
  const [saving, setSaving] = useState(false);
  const changed = (Object.keys(form) as Array<keyof InstallmentSettings>).filter((key) => JSON.stringify(form[key]) !== JSON.stringify(answer.settings[key])).length;
  const put = <K extends keyof InstallmentSettings>(key: K, value: InstallmentSettings[K]) => setForm((current) => ({ ...current, [key]: value }));
  const toggleChannel = (channel: Channel) => put("channels", form.channels.includes(channel) ? form.channels.filter((entry) => entry !== channel) : [...form.channels, channel]);
  const save = async () => {
    setSaving(true);
    try {
      const { version, ...rest } = form;
      onSaved(await saveSettings({ ...rest, version }));
      toast.success(say("settings.saved", "Settings saved"));
    } catch (error) {
      toast.error(describeApiError(error, say("settings.saveFailed", "Could not save the settings")));
    } finally {
      setSaving(false);
    }
  };
  const lic = answer.licence;
  const toggle = (label: string, key: "remindBefore" | "remindOnDay" | "remindLate3" | "remindLate7") => (
    <label className="flex items-center justify-between gap-3 py-2 text-body"><span>{label}</span><Switch checked={form[key]} onCheckedChange={(value) => put(key, value)} /></label>
  );
  return (
    <>
      <LicenceBanner licence={lic} />
      <Card title={say("settings.reminders", "Reminders")}>
        <div className="divide-y divide-border">
          {toggle(say("settings.remindBefore", "3 days before"), "remindBefore")}
          {toggle(say("settings.remindOnDay", "On the day"), "remindOnDay")}
          {toggle(say("settings.remindLate3", "3 days late"), "remindLate3")}
          {toggle(say("settings.remindLate7", "7 days late"), "remindLate7")}
        </div>
        <div role="group" aria-label={say("settings.channels", "Channels")} className="flex flex-wrap gap-2">
          {CHANNELS.map(([channel, word]) => (
            <button key={channel} type="button" aria-pressed={form.channels.includes(channel)} onClick={() => toggleChannel(channel)} className={`rounded-full border px-3 py-1 text-small ${form.channels.includes(channel) ? "border-action bg-action-soft font-medium" : "border-border"}`}>{say(`settings.channel.${channel}`, word)}</button>
          ))}
        </div>
        <Link href="/settings/messaging/templates" className="text-small underline-offset-4 hover:underline">{say("settings.editWording", "Edit message wording")}</Link>
      </Card>
      <Card title={say("settings.late", "Late payments")}>
        <div className="grid gap-3 sm:grid-cols-2">
          <div className="space-y-1.5"><Label htmlFor="st-default">{say("settings.defaultAfter", "Defaulted after (days late)")}</Label><Input id="st-default" type="number" min={1} max={3650} value={form.defaultAfterDays} onChange={(event) => put("defaultAfterDays", Number(event.target.value))} /></div>
          <div className="space-y-1.5"><Label htmlFor="st-hour">{say("settings.lateHour", "Late fee time of day")}</Label>
            <NativeSelect id="st-hour" value={String(form.lateFeeHour)} onChange={(event) => put("lateFeeHour", Number(event.target.value))}>
              {Array.from({ length: 24 }, (_, hour) => <option key={hour} value={hour}>{String(hour).padStart(2, "0")}:00</option>)}
            </NativeSelect></div>
        </div>
      </Card>
      <Card title={say("settings.signing", "Signing")}>
        <label className="flex items-center justify-between gap-3 text-body"><span>{say("settings.signReschedule", "Ask for a new signature on reschedule")}</span><Switch checked={form.signOnReschedule} onCheckedChange={(value) => put("signOnReschedule", value)} /></label>
        <div className="space-y-1.5"><Label htmlFor="st-terms">{say("settings.terms", "Contract terms")}</Label><Textarea id="st-terms" rows={6} value={form.contractTerms ?? ""} onChange={(event) => put("contractTerms", event.target.value || null)} /><p className="text-caption text-ink-3">{say("settings.termsHelp", "Shown before signing and printed on the contract.")}</p></div>
      </Card>
      <Card title={say("settings.till", "Till")}>
        <label className="flex items-center justify-between gap-3 text-body"><span>{say("settings.offerTill", "Offer installments at the till")}</span><Switch checked={form.offerAtTill} onCheckedChange={(value) => put("offerAtTill", value)} /></label>
        <div className="space-y-1.5"><Label htmlFor="st-plan">{say("settings.defaultPlan", "Default plan")}</Label>
          <NativeSelect id="st-plan" value={form.tillPlanId ?? ""} onChange={(event) => put("tillPlanId", event.target.value || null)}>
            <option value="">{say("settings.noDefault", "No default")}</option>
            {plans.map((plan) => <option key={plan.id} value={plan.id}>{plan.name}</option>)}
          </NativeSelect></div>
      </Card>
      <Card title={say("settings.numbering", "Numbering")}>
        <div className="grid gap-3 sm:grid-cols-2">
          <div className="space-y-1.5"><Label htmlFor="st-cp">{say("settings.contractPrefix", "Contract prefix")}</Label><Input id="st-cp" maxLength={10} value={form.contractPrefix} onChange={(event) => put("contractPrefix", event.target.value)} /></div>
          <div className="space-y-1.5"><Label htmlFor="st-ap">{say("settings.applicationPrefix", "Application prefix")}</Label><Input id="st-ap" maxLength={10} value={form.applicationPrefix} onChange={(event) => put("applicationPrefix", event.target.value)} /></div>
        </div>
      </Card>
      <Card title={say("settings.licence", "Licence")}>
        <dl className="divide-y divide-border">
          <Row label={say("settings.licenceStatus", "Status")} value={<StatusMark entry={LICENCE_LOOK[lic.outcome] ?? LICENCE_LOOK.needs_licence!} label={lic.outcome === "licensed" ? say("licence.licensed", "Licensed") : lic.outcome === "not_regulated" ? say("licence.notRegulated", "Not regulated here") : say("licence.needs", "Licence needed")} />} />
          {lic.licence ? <Row label={say("settings.licenceNumber", "Number")} value={<span className="font-mono">{lic.licence.number}</span>} /> : null}
          {lic.licence?.expiresOn ? <Row label={say("settings.licenceExpires", "Expires")} value={formatDay(lic.licence.expiresOn, locale, true)} /> : null}
        </dl>
        <p className="text-caption text-ink-3">{say("settings.licenceRecordedBy", "Recorded with your licence. Read only.")}</p>
      </Card>
      <FormActionBar
        mode="edit"
        dirty={changed > 0}
        saving={saving}
        note={say("settings.unsaved", "{n} unsaved changes", { n: changed })}
        saveLabel={say("settings.save", "Save")}
        cancelLabel={say("settings.discard", "Discard")}
        onSave={() => void save()}
        onCancel={() => setForm(answer.settings)}
      />
    </>
  );
}
