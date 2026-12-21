"use client";

import { useCallback, useEffect, useState } from "react";
import { useTranslations } from "next-intl";
import Link from "@/components/language/link";
import { toast } from "@/components/ui/toast-notification";
import { useFallbackTranslator } from "@/hooks/use-fallback-translator";
import { describeApiError } from "@/lib/api/client";
import { ProductionClosed } from "./production-closed";
import { pGet, type EventProduction, type ProductionRun, type ProductionStatus } from "./production-api";
import { RunCard } from "./run-card";
import { SessionPlanRow } from "./session-plan-row";
import { ShortageList } from "./shortage-list";

/**
 * BT Catering C3 (D-807; docs/business-types/19-catering.md §৯.6): the event page's Production tab (C1's page mounts it).
 * Each session's plan and run, the event's ingredients (every session summed, D-817) and shortages with their one-click
 * requisition, and the event's runs. Without the
 * inventory module the tab says why and stays closed.
 */
export default function EventProductionTab({ eventId }: { eventId: string }) {
  const t = useFallbackTranslator(useTranslations());
  const [status, setStatus] = useState<ProductionStatus | null>(null);
  const [plan, setPlan] = useState<EventProduction | null>(null);
  const [runs, setRuns] = useState<ProductionRun[]>([]);

  useEffect(() => {
    pGet<ProductionStatus>("/status")
      .then(setStatus)
      .catch((error) => toast.error(describeApiError(error, t("catering.c3.loadFailed", "It could not be loaded"))));
  }, [t]);

  const load = useCallback(async () => {
    if (!status?.available) return;
    try {
      const [eventPlan, list] = await Promise.all([pGet<EventProduction>(`/events/${eventId}`), pGet<{ runs: ProductionRun[] }>("/runs", { eventId })]);
      setPlan(eventPlan);
      setRuns(list.runs);
    } catch (error) {
      toast.error(describeApiError(error, t("catering.c3.loadFailed", "It could not be loaded")));
    }
  }, [status?.available, eventId, t]);
  useEffect(() => void load(), [load]);

  if (!status) return null;
  if (!status.available) return <ProductionClosed reason={status.reason} />;
  if (!plan) return null;

  return (
    <div className="space-y-6" data-testid="catering-event-production">
      <section className="space-y-2">
        <div className="flex flex-wrap items-baseline justify-between gap-2">
          <h3 className="font-semibold">{t("catering.c3.event.sessions", "Sessions to cook")}</h3>
          <Link className="text-small underline" href="/catering/production">
            {t("catering.c3.event.openDay", "Open the production day")}
          </Link>
        </div>
        {plan.sessions.length === 0 ? (
          <p className="text-small text-ink-3">{t("catering.c3.event.none", "Production is planned once the event is confirmed.")}</p>
        ) : (
          <ul className="divide-y divide-border rounded-control border border-border">
            {plan.sessions.map((session) => (
              <SessionPlanRow key={session.sessionId} plan={session} canPlan={plan.can.plan} onRun={() => void load()} />
            ))}
          </ul>
        )}
      </section>

      {plan.sessions.length ? (
        <section className="space-y-2">
          <h3 className="font-semibold">{t("catering.c3.tab.ingredients", "Ingredients and shortages")}</h3>
          <ShortageList forecast={plan.forecast} scope={{ eventId }} canRaise={status.requisitions && plan.can.plan} requisitionsOff={!status.requisitions && plan.can.plan} />
        </section>
      ) : null}

      <section className="space-y-2">
        <h3 className="font-semibold">{t("catering.c3.tab.runs", "Runs")}</h3>
        {runs.length === 0 ? (
          <p className="text-small text-ink-3">{t("catering.c3.event.noRuns", "No production run for this event yet.")}</p>
        ) : (
          <div className="space-y-3">
            {runs.map((run) => (
              <RunCard key={run.id} run={run} onChanged={() => void load()} />
            ))}
          </div>
        )}
      </section>
    </div>
  );
}
