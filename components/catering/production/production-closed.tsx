"use client";

import { useTranslations } from "next-intl";
import { useFallbackTranslator } from "@/hooks/use-fallback-translator";

/**
 * BT Catering C3 (D-807): production planning closed: the plan has no inventory module (recipes and stock are inventory's).
 * It says why; the rest of catering goes on.
 */
export function ProductionClosed({ reason }: { reason: string | null }) {
  const t = useFallbackTranslator(useTranslations());
  return (
    <div className="space-y-1 rounded-control border border-border bg-muted/40 p-4 text-small" data-testid="catering-production-closed">
      <p className="font-medium">{t("catering.c3.closed.title", "Production planning is closed")}</p>
      <p className="text-ink-2">
        {t(
          "catering.c3.closed.reason",
          reason ?? "Catering production plans from recipes, which come with the inventory module. Add inventory to the plan to open production planning; the rest of catering works without it.",
        )}
      </p>
    </div>
  );
}
