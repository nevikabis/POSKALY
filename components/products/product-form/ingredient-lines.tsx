"use client";

import { useEffect, useState } from "react";
import { Search } from "@/components/icons/i/search";
import { X } from "@/components/icons/i/x";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { NativeSelect } from "@/components/ui/native-select";
import { toast } from "@/components/ui/toast-notification";
import { useCurrency } from "@/providers/currency-provider";
import { apiClient, describeApiError } from "@/lib/api/client";
import { useRecipeWords } from "./recipe-words";
import { lineOfChoice, linePortion, unitChoices, type LineDraft, type RecipeIngredientChoice, type UnitView } from "@/lib/recipes/recipe-view";

/**
 * CG-32 (D-465): a list of ingredient lines as a recipe and a modifier option edit them: each stock item with how
 * much (in a unit of its stock unit's dimension), the waste share, what a portion takes in the stock unit and, for a
 * seat that may see cost, what that costs now; and the picker that adds a stock item. `yieldQty` is the portions
 * the lines make (an option's lines are per unit of its line: "1").
 */
export function IngredientLines({
  lines,
  yieldQty,
  units,
  canViewCost,
  busy,
  onChange,
}: {
  lines: readonly LineDraft[];
  yieldQty: string;
  units: readonly UnitView[];
  canViewCost: boolean;
  busy: boolean;
  onChange: (lines: LineDraft[]) => void;
}) {
  const t = useRecipeWords(); // A salon's consumables, in its words
  const { formatPrice } = useCurrency();
  const patch = (key: string, change: Partial<LineDraft>) => onChange(lines.map((line) => (line.key === key ? { ...line, ...change } : line)));

  return (
    <div className="space-y-3">
      {lines.length > 0 ? (
        <div className="overflow-x-auto">
          <table className="w-full min-w-[34rem] text-sm">
            <thead className="text-xs text-muted-foreground">
              <tr>
                <th className="py-1 text-start font-medium">{t("ingredient")}</th>
                <th className="py-1 text-start font-medium">{t("qty")}</th>
                <th className="py-1 text-start font-medium">{t("unit")}</th>
                <th className="py-1 text-start font-medium">{t("waste")}</th>
                <th className="py-1 text-end font-medium">{t("portionTakes")}</th>
                {canViewCost ? <th className="py-1 text-end font-medium">{t("lineCost")}</th> : null}
                <th className="w-8" />
              </tr>
            </thead>
            <tbody>
              {lines.map((line) => {
                const portion = linePortion(line, yieldQty, units);
                return (
                  <tr key={line.key} className="border-t align-middle" data-recipe-line={line.name}>
                    <td className="py-1.5 pe-2">
                      <span className="block font-medium">{line.name}</span>
                      {line.problem ? (
                        <span className="text-xs text-status-warning-ink" data-recipe-line-problem={line.problem}>
                          {t(`lineProblems.${line.problem}`)}
                        </span>
                      ) : line.sku ? (
                        <span className="text-xs text-muted-foreground">{line.sku}</span>
                      ) : null}
                    </td>
                    <td className="py-1.5 pe-2">
                      <Input
                        aria-label={t("qtyOf", { name: line.name })}
                        inputMode="decimal"
                        className="h-8 w-24"
                        value={line.qty}
                        disabled={busy}
                        onChange={(event) => patch(line.key, { qty: event.target.value })}
                      />
                    </td>
                    <td className="py-1.5 pe-2">
                      <NativeSelect
                        aria-label={t("unitOf", { name: line.name })}
                        className="h-8"
                        value={line.unitId ?? ""}
                        disabled={busy}
                        onChange={(event) => patch(line.key, { unitId: event.target.value || null })}
                      >
                        {unitChoices(line.stockUnit, units).map((unit) => (
                          <option key={unit._id ?? "own"} value={unit._id ?? ""}>
                            {unit.symbol}
                          </option>
                        ))}
                      </NativeSelect>
                    </td>
                    <td className="py-1.5 pe-2">
                      <Input
                        aria-label={t("wasteOf", { name: line.name })}
                        inputMode="decimal"
                        placeholder="0"
                        className="h-8 w-20"
                        value={line.wastePercent}
                        disabled={busy}
                        onChange={(event) => patch(line.key, { wastePercent: event.target.value })}
                      />
                    </td>
                    <td className="py-1.5 pe-2 text-end tabular-nums" data-recipe-portion="">
                      {portion === null ? "—" : `${round(portion)} ${line.stockUnit.symbol}`}
                    </td>
                    {canViewCost ? (
                      <td className="py-1.5 pe-2 text-end tabular-nums">{portion !== null && line.unitCost !== null ? formatPrice(portion * line.unitCost) : "—"}</td>
                    ) : null}
                    <td className="py-1.5 text-end">
                      <Button
                        type="button"
                        size="icon"
                        variant="ghost"
                        className="size-7"
                        aria-label={t("remove", { name: line.name })}
                        disabled={busy}
                        onClick={() => onChange(lines.filter((each) => each.key !== line.key))}
                      >
                        <X className="size-3.5" />
                      </Button>
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      ) : (
        <p className="text-sm text-muted-foreground">{t("noLines")}</p>
      )}
      <IngredientPicker
        disabled={busy}
        taken={new Set(lines.map((line) => `${line.productId}|${line.variantId ?? ""}`))}
        onPick={(choice) => onChange([...lines, lineOfChoice(choice)])}
      />
    </div>
  );
}

function round(value: number, places = 3): string {
  const factor = 10 ** places;
  return String(Math.round(value * factor) / factor);
}

/** Stock items by name or SKU, a few at a time, to add as an ingredient. */
function IngredientPicker({ onPick, taken, disabled }: { onPick: (choice: RecipeIngredientChoice) => void; taken: ReadonlySet<string>; disabled: boolean }) {
  const t = useRecipeWords(); // A salon's consumables, in its words
  const [search, setSearch] = useState("");
  const [found, setFound] = useState<RecipeIngredientChoice[] | null>(null);
  const [loading, setLoading] = useState(false);

  useEffect(() => {
    const term = search.trim();
    if (term.length === 0) {
      setFound(null);
      return;
    }
    let live = true;
    const timer = window.setTimeout(() => {
      setLoading(true);
      apiClient
        .get<{ items: RecipeIngredientChoice[] }>("/api/restaurant/recipes/ingredients", { query: { search: term, limit: 20 } })
        .then((answer) => {
          if (live) setFound(answer.items);
        })
        .catch((error: unknown) => {
          if (live) toast.error(describeApiError(error, t("searchFailed")));
        })
        .finally(() => {
          if (live) setLoading(false);
        });
    }, 250);
    return () => {
      live = false;
      window.clearTimeout(timer);
    };
  }, [search, t]);

  const offered = (found ?? []).filter((choice) => !taken.has(`${choice.productId}|${choice.variantId ?? ""}`));
  return (
    <div className="space-y-1.5">
      <div className="relative">
        <Search className="pointer-events-none absolute start-2.5 top-1/2 size-4 -translate-y-1/2 text-muted-foreground" />
        <Input aria-label={t("addIngredient")} placeholder={t("addIngredient")} className="ps-8" value={search} disabled={disabled} onChange={(event) => setSearch(event.target.value)} />
      </div>
      {loading ? <p className="text-xs text-muted-foreground">{t("searching")}</p> : null}
      {found !== null && !loading && offered.length === 0 ? <p className="text-xs text-muted-foreground">{t("noMatches")}</p> : null}
      {offered.length > 0 ? (
        <ul className="max-h-48 overflow-y-auto rounded-md border" role="listbox" aria-label={t("addIngredient")}>
          {offered.map((choice) => (
            <li key={`${choice.productId}|${choice.variantId ?? ""}`}>
              <button
                type="button"
                role="option"
                aria-selected={false}
                className="flex w-full items-center justify-between gap-2 px-3 py-1.5 text-start text-sm hover:bg-muted"
                onClick={() => {
                  onPick(choice);
                  setSearch("");
                }}
              >
                <span className="min-w-0 truncate">
                  {choice.name}
                  {choice.sku ? <span className="ms-1 text-xs text-muted-foreground">{choice.sku}</span> : null}
                </span>
                <span className="flex shrink-0 items-center gap-1.5 text-xs text-muted-foreground">
                  {choice.notForSale ? <Badge variant="outline">{t("notForSale")}</Badge> : null}
                  {choice.unit.symbol}
                </span>
              </button>
            </li>
          ))}
        </ul>
      ) : null}
    </div>
  );
}
