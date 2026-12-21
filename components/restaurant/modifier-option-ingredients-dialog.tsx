"use client";

import { useEffect, useState } from "react";
import { Loader2 } from "@/components/icons/i/loader-2";
import { useTranslations } from "next-intl";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { toast } from "@/components/ui/toast-notification";
import { IngredientLines } from "@/components/products/product-form/ingredient-lines";
import { apiClient, describeApiError } from "@/lib/api/client";
import { draftProblems, unitViewOf, unitViewsOf, type LineDraft, type UnitView } from "@/lib/recipes/recipe-view";
import type { OptionIngredientsView } from "@/lib/recipes/recipe-store";
import type { ModifierGroup } from "@/lib/restaurant/restaurant-view";

type OptionIngredients = OptionIngredientsView;

interface OptionDraft {
  optionId: string;
  name: string;
  isActive: boolean;
  lines: LineDraft[];
}

let sequence = 0;
const nextKey = () => `option-line-${(sequence += 1)}`;

function draftsOf(view: OptionIngredients): OptionDraft[] {
  return view.options.map((option) => ({
    optionId: option.optionId,
    name: option.name,
    isActive: option.isActive,
    lines: option.lines.map((line) => ({
      key: nextKey(),
      productId: line.productId,
      variantId: line.variantId,
      name: line.name,
      sku: line.sku,
      stockUnit: unitViewOf(line.stockUnit),
      unitId: line.unitId,
      qty: String(line.qty),
      wastePercent: String(line.wastePercent) === "0" ? "" : String(line.wastePercent),
      unitCost: line.unitCost === undefined || line.unitCost === null ? null : Number(line.unitCost),
      ...(line.problem ? { problem: line.problem } : {}),
    })),
  }));
}

const signature = (drafts: readonly OptionDraft[]) =>
  JSON.stringify(drafts.map((option) => [option.optionId, option.lines.map((line) => [line.productId, line.variantId, line.qty, line.unitId, line.wastePercent])]));

/**
 * CG-32 (D-465): Restaurant → Modifiers → a group's "Ingredients": what each of its options takes from the shelves,
 * per unit of the line it is on ("Extra cheese": 20 g of cheese). Selling the option takes them through the one
 * stock writer in the sale's transaction, whatever the item it is on is made of. Saved for the options that changed
 * (`PUT /api/restaurant/modifiers/:id/ingredients`).
 */
export function ModifierOptionIngredientsDialog({ open, onOpenChange, group }: { open: boolean; onOpenChange: (open: boolean) => void; group: ModifierGroup | null }) {
  const t = useTranslations("restaurant.modifiers.ingredients");
  const [saved, setSaved] = useState<OptionDraft[] | null>(null);
  const [drafts, setDrafts] = useState<OptionDraft[]>([]);
  const [units, setUnits] = useState<UnitView[]>([]);
  const [canViewCost, setCanViewCost] = useState(false);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    if (!open || !group) return;
    let live = true;
    setSaved(null);
    Promise.all([
      apiClient.get<OptionIngredients>(`/api/restaurant/modifiers/${group.id}/ingredients`),
      // The unit choices; without the right to read units a line keeps its own unit only.
      apiClient
        .get<{ units: Array<{ _id: string; name: string; symbol: string; decimals: number }> }>("/api/units", { query: { active: "1" } })
        .then((answer) => unitViewsOf(answer.units))
        .catch(() => [] as UnitView[]),
    ])
      .then(([view, list]) => {
        if (!live) return;
        const next = draftsOf(view);
        setSaved(next);
        setDrafts(next);
        setUnits(list.map((unit) => ({ ...unit, factor: Number(unit.factor) || 1 })));
        setCanViewCost(view.options.some((option) => option.cost !== undefined));
      })
      .catch((error: unknown) => {
        if (live) toast.error(describeApiError(error, t("loadFailed")));
      });
    return () => {
      live = false;
    };
  }, [open, group, t]);

  const changed = saved !== null && signature(drafts) !== signature(saved);

  async function save() {
    if (!group || !saved || busy || !changed) return;
    const touched = drafts.filter((option) => signature([option]) !== signature(saved.filter((each) => each.optionId === option.optionId)));
    const problems = draftProblems(touched.filter((option) => option.lines.length > 0).map((option) => ({ key: option.optionId, variantId: null, yieldQty: "1", lines: option.lines })));
    if (problems.length > 0) {
      toast.error(problems.map((problem) => t(`problems.${problem}`)).join(" "));
      return;
    }
    setBusy(true);
    try {
      const answer = await apiClient.put<OptionIngredients>(`/api/restaurant/modifiers/${group.id}/ingredients`, {
        options: touched.map((option) => ({
          optionId: option.optionId,
          lines: option.lines.map((line) => ({ productId: line.productId, variantId: line.variantId, qty: Number(line.qty.trim()), unitId: line.unitId, wastePercent: Number(line.wastePercent.trim() || "0") })),
        })),
      });
      const next = draftsOf(answer);
      setSaved(next);
      setDrafts(next);
      toast.success(t("saved"));
    } catch (error) {
      toast.error(describeApiError(error, t("failed")));
    } finally {
      setBusy(false);
    }
  }

  return (
    <Dialog open={open} onOpenChange={(next) => (busy ? undefined : onOpenChange(next))}>
      <DialogContent className="max-h-[90vh] gap-0 overflow-hidden p-0 sm:max-w-3xl" data-option-ingredients={group?.id ?? ""}>
        <DialogHeader className="border-b px-6 pt-5 pb-4 text-start">
          <DialogTitle>{t("title", { name: group?.name ?? "" })}</DialogTitle>
          <DialogDescription>{t("description")}</DialogDescription>
        </DialogHeader>
        <div className="max-h-[65vh] space-y-4 overflow-y-auto px-6 py-4">
          {saved === null ? (
            <p className="flex items-center gap-2 text-small text-ink-3">
              <Loader2 className="size-4 animate-spin" />
              {t("loading")}
            </p>
          ) : drafts.length === 0 ? (
            <p className="text-small text-ink-3">{t("noOptions")}</p>
          ) : (
            drafts.map((option) => (
              <section key={option.optionId} className="space-y-2 rounded-control border p-3" data-option={option.name}>
                <h4 className="text-small font-medium">
                  {option.name}
                  {option.isActive ? null : <span className="ms-1 text-caption text-ink-3">({t("off")})</span>}
                </h4>
                <IngredientLines
                  lines={option.lines}
                  yieldQty="1"
                  units={units}
                  canViewCost={canViewCost}
                  busy={busy}
                  onChange={(lines) => setDrafts((current) => current.map((each) => (each.optionId === option.optionId ? { ...each, lines } : each)))}
                />
              </section>
            ))
          )}
        </div>
        <DialogFooter className="flex-row items-center justify-end gap-2 border-t px-6 py-4">
          <Button type="button" variant="secondary" disabled={busy} onClick={() => onOpenChange(false)}>
            {t("close")}
          </Button>
          <Button type="button" disabled={busy || !changed} onClick={() => void save()} data-save-option-ingredients="">
            {busy ? <Loader2 className="size-4 animate-spin" /> : null}
            {t("save")}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
