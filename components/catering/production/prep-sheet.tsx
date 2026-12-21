"use client";

import { useTranslations } from "next-intl";
import { useFallbackTranslator } from "@/hooks/use-fallback-translator";
import { qty, type DayPlan } from "./production-api";

/**
 * BT Catering C3 (D-807): a day's prep sheet at a branch, by kitchen station (the kitchen routing's first station of the
 * dish), or by category when the shop has no stations: each dish with its portions per session and its scaled ingredients.
 * It prints on its own (`print:` classes: the page's controls hide, each station starts a new page).
 */
export function PrepSheet({ plan }: { plan: DayPlan }) {
  const t = useFallbackTranslator(useTranslations());
  const { groups, by } = plan.prepSheet;
  if (groups.length === 0) return <p className="text-small text-ink-3">{t("catering.c3.prep.empty", "Nothing to cook on this day.")}</p>;
  return (
    <div className="space-y-6" data-testid="catering-prep-sheet">
      <div className="hidden print:block">
        <h2 className="text-lg font-semibold">{t("catering.c3.prep.title", "Prep sheet")} · {plan.location.name} · {plan.day}</h2>
        <p className="text-caption">{t("catering.c3.buffer", "Buffer")} {qty(plan.bufferPercent)}%</p>
      </div>
      <p className="text-caption text-ink-3 print:hidden">
        {by === "station" ? t("catering.c3.prep.byStation", "Grouped by kitchen station.") : t("catering.c3.prep.byCategory", "Grouped by category: the shop has no kitchen stations.")}
      </p>
      {groups.map((group, index) => (
        <section key={group.key} className={index > 0 ? "space-y-2 print:break-before-page" : "space-y-2"}>
          <h3 className="border-b border-border pb-1 font-semibold">{group.name}</h3>
          {group.dishes.map((dish) => (
            <div key={`${dish.productId}|${dish.variantId ?? ""}`} className="space-y-1 rounded-control border border-border p-2 print:border-0 print:p-0">
              <p className="flex flex-wrap items-baseline justify-between gap-2">
                <span className="font-medium">{dish.name}</span>
                <span className="tabular-nums">
                  {qty(dish.portions)} {t("catering.c3.portions", "portions")}
                </span>
              </p>
              <p className="text-caption text-ink-3">{dish.sessions.map((session) => `${session.label}: ${qty(session.portions)}`).join(" · ")}</p>
              {dish.hasRecipe ? (
                <ul className="grid grid-cols-1 gap-x-6 text-small sm:grid-cols-2 print:grid-cols-2">
                  {dish.ingredients.map((ingredient) => (
                    <li key={`${ingredient.productId}|${ingredient.variantId ?? ""}`} className="flex justify-between gap-2">
                      <span>{ingredient.name}</span>
                      <span className="tabular-nums">{qty(ingredient.qty)} {ingredient.unitSymbol}</span>
                    </li>
                  ))}
                </ul>
              ) : (
                <p className="text-caption text-status-warning-ink">{t("catering.c3.noRecipe", "No recipe: add one in Inventory → Recipes to plan its ingredients.")}</p>
              )}
            </div>
          ))}
        </section>
      ))}
    </div>
  );
}
