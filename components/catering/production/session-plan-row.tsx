"use client";

import { useState } from "react";
import { useTranslations } from "next-intl";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { toast } from "@/components/ui/toast-notification";
import { useFallbackTranslator } from "@/hooks/use-fallback-translator";
import { describeApiError } from "@/lib/api/client";
import { hhmm } from "@/lib/catering/catering-api";
import { newKey, pPost, qty, type ProductionRun, type SessionPlan } from "./production-api";

/**
 * BT Catering C3 (D-807): one session's plan: guests, buffer, each dish's portions (a dish without a recipe says so), the
 * problems of the recipes (a unit that does not convert, a variant gone), and its run: "Make the run" when it has none (the
 * key is kept for a retry of the same click; the session's run that is not void answers a second one).
 */
export function SessionPlanRow({ plan, canPlan, onRun }: { plan: SessionPlan; canPlan: boolean; onRun: (run: ProductionRun) => void }) {
  const t = useFallbackTranslator(useTranslations());
  const [key, setKey] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const make = async () => {
    const attempt = key ?? newKey();
    setKey(attempt);
    setBusy(true);
    try {
      const answer = await pPost<{ run: ProductionRun; replayed: boolean }>("/runs", { sessionId: plan.sessionId }, attempt);
      setKey(null);
      onRun(answer.run);
      toast.success(t("catering.c3.run.made", "Production run made"));
    } catch (error) {
      toast.error(describeApiError(error, t("catering.c3.saveFailed", "It could not be saved")));
    } finally {
      setBusy(false);
    }
  };

  const canMake = canPlan && !plan.run && plan.sessionStatus === "planned" && (plan.eventStatus === "confirmed" || plan.eventStatus === "in_production");

  return (
    <li className="space-y-2 px-3 py-3" data-testid="catering-production-session">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div>
          <p className="font-medium">
            {plan.eventNumber} · {plan.sessionName}
          </p>
          <p className="text-caption text-ink-3">
            {plan.serveDate}
            {plan.serveAt ? ` ${hhmm(plan.serveAt)}` : ""} · {t("catering.c3.guests", "Guests")} {plan.guests} · {t("catering.c3.buffer", "Buffer")} {qty(plan.bufferPercent)}%
          </p>
        </div>
        <div className="flex items-center gap-2">
          {plan.run ? <Badge variant={plan.run.status === "planned" ? "info" : plan.run.status === "closed" ? "success" : "neutral"}>{t(`catering.c3.run.status.${plan.run.status}`, plan.run.status)}</Badge> : null}
          {canMake ? (
            <Button size="sm" disabled={busy} onClick={make}>
              {t("catering.c3.run.make", "Make the run")}
            </Button>
          ) : null}
        </div>
      </div>
      <ul className="grid grid-cols-1 gap-x-6 text-small sm:grid-cols-2">
        {plan.dishes.map((dish) => (
          <li key={dish.menuLineId} className="flex justify-between gap-2">
            <span>
              {dish.name}
              {dish.hasRecipe ? null : <span className="ms-2 text-caption text-status-warning-ink">{t("catering.c3.noRecipeShort", "no recipe")}</span>}
            </span>
            <span className="tabular-nums">{qty(dish.portions)}</span>
          </li>
        ))}
      </ul>
      {plan.problems.length ? (
        <ul className="list-disc ps-5 text-caption text-status-warning-ink">
          {plan.problems.map((problem) => (
            <li key={problem}>{problem}</li>
          ))}
        </ul>
      ) : null}
    </li>
  );
}
