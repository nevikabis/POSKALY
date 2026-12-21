"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import { Loader2 } from "@/components/icons/i/loader-2";
import { Plus } from "@/components/icons/i/plus";
import { Trash2 } from "@/components/icons/i/trash-2";
import { useTranslations } from "next-intl";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { NativeSelect } from "@/components/ui/native-select";
import { Switch } from "@/components/ui/switch";
import { toast } from "@/components/ui/toast-notification";
import { useFallbackTranslator } from "@/hooks/use-fallback-translator";
import { apiClient, describeApiError } from "@/lib/api/client";
import {
  emptyPack,
  fixedFactorOf,
  PACK_DRAFT_PROBLEM_TEXT,
  packBodyOf,
  packDraftProblems,
  packDraftsOf,
  packSignature,
  type PackDraft,
  type PackUnitOption,
  type ProductPackUnits,
} from "@/lib/pack-units/pack-unit-view";
import { PRODUCT_SAVED_EVENT } from "@/lib/products/product-saved-event";

/**
 * Posmic CG-37 (D-490): a stock item's pack units, on its page: besides its stock unit (what stock is kept, counted and valued
 * in), the packs it is bought or sold in (a carton of 24 pieces): a unit of the units list, how many of the stock unit one holds
 * (a counted unit any number; a unit of the stock unit's own dimension the number its measure fixes), its own barcode, its own
 * price (empty: the item's price × the number), whether it is bought in, sold in and the default for buying; for the product or
 * one variant. Saved on its own (`PUT /api/products/{id}/units`), apart from the product's form, pinned to the version read.
 */
export function UnitsCard({ productId, initial, units, canEdit = true }: { productId: string; initial: ProductPackUnits; units: readonly PackUnitOption[]; canEdit?: boolean }) {
  const tSafe = useFallbackTranslator(useTranslations());
  const t = (key: string, fallback: string, values?: Record<string, string | number>) => tSafe(`catalog.packUnits.${key}`, fallback, values);
  const [version, setVersion] = useState(initial.version);
  const [view, setView] = useState(initial);
  const [saved, setSaved] = useState<PackDraft[]>(() => packDraftsOf(initial));
  const [drafts, setDrafts] = useState<PackDraft[]>(saved);
  const [busy, setBusy] = useState(false);

  const base = useMemo(
    () => ({ _id: view.baseUnit._id, dimension: view.baseUnit.dimension, factor: Number(view.baseUnit.factor) || 1 }),
    [view.baseUnit._id, view.baseUnit.dimension, view.baseUnit.factor],
  );
  const choices = useMemo(() => units.filter((unit) => unit._id !== base._id), [units, base._id]);
  const changed = packSignature(drafts) !== packSignature(saved);
  const locked = busy || !canEdit;
  const update = (key: string, patch: Partial<PackDraft>) => setDrafts((current) => current.map((draft) => (draft.key === key ? { ...draft, ...patch } : draft)));

  // BT Wholesale QA (posmic D-804): the product page's Save also saves a pack row left unsaved here.
  const saveRef = useRef<() => Promise<void>>(async () => {});
  useEffect(() => {
    const onSaved = (event: Event) => {
      if ((event as CustomEvent<{ productId?: string }>).detail?.productId === productId) void saveRef.current();
    };
    window.addEventListener(PRODUCT_SAVED_EVENT, onSaved);
    return () => window.removeEventListener(PRODUCT_SAVED_EVENT, onSaved);
  }, [productId]);
  useEffect(() => {
    saveRef.current = save;
  });

  async function save() {
    if (!changed || busy) return;
    const problems = packDraftProblems(drafts, units, base);
    if (problems.length > 0) {
      toast.error(problems.map((problem) => t(`problems.${problem}`, PACK_DRAFT_PROBLEM_TEXT[problem])).join(" "));
      return;
    }
    setBusy(true);
    try {
      const answer = await apiClient.put<ProductPackUnits>(`/api/products/${productId}/units`, packBodyOf(drafts, version));
      const next = packDraftsOf(answer);
      setView(answer);
      setVersion(answer.version);
      setSaved(next);
      setDrafts(next);
      toast.success(t("saved", "Packs saved"));
    } catch (error) {
      toast.error(describeApiError(error, t("failed", "Could not save the packs")));
    } finally {
      setBusy(false);
    }
  }

  if (view.kind !== "stock") return null;

  return (
    <Card className="gap-2" data-units-card={productId}>
      <CardHeader>
        <CardTitle>{t("title", "Packs and cartons")}</CardTitle>
        <CardDescription>
          {t("description", "Stock is kept in {unit}. Add the packs it is also bought or sold in, such as a carton of 24.", { unit: view.baseUnit.name })}
        </CardDescription>
      </CardHeader>
      <CardContent className="space-y-3">
        {drafts.length === 0 ? <p className="text-sm text-muted-foreground">{t("none", "No packs: it is bought and sold in its stock unit only.")}</p> : null}
        {drafts.map((draft, index) => {
          const unit = units.find((option) => option._id === draft.unitId);
          const fixed = fixedFactorOf(unit, base);
          const factorLabel = t("factor", "{unit} in one pack", { unit: view.baseUnit.symbol });
          return (
            <section key={draft.key} className="grid gap-2 rounded-lg border p-3 sm:grid-cols-2 lg:grid-cols-4" data-pack={draft.id ?? `new-${index}`}>
              <label className="space-y-1 text-xs">
                <span className="text-muted-foreground">{t("unit", "Unit")}</span>
                <NativeSelect
                  aria-label={t("unit", "Unit")}
                  value={draft.unitId}
                  disabled={locked}
                  onChange={(event) => {
                    const next = units.find((option) => option._id === event.target.value);
                    const measured = fixedFactorOf(next, base);
                    update(draft.key, { unitId: event.target.value, ...(measured !== null ? { factor: String(measured) } : {}) });
                  }}
                >
                  <option value="">{t("chooseUnit", "Choose a unit")}</option>
                  {choices.map((option) => (
                    <option key={option._id} value={option._id}>
                      {option.name} ({option.symbol})
                    </option>
                  ))}
                </NativeSelect>
              </label>
              <label className="space-y-1 text-xs">
                <span className="text-muted-foreground">{factorLabel}</span>
                <Input
                  aria-label={factorLabel}
                  inputMode="decimal"
                  className="h-9"
                  value={draft.factor}
                  disabled={locked || fixed !== null}
                  title={fixed !== null ? t("fixedFactor", "Fixed by the two units") : undefined}
                  onChange={(event) => update(draft.key, { factor: event.target.value })}
                />
              </label>
              <label className="space-y-1 text-xs">
                <span className="text-muted-foreground">{t("barcode", "Pack barcode")}</span>
                <Input aria-label={t("barcode", "Pack barcode")} className="h-9" value={draft.barcode} disabled={locked} onChange={(event) => update(draft.key, { barcode: event.target.value })} />
              </label>
              <label className="space-y-1 text-xs">
                <span className="text-muted-foreground">{t("price", "Pack price")}</span>
                <Input
                  aria-label={t("price", "Pack price")}
                  inputMode="decimal"
                  className="h-9"
                  placeholder={t("pricePlaceholder", "Item price × number")}
                  value={draft.price}
                  disabled={locked}
                  onChange={(event) => update(draft.key, { price: event.target.value })}
                />
              </label>
              {view.variants.length > 0 ? (
                <label className="space-y-1 text-xs">
                  <span className="text-muted-foreground">{t("variant", "Variant")}</span>
                  <NativeSelect aria-label={t("variant", "Variant")} value={draft.variantId ?? ""} disabled={locked} onChange={(event) => update(draft.key, { variantId: event.target.value || null })}>
                    <option value="">{t("everyVariant", "Every variant")}</option>
                    {view.variants.map((variant) => (
                      <option key={variant.id} value={variant.id}>
                        {variant.name}
                      </option>
                    ))}
                  </NativeSelect>
                </label>
              ) : null}
              <div className="flex flex-wrap items-center gap-4 text-xs sm:col-span-2 lg:col-span-3">
                <label className="flex items-center gap-2">
                  <Switch checked={draft.buy} disabled={locked} onCheckedChange={(checked) => update(draft.key, { buy: checked, ...(checked ? {} : { defaultBuy: false }) })} aria-label={t("buy", "Bought in")} />
                  {t("buy", "Bought in")}
                </label>
                <label className="flex items-center gap-2">
                  <Switch checked={draft.sell} disabled={locked} onCheckedChange={(checked) => update(draft.key, { sell: checked })} aria-label={t("sell", "Sold in")} />
                  {t("sell", "Sold in")}
                </label>
                <label className="flex items-center gap-2">
                  <Switch
                    checked={draft.defaultBuy}
                    disabled={locked || !draft.buy}
                    onCheckedChange={(checked) =>
                      setDrafts((current) =>
                        current.map((each) => (each.key === draft.key ? { ...each, defaultBuy: checked } : checked && each.variantId === draft.variantId ? { ...each, defaultBuy: false } : each)),
                      )
                    }
                    aria-label={t("defaultBuy", "Default for buying")}
                  />
                  {t("defaultBuy", "Default for buying")}
                </label>
                <Button
                  type="button"
                  size="icon"
                  variant="ghost"
                  className="ms-auto size-8"
                  aria-label={t("remove", "Remove pack")}
                  disabled={locked}
                  onClick={() => setDrafts((current) => current.filter((each) => each.key !== draft.key))}
                >
                  <Trash2 className="size-4" />
                </Button>
              </div>
            </section>
          );
        })}
        {canEdit ? (
          <div className="flex flex-wrap items-center justify-between gap-2">
            <Button type="button" size="sm" variant="outline" disabled={busy} onClick={() => setDrafts((current) => [...current, emptyPack(units, base, current)])} data-add-pack="">
              <Plus className="size-4" />
              {t("add", "Add a pack")}
            </Button>
            {changed ? (
              <div className="flex gap-2">
                <Button type="button" size="sm" variant="ghost" onClick={() => setDrafts(saved)} disabled={busy}>
                  {t("discard", "Discard")}
                </Button>
                <Button type="button" size="sm" onClick={() => void save()} disabled={busy} data-save-packs="">
                  {busy ? <Loader2 className="size-4 animate-spin" /> : null}
                  {t("save", "Save packs")}
                </Button>
              </div>
            ) : null}
          </div>
        ) : null}
      </CardContent>
    </Card>
  );
}
