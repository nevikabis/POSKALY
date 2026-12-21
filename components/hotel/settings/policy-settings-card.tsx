"use client";

import { useEffect, useState } from "react";
import { useTranslations } from "next-intl";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { toast } from "@/components/ui/toast-notification";
import { describeApiError } from "@/lib/api/client";
import { hGet, hPut } from "@/lib/hotel/hotel-api";
import { fieldProblemsOf, type StayPolicy } from "@/lib/hotel/hotel-booking-api";

/**
 * HC lane C (D-812, HC-11): the cancellation and no-show policy (hotel.setup): free until so many hours before the arrival
 * day's check-in, then a percent of the first nights; a no-show a percent of the first nights. New bookings keep the policy of
 * the day they are made; the desk's cancel, its no-show and the night audit all follow it.
 */

const FIELDS = [
  { key: "freeCancelHours", max: 720 },
  { key: "cancelFeePercent", max: 100 },
  { key: "cancelFeeNights", max: 30 },
  { key: "noShowFeePercent", max: 100 },
  { key: "noShowFeeNights", max: 30 },
] as const;

type Draft = Record<(typeof FIELDS)[number]["key"], string>;

export function PolicySettingsCard() {
  const t = useTranslations("hotel.policySettings");
  const [draft, setDraft] = useState<Draft | null>(null);
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [busy, setBusy] = useState(false);

  const fill = (policy: StayPolicy) => setDraft(Object.fromEntries(FIELDS.map((field) => [field.key, String(policy[field.key])])) as Draft);

  useEffect(() => {
    hGet<StayPolicy>("/stay-policy")
      .then(fill)
      .catch((error) => toast.error(describeApiError(error, t("loadFailed"))));
  }, [t]);

  const save = async () => {
    if (!draft) return;
    const problems: Record<string, string> = {};
    const body: Record<string, number> = {};
    for (const field of FIELDS) {
      const text = draft[field.key].trim();
      const value = Number(text);
      if (!/^\d+$/.test(text) || value > field.max || ((field.key === "cancelFeeNights" || field.key === "noShowFeeNights") && value < 1)) problems[field.key] = t("range", { min: field.key.endsWith("Nights") ? 1 : 0, max: field.max });
      else body[field.key] = value;
    }
    setErrors(problems);
    if (Object.keys(problems).length) return;
    setBusy(true);
    try {
      fill(await hPut<StayPolicy>("/stay-policy", body));
      toast.success(t("saved"));
    } catch (error) {
      setErrors(fieldProblemsOf(error));
      toast.error(describeApiError(error, t("saveFailed")));
    } finally {
      setBusy(false);
    }
  };

  if (!draft) return null;
  return (
    <section className="space-y-3 rounded-card border border-border bg-card p-4 shadow-card" data-testid="hotel-policy-settings">
      <h3 className="text-body font-semibold text-ink">{t("title")}</h3>
      <p className="text-ink-3">{t("intro")}</p>
      {FIELDS.map((field) => (
        <label key={field.key} className="flex flex-wrap items-center justify-between gap-4">
          <span>{t(field.key)}</span>
          <span>
            <Input className="w-32" inputMode="numeric" aria-invalid={Boolean(errors[field.key])} value={draft[field.key]} onChange={(event) => setDraft({ ...draft, [field.key]: event.target.value })} />
            {errors[field.key] ? <span className="block text-caption text-status-danger-ink" role="alert">{errors[field.key]}</span> : null}
          </span>
        </label>
      ))}
      <div className="flex justify-end"><Button disabled={busy} onClick={() => void save()}>{t("save")}</Button></div>
    </section>
  );
}
