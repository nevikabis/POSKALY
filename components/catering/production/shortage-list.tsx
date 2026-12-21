"use client";

import { useState } from "react";
import { useTranslations } from "next-intl";
import Link from "@/components/language/link";
import { Button } from "@/components/ui/button";
import { toast } from "@/components/ui/toast-notification";
import { useFallbackTranslator } from "@/hooks/use-fallback-translator";
import { describeApiError } from "@/lib/api/client";
import { newKey, num, pPost, qty, type Forecast } from "./production-api";

/**
 * BT Catering C3 (D-807): the ingredients a plan needs against stock: on hand, what the branch's other sessions up to that
 * day still need, and the shortage (a forecast: nothing is reserved). One click raises one purchase requisition for every
 * shortage (the requisitions service's own; the button shows when Settings → Inventory has requisitions on and the person
 * may plan). The click's key is kept for a retry of the same click, so a double click raises one requisition.
 */
export function ShortageList({
  forecast,
  scope,
  canRaise,
  requisitionsOff = false,
}: {
  forecast: Forecast[];
  /** What the requisition is for: a branch's day or an event. */
  scope: { day: string; locationId: string } | { eventId: string };
  canRaise: boolean;
  /** Settings → Inventory "Purchase requisitions" is off: the button shows, switched off, with where to turn it on. */
  requisitionsOff?: boolean;
}) {
  const t = useFallbackTranslator(useTranslations());
  const [key, setKey] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [raised, setRaised] = useState<{ id: string; number: string } | null>(null);
  const short = forecast.filter((entry) => num(entry.shortage) > 0);

  const raise = async () => {
    const attempt = key ?? newKey();
    setKey(attempt);
    setBusy(true);
    try {
      const requisition = await pPost<{ id: string; number: string }>("/requisition", scope, attempt);
      setRaised({ id: requisition.id, number: requisition.number });
      setKey(null);
      toast.success(t("catering.c3.shortage.raised", "Requisition raised"));
    } catch (error) {
      toast.error(describeApiError(error, t("catering.c3.saveFailed", "It could not be saved")));
    } finally {
      setBusy(false);
    }
  };

  if (forecast.length === 0) return <p className="text-small text-ink-3">{t("catering.c3.shortage.noIngredients", "No ingredients: the dishes have no recipes yet.")}</p>;

  return (
    <div className="space-y-2" data-testid="catering-production-shortages">
      <div className="overflow-x-auto">
        <table className="w-full text-small">
          <thead className="text-start text-caption text-ink-3">
            <tr>
              <th className="py-1 pe-2">{t("catering.c3.ingredient", "Ingredient")}</th>
              <th className="py-1 pe-2 text-end">{t("catering.c3.shortage.need", "Needed")}</th>
              <th className="py-1 pe-2 text-end">{t("catering.c3.shortage.toIssue", "Still to issue")}</th>
              <th className="py-1 pe-2 text-end">{t("catering.c3.shortage.onHand", "On hand")}</th>
              <th className="py-1 pe-2 text-end">{t("catering.c3.shortage.others", "Other sessions")}</th>
              <th className="py-1 text-end">{t("catering.c3.shortage.short", "Short")}</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-border">
            {forecast.map((entry) => (
              <tr key={`${entry.productId}|${entry.variantId ?? ""}`} className={num(entry.shortage) > 0 ? "text-status-danger-ink" : undefined}>
                <td className="py-1 pe-2">{entry.name}</td>
                <td className="py-1 pe-2 text-end tabular-nums">{qty(entry.need)} {entry.unitSymbol}</td>
                <td className="py-1 pe-2 text-end tabular-nums">{qty(entry.toIssue)}</td>
                <td className="py-1 pe-2 text-end tabular-nums">{qty(entry.onHand)}</td>
                <td className="py-1 pe-2 text-end tabular-nums">{qty(entry.plannedForOthers)}</td>
                <td className="py-1 text-end font-medium tabular-nums">{num(entry.shortage) > 0 ? `${qty(entry.shortage)} ${entry.unitSymbol}` : "—"}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <p className="text-caption text-ink-3">{t("catering.c3.shortage.forecastNote", "A forecast: nothing is held back for an event until its ingredients are issued.")}</p>
      {short.length > 0 && (canRaise || requisitionsOff) ? (
        <div className="flex flex-wrap items-center gap-3">
          <Button size="sm" disabled={busy || requisitionsOff} onClick={raise} data-testid="catering-make-requisition">
            {t("catering.c3.shortage.make", "Make a requisition")} ({short.length})
          </Button>
          {requisitionsOff ? <span className="text-caption text-ink-3">{t("catering.c3.shortage.off", "Switch on Purchase requisitions in Settings → Inventory first.")}</span> : null}
          {raised ? (
            <span className="text-small">
              {t("catering.c3.shortage.made", "Requisition made:")}{" "}
              <Link className="font-medium underline" href={`/inventory/requisitions?q=${encodeURIComponent(raised.number)}`}>
                {raised.number}
              </Link>
            </span>
          ) : null}
        </div>
      ) : null}
      {short.length === 0 ? <p className="text-small text-status-success-ink">{t("catering.c3.shortage.none", "Nothing is short.")}</p> : null}
    </div>
  );
}
