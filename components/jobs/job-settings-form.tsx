"use client";

import { useEffect, useState } from "react";
import { useTranslations } from "next-intl";
import { CurrencyNumberInput } from "@/components/ui/currency-input";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { NativeSelect } from "@/components/ui/native-select";
import { Skeleton } from "@/components/ui/skeleton";
import { Switch } from "@/components/ui/switch";
import { Textarea } from "@/components/ui/textarea";
import { toast } from "@/components/ui/toast-notification";
import { FormActionBar } from "@/components/common/action-bar";
import { EmptyState } from "@/components/common/empty-state";
import { PageShell } from "@/components/common/page-shell";
import { PageHeader } from "@/components/common/page-header";
import { useFallbackTranslator } from "@/hooks/use-fallback-translator";
import { describeApiError } from "@/lib/api/client";
import { useCurrency } from "@/providers/currency-provider";
import { getSettings, saveSettings, type JobSettings } from "./jobs-client";
import { num } from "./jobs-format";

/**
 * SV22 Job settings (`/jobs/settings`), archetype A4 with a sticky save bar: the service level hours per priority, how long a
 * quote is valid and the check fee, whether customers approve online, the signature at hand over and the default warranty, and
 * the terms printed on the intake slip with its QR. Needs `jobs.manage`.
 */
export function JobSettingsForm() {
  const tSafe = useFallbackTranslator(useTranslations());
  const { currency } = useCurrency();
  const [saved, setSaved] = useState<JobSettings | null>(null);
  const [draft, setDraft] = useState<JobSettings | null>(null);
  const [failed, setFailed] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [fee, setFee] = useState<number | undefined>(undefined);

  const load = () => {
    setFailed(null);
    getSettings()
      .then((settings) => {
        setSaved(settings);
        setDraft(settings);
        setFee(num(settings.checkFee));
      })
      .catch((error) => setFailed(describeApiError(error, tSafe("cg3Jobs.loadFailed", "Could not load this"))));
  };
  useEffect(load, []); // eslint-disable-line react-hooks/exhaustive-deps

  if (failed) {
    return (
      <PageShell width="form">
        <EmptyState kind="error" title={tSafe("cg3Jobs.errorTitle", "Could not load this")} description={failed} onRetry={load} retryLabel={tSafe("cg3Jobs.retry", "Try again")} />
      </PageShell>
    );
  }
  if (!draft || !saved) {
    return (
      <PageShell width="form" aria-busy="true">
        <Skeleton className="h-16 w-full" />
        <Skeleton className="h-40 w-full" />
        <Skeleton className="h-40 w-full" />
      </PageShell>
    );
  }

  const set = <K extends keyof JobSettings>(name: K, value: JobSettings[K]) => setDraft({ ...draft, [name]: value });
  const dirty = JSON.stringify(draft) !== JSON.stringify(saved) || fee !== num(saved.checkFee);
  const hoursField = (name: "normalHours" | "highHours" | "urgentHours", label: string) => (
    <div className="space-y-1.5">
      <Label htmlFor={`job-${name}`}>{label}</Label>
      <div className="flex items-center gap-2">
        <Input id={`job-${name}`} type="number" min={1} max={2160} className="w-24 tabular-nums" value={draft[name]} onChange={(event) => set(name, Number(event.target.value))} />
        <span className="text-small text-ink-2">{tSafe("cg3Jobs.settings.hours", "hours")}</span>
      </div>
    </div>
  );
  const save = async () => {
    setBusy(true);
    try {
      const next = await saveSettings({ normalHours: draft.normalHours, highHours: draft.highHours, urgentHours: draft.urgentHours, quoteValidDays: draft.quoteValidDays, checkFee: fee ?? 0, onlineApproval: draft.onlineApproval, askSignature: draft.askSignature, defaultWarrantyDays: draft.defaultWarrantyDays, terms: draft.terms, printQr: draft.printQr });
      setSaved(next);
      setDraft(next);
      setFee(num(next.checkFee));
      toast.success(tSafe("cg3Jobs.settings.saved", "Job settings saved"));
    } catch (error) {
      toast.error(describeApiError(error, tSafe("cg3Jobs.saveFailed", "Could not save this")));
    } finally {
      setBusy(false);
    }
  };
  const card = "space-y-4 rounded-card border border-border bg-card p-5 shadow-card";

  return (
    <PageShell width="form" data-testid="job-settings">
      <PageHeader title={tSafe("cg3Jobs.settings.title", "Job settings")} description={tSafe("cg3Jobs.settings.help", "The defaults every job starts from.")} />
      <section className={card}>
        <h2 className="text-title-2">{tSafe("cg3Jobs.settings.serviceLevel", "Service level")}</h2>
        <div className="grid gap-4 sm:grid-cols-3">
          {hoursField("normalHours", tSafe("cg3Jobs.priority.normal", "Normal"))}
          {hoursField("highHours", tSafe("cg3Jobs.priority.high", "High"))}
          {hoursField("urgentHours", tSafe("cg3Jobs.priority.urgent", "Urgent"))}
        </div>
        <p className="text-small text-ink-2">{tSafe("cg3Jobs.settings.serviceLevelHelp", "Sets the due time when a job is taken in.")}</p>
      </section>
      <section className={card}>
        <h2 className="text-title-2">{tSafe("cg3Jobs.settings.quotes", "Quotes")}</h2>
        <div className="grid gap-4 sm:grid-cols-2">
          <div className="space-y-1.5">
            <Label htmlFor="job-valid">{tSafe("cg3Jobs.settings.validFor", "Valid for (days)")}</Label>
            <Input id="job-valid" type="number" min={1} max={365} className="w-24 tabular-nums" value={draft.quoteValidDays} onChange={(event) => set("quoteValidDays", Number(event.target.value))} />
          </div>
          <div className="space-y-1.5">
            <Label htmlFor="job-fee">{tSafe("cg3Jobs.settings.checkFee", "Check fee when declined")}</Label>
            <CurrencyNumberInput id="job-fee" currencySymbol={currency.symbol} value={fee} min={0} onValueChange={setFee} />
          </div>
        </div>
        <div className="flex items-center justify-between gap-3">
          <Label htmlFor="job-online" className="text-body">{tSafe("cg3Jobs.settings.online", "Customers can approve online")}</Label>
          <Switch id="job-online" checked={draft.onlineApproval} onCheckedChange={(value) => set("onlineApproval", value)} />
        </div>
      </section>
      <section className={card}>
        <h2 className="text-title-2">{tSafe("cg3Jobs.settings.handOver", "Hand over")}</h2>
        <div className="flex items-center justify-between gap-3">
          <Label htmlFor="job-sign" className="text-body">{tSafe("cg3Jobs.settings.askSignature", "Ask for the customer's signature")}</Label>
          <Switch id="job-sign" checked={draft.askSignature} onCheckedChange={(value) => set("askSignature", value)} />
        </div>
        <div className="space-y-1.5">
          <Label htmlFor="job-warranty">{tSafe("cg3Jobs.settings.defaultWarranty", "Default warranty")}</Label>
          <NativeSelect id="job-warranty" className="w-56" value={String(draft.defaultWarrantyDays)} onChange={(event) => set("defaultWarrantyDays", Number(event.target.value))}>
            <option value="0">{tSafe("cg3Jobs.handover.none", "None")}</option>
            {[30, 90, 180].map((days) => (
              <option key={days} value={days}>
                {tSafe("cg3Jobs.settings.daysOption", "{n} days", { n: days })}
              </option>
            ))}
            {![0, 30, 90, 180].includes(draft.defaultWarrantyDays) ? <option value={draft.defaultWarrantyDays}>{tSafe("cg3Jobs.settings.daysOption", "{n} days", { n: draft.defaultWarrantyDays })}</option> : null}
          </NativeSelect>
        </div>
      </section>
      <section className={card}>
        <h2 className="text-title-2">{tSafe("cg3Jobs.settings.slip", "Intake slip")}</h2>
        <div className="space-y-1.5">
          <Label htmlFor="job-terms">{tSafe("cg3Jobs.settings.terms", "Terms")}</Label>
          <Textarea id="job-terms" rows={4} maxLength={4000} value={draft.terms ?? ""} onChange={(event) => set("terms", event.target.value || null)} />
        </div>
        <div className="flex items-center justify-between gap-3">
          <Label htmlFor="job-qr" className="text-body">{tSafe("cg3Jobs.settings.printQr", "Print a QR to follow the job")}</Label>
          <Switch id="job-qr" checked={draft.printQr} onCheckedChange={(value) => set("printQr", value)} />
        </div>
      </section>
      {/* The one save bar (B3): sticky at the foot of the column, shown after a change. */}
      <FormActionBar
        mode="edit"
        dirty={dirty}
        saving={busy}
        note={tSafe("cg3Jobs.settings.unsaved", "Unsaved changes")}
        saveLabel={tSafe("cg3Jobs.save", "Save")}
        cancelLabel={tSafe("cg3Jobs.settings.discard", "Discard changes")}
        onSave={() => void save()}
        onCancel={() => {
          setDraft(saved);
          setFee(num(saved.checkFee));
        }}
        saveTestId="job-settings-save"
      />
    </PageShell>
  );
}
