"use client";

import { useCallback, useEffect, useState } from "react";
import { useTranslations } from "next-intl";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { toast } from "@/components/ui/toast-notification";
import { describeApiError } from "@/lib/api/client";
import { hGet, hPut, type RatePlan } from "@/lib/hotel/hotel-api";
import { dayRateInput, type DayRatePlan } from "./front-office-view";

/**
 * BT Wave 3 Lane H6 (D-790): each rate plan's day rate, the price of a day-use stay (same-day arrival and departure), under
 * the rate plans (rates-section.tsx). `hotel.setup` sets or clears it (`PUT /rate-plans/:id/day-rate`); a plan without one
 * sells no day use.
 */
export function DayRatePanel({ plans, canSetup }: { plans: readonly RatePlan[]; canSetup: boolean }) {
  const t = useTranslations("hotel.frontOffice.dayRates");
  const [rates, setRates] = useState<Record<string, string>>({});
  const [busy, setBusy] = useState<string | null>(null);
  const load = useCallback(async () => {
    try {
      const answer = await hGet<{ plans: DayRatePlan[] }>("/day-rates");
      setRates(Object.fromEntries(answer.plans.map((plan) => [plan.ratePlanId, plan.dayRate])));
    } catch (error) {
      toast.error(describeApiError(error, t("loadFailed")));
    }
  }, [t]);
  useEffect(() => void load(), [load]);

  const save = async (planId: string) => {
    const parsed = dayRateInput(rates[planId] ?? "");
    if (!parsed.ok) return toast.error(t("invalid"));
    setBusy(planId);
    try {
      await hPut(`/rate-plans/${planId}/day-rate`, { dayRate: parsed.value });
      toast.success(t("saved"));
      await load();
    } catch (error) {
      toast.error(describeApiError(error, t("saveFailed")));
    } finally {
      setBusy(null);
    }
  };

  if (!plans.length) return null;
  return (
    <div className="space-y-2" data-testid="hotel-day-rates">
      <h3 className="font-semibold">{t("title")}</h3>
      <p className="text-small text-ink-3">{t("help")}</p>
      <ul className="divide-y divide-border rounded-card border border-border text-small bg-card shadow-card">
        {plans.map((plan) => (
          <li key={plan.id} className="flex flex-wrap items-center justify-between gap-2 px-3 py-2">
            <span>
              {plan.roomType.name} · {plan.name}
            </span>
            {canSetup ? (
              <span className="flex items-center gap-2">
                <Input className="w-28" inputMode="decimal" aria-label={t("rate")} placeholder={t("none")} value={rates[plan.id] ?? ""} onChange={(event) => setRates({ ...rates, [plan.id]: event.target.value })} />
                <Button size="sm" variant="secondary" disabled={busy === plan.id} onClick={() => void save(plan.id)}>
                  {t("save")}
                </Button>
              </span>
            ) : (
              <span className="text-ink-3">{rates[plan.id] ?? t("none")}</span>
            )}
          </li>
        ))}
      </ul>
    </div>
  );
}
