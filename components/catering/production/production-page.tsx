"use client";

import { useCallback, useEffect, useState } from "react";
import { useTranslations } from "next-intl";
import { PageHeader } from "@/components/common/page-header";
import { PageShell } from "@/components/common/page-shell";
import { Button } from "@/components/ui/button";
import { DateField } from "@/components/ui/date-field";
import { Label } from "@/components/ui/label";
import { NativeSelect } from "@/components/ui/native-select";
import { toast } from "@/components/ui/toast-notification";
import { useFallbackTranslator } from "@/hooks/use-fallback-translator";
import { describeApiError } from "@/lib/api/client";
import { PrepSheet } from "./prep-sheet";
import { ProductionClosed } from "./production-closed";
import { pGet, todayDay, type DayPlan, type ProductionRun, type ProductionStatus } from "./production-api";
import { RunCard } from "./run-card";
import { SessionPlanRow } from "./session-plan-row";
import { ShortageList } from "./shortage-list";

type Tab = "plan" | "prep" | "ingredients" | "runs";

/**
 * BT Catering C3 (D-807): Catering → Production: a branch's day. The sessions served that day with their plans and runs, the
 * prep sheet (printable), the ingredients against stock with the shortages and their one-click requisition, and the day's
 * runs (issue, close with returns, void). Without the inventory module the page says why and stays closed.
 */
export function ProductionPage({ branches, workingBranchId }: { branches: Array<{ id: string; name: string }>; workingBranchId: string | null }) {
  const t = useFallbackTranslator(useTranslations());
  const [status, setStatus] = useState<ProductionStatus | null>(null);
  const [branchId, setBranchId] = useState<string>(workingBranchId ?? branches[0]?.id ?? "");
  const [day, setDay] = useState<string>(todayDay());
  const [tab, setTab] = useState<Tab>("plan");
  const [plan, setPlan] = useState<DayPlan | null>(null);
  const [runs, setRuns] = useState<ProductionRun[]>([]);

  useEffect(() => {
    pGet<ProductionStatus>("/status")
      .then(setStatus)
      .catch((error) => toast.error(describeApiError(error, t("catering.c3.loadFailed", "It could not be loaded"))));
  }, [t]);

  const load = useCallback(async () => {
    if (!status?.available || !branchId || !day) return;
    try {
      const [dayPlan, list] = await Promise.all([pGet<DayPlan>("/day", { day, locationId: branchId }), pGet<{ runs: ProductionRun[] }>("/runs", { day, locationId: branchId })]);
      setPlan(dayPlan);
      setRuns(list.runs);
    } catch (error) {
      toast.error(describeApiError(error, t("catering.c3.loadFailed", "It could not be loaded")));
    }
  }, [status?.available, branchId, day, t]);
  useEffect(() => void load(), [load]);

  const tabs: Array<[Tab, string]> = [
    ["plan", t("catering.c3.tab.plan", "Sessions")],
    ["prep", t("catering.c3.tab.prep", "Prep sheet")],
    ["ingredients", t("catering.c3.tab.ingredients", "Ingredients and shortages")],
    ["runs", t("catering.c3.tab.runs", "Runs")],
  ];

  return (
    <PageShell data-testid="catering-production">
      <div className="print:hidden">
        <PageHeader title={t("nav.cateringProduction", "Cooking plan")} description={t("catering.c3.description", "What the kitchen cooks for each day's events, what it needs, and what is short.")} />
      </div>
      {status && !status.available ? <ProductionClosed reason={status.reason} /> : null}
      {status?.available ? (
        <>
          <div className="flex flex-wrap items-end gap-3 print:hidden">
            {branches.length > 1 ? (
              <NativeSelect className="w-56" aria-label={t("catering.c3.branch", "Branch")} value={branchId} onChange={(event) => setBranchId(event.target.value)}>
                {branches.map((branch) => (
                  <option key={branch.id} value={branch.id}>
                    {branch.name}
                  </option>
                ))}
              </NativeSelect>
            ) : null}
            <Label className="sr-only" htmlFor="catering-day">{t("catering.c3.day", "Day")}</Label>
            <DateField className="w-44" id="catering-day" value={day} onChange={setDay} />
            <div className="flex flex-wrap gap-1" role="tablist">
              {tabs.map(([key, label]) => (
                <Button key={key} size="sm" role="tab" aria-selected={tab === key} variant={tab === key ? "secondary" : "ghost"} onClick={() => setTab(key)}>
                  {label}
                </Button>
              ))}
            </div>
            {tab === "prep" ? (
              <Button size="sm" variant="outline" onClick={() => window.print()}>
                {t("catering.c3.prep.print", "Print prep sheet")}
              </Button>
            ) : null}
          </div>

          {plan ? (
            <>
              {plan.problems.length ? (
                <ul className="list-disc rounded-control border border-status-warning-line bg-status-warning-soft py-2 ps-8 pe-3 text-small text-status-warning-ink print:hidden">
                  {plan.problems.map((problem) => (
                    <li key={problem}>{problem}</li>
                  ))}
                </ul>
              ) : null}
              {tab === "plan" ? (
                plan.sessions.length === 0 ? (
                  <p className="text-small text-ink-3">{t("catering.c3.noSessions", "No confirmed event is served at this branch on this day.")}</p>
                ) : (
                  <ul className="divide-y divide-border rounded-control border border-border">
                    {plan.sessions.map((session) => (
                      <SessionPlanRow key={session.sessionId} plan={session} canPlan={plan.can.plan} onRun={() => void load()} />
                    ))}
                  </ul>
                )
              ) : null}
              {tab === "prep" ? <PrepSheet plan={plan} /> : null}
              {tab === "ingredients" ? <ShortageList forecast={plan.ingredients} scope={{ day: plan.day, locationId: plan.location.id }} canRaise={status.requisitions && plan.can.plan} requisitionsOff={!status.requisitions && plan.can.plan} /> : null}
              {tab === "runs" ? (
                runs.length === 0 ? (
                  <p className="text-small text-ink-3">{t("catering.c3.noRuns", "No production run on this day yet.")}</p>
                ) : (
                  <div className="space-y-3">
                    {runs.map((run) => (
                      <RunCard key={run.id} run={run} onChanged={() => void load()} />
                    ))}
                  </div>
                )
              ) : null}
            </>
          ) : null}
        </>
      ) : null}
    </PageShell>
  );
}
