"use client";

import { useEffect, useMemo, useState } from "react";
import { Loader2 } from "@/components/icons/i/loader-2";
import { Plus } from "@/components/icons/i/plus";
import { Trash2 } from "@/components/icons/i/trash-2";
import { TriangleAlert } from "@/components/icons/i/triangle-alert";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { NativeSelect } from "@/components/ui/native-select";
import { toast } from "@/components/ui/toast-notification";
import { useCurrency } from "@/providers/currency-provider";
import { apiClient, describeApiError } from "@/lib/api/client";
import { bodyOf, draftCost, draftProblems, draftsOf, emptyRecipe, type ProductRecipes, type RecipeDraft, type UnitView } from "@/lib/recipes/recipe-view";
import { IngredientLines } from "./ingredient-lines";
import { useRecipeWords, useSalonRecipes } from "./recipe-words";

/**
 * CG-32 (D-465): a made item's recipe, on its page for a business with the inventory module: the ingredients (stock
 * items) one round takes, each in a unit of its stock unit's dimension with an optional waste share, and how many
 * portions the round makes; a variant may have its own. Selling it takes its ingredients off their shelves; it keeps
 * no stock of its own, so a product that does (Track stock on) is told to switch it off first. The cost per portion
 * is worked live at the ingredients' cost now, for a seat that may see cost. Saved on its own
 * (`PUT /api/restaurant/recipes/:id`, rst-t2: a restaurant shop's), apart from the product's form, pinned to the version read.
 */
export function RecipeCard({
  productId,
  initial,
  units,
  prices,
  canViewCost,
}: {
  productId: string;
  initial: ProductRecipes;
  /** Every unit with its measure: a line may be written in any of its ingredient's dimension. */
  units: readonly UnitView[];
  /** The selling price of the product and of each variant, for the food cost. */
  prices: { product: number; variants: Readonly<Record<string, number>> };
  canViewCost: boolean;
}) {
  // A salon's or a clinic's recipe is a service's consumables, in its words (recipe-words.ts).
  const t = useRecipeWords();
  const salon = useSalonRecipes();
  const { formatPrice } = useCurrency();
  const [version, setVersion] = useState(initial.version);
  const [saved, setSaved] = useState<RecipeDraft[]>(() => draftsOf(initial));
  const [drafts, setDrafts] = useState<RecipeDraft[]>(saved);
  const [busy, setBusy] = useState(false);
  const [variantToAdd, setVariantToAdd] = useState("");

  const signature = (list: readonly RecipeDraft[]) =>
    JSON.stringify(list.map((recipe) => [recipe.variantId, recipe.yieldQty, recipe.lines.map((line) => [line.productId, line.variantId, line.qty, line.unitId, line.wastePercent])]));
  const changed = signature(drafts) !== signature(saved);
  const variantNames = useMemo(() => new Map(initial.variants.map((variant) => [variant.id, variant.name])), [initial.variants]);
  const unclaimed = initial.variants.filter((variant) => !drafts.some((recipe) => recipe.variantId === variant.id));

  const update = (key: string, change: (recipe: RecipeDraft) => RecipeDraft) => setDrafts((current) => current.map((recipe) => (recipe.key === key ? change(recipe) : recipe)));

  async function save() {
    if (busy || !changed) return;
    const problems = draftProblems(drafts);
    if (problems.length > 0) {
      toast.error(problems.map((problem) => t(`problems.${problem}`)).join(" "));
      return;
    }
    setBusy(true);
    try {
      const answer = await apiClient.put<ProductRecipes>(`/api/restaurant/recipes/${productId}`, bodyOf(drafts, version));
      const next = draftsOf(answer);
      setVersion(answer.version);
      setSaved(next);
      setDrafts(next);
      toast.success(t("saved"));
    } catch (error) {
      toast.error(describeApiError(error, t("failed")));
    } finally {
      setBusy(false);
    }
  }

  if (initial.holdsStock && drafts.length === 0) {
    return (
      <Card className="gap-2" data-recipe-card={productId}>
        <CardHeader>
          <CardTitle>{t("title")}</CardTitle>
          <CardDescription>{t("description")}</CardDescription>
        </CardHeader>
        <CardContent>
          <p className="flex items-start gap-2 text-sm text-muted-foreground" data-recipe-holds-stock="">
            <TriangleAlert className="mt-0.5 size-4 shrink-0 text-status-warning-ink" />
            {t("holdsStock", { name: initial.name })}
          </p>
        </CardContent>
      </Card>
    );
  }

  return (
    <Card className="gap-2" data-recipe-card={productId}>
      <CardHeader>
        <CardTitle>{t("title")}</CardTitle>
        <CardDescription>{t("description")}</CardDescription>
      </CardHeader>
      <CardContent className="space-y-4">
        {drafts.length === 0 ? (
          <div className="flex flex-wrap items-center justify-between gap-2">
            <p className="text-sm text-muted-foreground">{t("none")}</p>
            <Button type="button" size="sm" variant="outline" onClick={() => setDrafts([emptyRecipe(null)])} disabled={busy}>
              <Plus className="size-4" />
              {t("start")}
            </Button>
          </div>
        ) : null}

        {drafts.map((recipe) => {
          const cost = draftCost(recipe, units);
          const price = recipe.variantId ? (prices.variants[recipe.variantId] ?? prices.product) : prices.product;
          return (
            <section key={recipe.key} className="space-y-3 rounded-lg border p-3" data-recipe={recipe.variantId ?? "product"}>
              <div className="flex flex-wrap items-center justify-between gap-2">
                <h4 className="text-sm font-medium">{recipe.variantId ? (variantNames.get(recipe.variantId) ?? recipe.variantId) : initial.variants.length > 0 ? t("forProduct") : initial.name}</h4>
                <div className="flex items-center gap-2 text-sm">
                  {/* One service uses its lines (a yield of 1, not asked); a recipe shared by several, kept from before, still shows it. */}
                  {salon && Number(recipe.yieldQty) === 1 ? (
                    <span className="text-muted-foreground" data-recipe-each-service="">{t("eachServiceUses")}</span>
                  ) : (
                    <>
                      <label htmlFor={`${recipe.key}-yield`}>{salon ? t("sharedBy") : t("makes")}</label>
                      <Input
                        id={`${recipe.key}-yield`}
                        inputMode="decimal"
                        className="h-8 w-20"
                        value={recipe.yieldQty}
                        disabled={busy}
                        onChange={(event) => update(recipe.key, (current) => ({ ...current, yieldQty: event.target.value }))}
                      />
                      <span className="text-muted-foreground">{salon ? t("services") : t("portions")}</span>
                    </>
                  )}
                  <Button
                    type="button"
                    size="icon"
                    variant="ghost"
                    className="size-8"
                    aria-label={t("removeRecipe")}
                    disabled={busy}
                    onClick={() => setDrafts((current) => current.filter((each) => each.key !== recipe.key))}
                  >
                    <Trash2 className="size-4" />
                  </Button>
                </div>
              </div>

              <IngredientLines
                lines={recipe.lines}
                yieldQty={recipe.yieldQty}
                units={units}
                canViewCost={canViewCost}
                busy={busy}
                onChange={(lines) => update(recipe.key, (current) => ({ ...current, lines }))}
              />

              {canViewCost && recipe.lines.length > 0 ? (
                <div className="flex flex-wrap items-baseline justify-between gap-2 border-t pt-2 text-sm" data-recipe-cost="">
                  <span className="font-medium">
                    {t("costPerPortion")}: <span className="tabular-nums">{formatPrice(cost.perPortion)}</span>
                  </span>
                  {price > 0 ? <span className="text-muted-foreground">{t("foodCost", { percent: `${round((cost.perPortion / price) * 100, 1)}%` })}</span> : null}
                  {cost.missing > 0 ? <span className="w-full text-xs text-status-warning-ink">{t("missingCosts", { count: cost.missing })}</span> : null}
                </div>
              ) : null}
            </section>
          );
        })}

        {drafts.length > 0 && unclaimed.length > 0 ? (
          <NativeSelect
            aria-label={t("addVariantRecipe")}
            value={variantToAdd}
            disabled={busy}
            onChange={(event) => {
              if (event.target.value) setDrafts((current) => [...current, emptyRecipe(event.target.value)]);
              setVariantToAdd("");
            }}
          >
            <option value="">{t("addVariantRecipe")}</option>
            {unclaimed.map((variant) => (
              <option key={variant.id} value={variant.id}>
                {variant.name}
              </option>
            ))}
          </NativeSelect>
        ) : null}

        {changed || saved.length > 0 ? (
          <div className="flex justify-end gap-2">
            {changed ? (
              <Button type="button" size="sm" variant="ghost" onClick={() => setDrafts(saved)} disabled={busy}>
                {t("discard")}
              </Button>
            ) : null}
            <Button type="button" size="sm" onClick={() => void save()} disabled={busy || !changed} data-save-recipes="">
              {busy ? <Loader2 className="size-4 animate-spin" /> : null}
              {t("save")}
            </Button>
          </div>
        ) : null}
      </CardContent>
    </Card>
  );
}

function round(value: number, places = 3): string {
  const factor = 10 ** places;
  return String(Math.round(value * factor) / factor);
}

/**
 * rst-t2: the Recipe card as the product form shows it at a restaurant shop: it reads the product's recipes itself
 * (`GET /api/restaurant/recipes/:id`); a refusal or a failure leaves the card out.
 */
export function RecipeSection(props: Omit<Parameters<typeof RecipeCard>[0], "initial">) {
  const [initial, setInitial] = useState<ProductRecipes | null>(null);
  useEffect(() => {
    let live = true;
    apiClient
      .get<ProductRecipes>(`/api/restaurant/recipes/${props.productId}`)
      .then((answer) => {
        if (live) setInitial(answer);
      })
      .catch(() => undefined);
    return () => {
      live = false;
    };
  }, [props.productId]);
  return initial ? <RecipeCard {...props} initial={initial} /> : null;
}
