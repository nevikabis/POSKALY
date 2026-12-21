"use client";

import { useEffect, useId, useState } from "react";
import { Loader2 } from "@/components/icons/i/loader-2";
import { Plus } from "@/components/icons/i/plus";
import { Search } from "@/components/icons/i/search";
import { Trash2 } from "@/components/icons/i/trash-2";
import { X } from "@/components/icons/i/x";
import { useTranslations } from "next-intl";
import { MedicineAlternativesList } from "@/components/pharmacy/medicine-alternatives-dialog";
import { MedicineBadges } from "@/components/pharmacy/medicine-badges";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Checkbox } from "@/components/ui/checkbox";
import { Input } from "@/components/ui/input";
import { NativeSelect } from "@/components/ui/native-select";
import { toast } from "@/components/ui/toast-notification";
import { apiClient, describeApiError } from "@/lib/api/client";
import { api, native } from "@/lib/api/native";
import {
  DOSAGE_FORMS,
  emptyIngredient,
  MAX_INGREDIENTS,
  MAX_LOOK_ALIKES,
  STORAGE_CONDITIONS,
  type StorageCondition,
  type LookAlikeDraft,
  medicineBodyOf,
  medicineDraftOf,
  medicineDraftProblems,
  medicineSignature,
  STRENGTH_UNIT_TEXT,
  STRENGTH_UNITS,
  type DosageForm,
  type MedicineDraft,
  type MedicineGeneric,
  type MedicineProfile,
  type StrengthUnit,
} from "@/lib/pharmacy/medicine-view";

const MARKS = ["prescriptionRequired", "controlled", "highRisk"] as const;

/**
 * BT T1 Pharmacy (D-757): a stock item's medicine, on its page for a pharmacy (the type-only feature `pharmacy.medicines`):
 * its dosage form and its ingredients in order, each a generic and its strength ("Paracetamol 500 mg"; a combination has
 * several). A generic is picked from the shop's index or typed in (a new name joins the index on save). Saved on its own
 * (`PUT /pharmacy/medicines/:id`), apart from the product's form; the line it reads as is shown under the brand at the till.
 */
export function MedicineCard({
  productId,
  initial,
  canEdit,
  onDraftChange,
}: {
  /** Posmic D-835: null on a new product's form, where the medicine is saved with the product (no save button here). */
  productId: string | null;
  initial: MedicineProfile | null;
  canEdit: boolean;
  /** A new product's form: the medicine as it is now, and the shop's generics its names are matched against. */
  onDraftChange?: (draft: MedicineDraft, generics: MedicineGeneric[]) => void;
}) {
  const t = useTranslations("pharmacy.medicine");
  const tm = useTranslations("pharmacy.marks");
  const tl = useTranslations("pharmacy.lookAlikes");
  const ta = useTranslations("pharmacy.alternatives");
  const ts = useTranslations("pharmacy.storage");
  const listId = useId();
  const [view, setView] = useState(initial);
  const [saved, setSaved] = useState<MedicineDraft>(() =>
    initial ? medicineDraftOf(initial) : { ...medicineDraftOf({ dosageForm: null, ingredients: [] }), ingredients: [emptyIngredient()] },
  );
  const [draft, setDraft] = useState<MedicineDraft>(saved);
  const [generics, setGenerics] = useState<MedicineGeneric[]>([]);
  const [busy, setBusy] = useState(false);
  const changed = medicineSignature(draft) !== medicineSignature(saved);
  useEffect(() => {
    onDraftChange?.(draft, generics);
  }, [draft, generics, onDraftChange]);

  useEffect(() => {
    if (!canEdit) return;
    let live = true;
    native(api.GET("/api/v1/pharmacy/generics", { params: { query: { status: "active" } } }))
      .then((answer) => {
        if (live) setGenerics(answer.items);
      })
      .catch(() => undefined);
    return () => {
      live = false;
    };
  }, [canEdit]);

  const update = (key: string, patch: Partial<MedicineDraft["ingredients"][number]>) =>
    setDraft((current) => ({ ...current, ingredients: current.ingredients.map((ingredient) => (ingredient.key === key ? { ...ingredient, ...patch } : ingredient)) }));

  async function save() {
    if (busy || !changed || !productId) return;
    const problems = medicineDraftProblems(draft);
    if (problems.length > 0) {
      toast.error(problems.map((problem) => t(`problems.${problem}`)).join(" "));
      return;
    }
    setBusy(true);
    try {
      const answer = await native(api.PUT("/api/v1/pharmacy/medicines/{id}", { params: { path: { id: productId } }, body: medicineBodyOf(draft, generics) }));
      const next = medicineDraftOf(answer);
      setView(answer);
      setSaved(next);
      setDraft(next);
      toast.success(t("saved"));
    } catch (error) {
      toast.error(describeApiError(error, t("failed")));
    } finally {
      setBusy(false);
    }
  }

  const disabled = busy || !canEdit;
  return (
    <Card className="gap-2" data-medicine-card={productId ?? "new"}>
      <CardHeader>
        <CardTitle>{t("title")}</CardTitle>
        <CardDescription>{t("description")}</CardDescription>
      </CardHeader>
      <CardContent className="space-y-3">
        <label className="block max-w-[240px] space-y-1 text-xs">
          <span className="block text-muted-foreground">{t("dosageForm")}</span>
          <NativeSelect
            aria-label={t("dosageForm")}
            value={draft.dosageForm}
            disabled={disabled}
            onChange={(event) => setDraft((current) => ({ ...current, dosageForm: event.target.value as DosageForm | "" }))}
          >
            <option value="">{t("noForm")}</option>
            {DOSAGE_FORMS.map((form) => (
              <option key={form} value={form}>
                {t(`forms.${form}`)}
              </option>
            ))}
          </NativeSelect>
        </label>

        {/* BT T3 (D-759): where it is kept; the cold chain is marked at receiving and on the branch's fridge list. */}
        <label className="block max-w-[320px] space-y-1 text-xs">
          <span className="block text-muted-foreground">{ts("label")}</span>
          <NativeSelect
            aria-label={ts("label")}
            value={draft.storage}
            disabled={disabled}
            onChange={(event) => setDraft((current) => ({ ...current, storage: event.target.value as StorageCondition | "" }))}
            data-medicine-storage=""
          >
            <option value="">{ts("notSet")}</option>
            {STORAGE_CONDITIONS.map((storage) => (
              <option key={storage} value={storage}>
                {ts(storage)}
              </option>
            ))}
          </NativeSelect>
          <span className="block text-muted-foreground">{ts("help")}</span>
        </label>

        {/* BT T2 (D-758): the marks, each a badge on the product and at the till. */}
        <fieldset className="space-y-2 rounded-lg border p-3" data-medicine-marks="">
          <legend className="px-1 text-xs text-muted-foreground">{tm("title")}</legend>
          {MARKS.map((mark) => (
            <label key={mark} className="flex items-start gap-2 text-sm">
              <Checkbox
                aria-label={tm(mark)}
                checked={draft[mark]}
                disabled={disabled}
                onCheckedChange={(checked) => setDraft((current) => ({ ...current, [mark]: checked }))}
                data-medicine-mark={mark}
              />
              <span>
                <span className="font-medium">{tm(mark)}</span>
                <span className="block text-xs text-muted-foreground">{tm(`${mark === "prescriptionRequired" ? "prescription" : mark}Help`)}</span>
              </span>
            </label>
          ))}
        </fieldset>

        <datalist id={listId}>
          {generics.map((generic) => (
            <option key={generic.id} value={generic.name} />
          ))}
        </datalist>
        {draft.ingredients.length === 0 ? <p className="text-sm text-muted-foreground">{t("none")}</p> : null}
        {draft.ingredients.map((ingredient, index) => (
          <section key={ingredient.key} className="grid items-end gap-2 rounded-lg border p-3 sm:grid-cols-[minmax(200px,1fr)_120px_128px_auto]" data-ingredient={index}>
            <label className="space-y-1 text-xs">
              <span className="text-muted-foreground">{t("generic")}</span>
              <Input
                aria-label={t("generic")}
                className="h-9"
                list={listId}
                placeholder={t("genericPlaceholder")}
                value={ingredient.name}
                disabled={disabled}
                maxLength={120}
                onChange={(event) => update(ingredient.key, { name: event.target.value })}
              />
            </label>
            <label className="space-y-1 text-xs">
              <span className="text-muted-foreground">{t("strength")}</span>
              <Input
                aria-label={t("strength")}
                inputMode="decimal"
                className="h-9"
                placeholder="500"
                value={ingredient.strength}
                disabled={disabled}
                onChange={(event) => update(ingredient.key, { strength: event.target.value })}
              />
            </label>
            <label className="space-y-1 text-xs">
              <span className="block text-muted-foreground">{t("unit")}</span>
              <NativeSelect aria-label={t("unit")} value={ingredient.unit} disabled={disabled} onChange={(event) => update(ingredient.key, { unit: event.target.value as StrengthUnit | "" })}>
                <option value="">{t("noUnit")}</option>
                {STRENGTH_UNITS.map((unit) => (
                  <option key={unit} value={unit}>
                    {STRENGTH_UNIT_TEXT[unit]}
                  </option>
                ))}
              </NativeSelect>
            </label>
            <Button
              type="button"
              size="icon"
              variant="ghost"
              className="size-9"
              aria-label={t("remove")}
              disabled={disabled}
              onClick={() => setDraft((current) => ({ ...current, ingredients: current.ingredients.filter((each) => each.key !== ingredient.key) }))}
            >
              <Trash2 className="size-4" />
            </Button>
          </section>
        ))}
        {view?.label && !changed ? (
          <p className="text-sm" data-medicine-label="">
            <span className="text-muted-foreground">{t("readsAs")}</span> {view.label}
          </p>
        ) : null}

        {/* BT T2 (D-758): the products it is mistaken for (LASA), a pair read from either side. */}
        <section className="space-y-2 rounded-lg border p-3" data-look-alikes="">
          <div>
            <p className="text-sm font-medium">{tl("title")}</p>
            <p className="text-xs text-muted-foreground">{tl("description")}</p>
          </div>
          {draft.lookAlikes.length === 0 ? <p className="text-sm text-muted-foreground">{tl("none")}</p> : null}
          <div className="flex flex-wrap gap-1.5">
            {draft.lookAlikes.map((other) => (
              <span key={other.productId} className="inline-flex items-center gap-1 rounded-full border bg-card px-2 py-0.5 text-sm" data-look-alike={other.productId}>
                {other.name}
                {canEdit ? (
                  <button
                    type="button"
                    className="text-muted-foreground hover:text-foreground"
                    aria-label={tl("remove", { name: other.name })}
                    disabled={busy}
                    onClick={() => setDraft((current) => ({ ...current, lookAlikes: current.lookAlikes.filter((each) => each.productId !== other.productId) }))}
                  >
                    <X className="size-3.5" aria-hidden />
                  </button>
                ) : null}
              </span>
            ))}
          </div>
          {canEdit && draft.lookAlikes.length < MAX_LOOK_ALIKES ? (
            <LookAlikePicker
              productId={productId ?? ""}
              taken={draft.lookAlikes.map((other) => other.productId)}
              placeholder={tl("search")}
              disabled={busy}
              onPick={(other) => setDraft((current) => ({ ...current, lookAlikes: [...current.lookAlikes, other] }))}
            />
          ) : null}
        </section>
        {canEdit ? (
          <div className="flex flex-wrap items-center justify-between gap-2">
            <Button
              type="button"
              size="sm"
              variant="outline"
              disabled={busy || draft.ingredients.length >= MAX_INGREDIENTS}
              onClick={() => setDraft((current) => ({ ...current, ingredients: [...current.ingredients, emptyIngredient()] }))}
              data-add-ingredient=""
            >
              <Plus className="size-4" />
              {t("add")}
            </Button>
            {changed && productId ? (
              <div className="flex gap-2">
                <Button type="button" size="sm" variant="ghost" onClick={() => setDraft(saved)} disabled={busy}>
                  {t("discard")}
                </Button>
                <Button type="button" size="sm" onClick={() => void save()} disabled={busy} data-save-medicine="">
                  {busy ? <Loader2 className="size-4 animate-spin" /> : null}
                  {t("save")}
                </Button>
              </div>
            ) : null}
          </div>
        ) : null}

        {/* BT T2 (D-758): the other brands of the same generics, with every branch's stock (as saved). */}
        {view?.label && productId ? (
          <section className="space-y-2 border-t pt-3" data-medicine-alternatives-section="">
            <div className="flex items-center gap-2">
              <p className="text-sm font-medium">{ta("title")}</p>
              <MedicineBadges medicine={{ ...view, lookAlikes: view.lookAlikes.map((other) => other.name) }} />
            </div>
            <p className="text-xs text-muted-foreground">{ta("description")}</p>
            <MedicineAlternativesList key={view.updatedAt ?? ""} productId={productId} />
          </section>
        ) : null}
      </CardContent>
    </Card>
  );
}

/** BT T2 (D-758): a stock product to mark as a look-alike, found by name or SKU (the product list's search). */
function LookAlikePicker({
  productId,
  taken,
  placeholder,
  disabled,
  onPick,
}: {
  productId: string;
  taken: readonly string[];
  placeholder: string;
  disabled: boolean;
  onPick: (other: LookAlikeDraft) => void;
}) {
  const [term, setTerm] = useState("");
  const [hits, setHits] = useState<LookAlikeDraft[]>([]);
  useEffect(() => {
    if (term.trim().length < 2) {
      setHits([]);
      return;
    }
    let live = true;
    const timer = setTimeout(() => {
      apiClient
        .get<{ items: Array<{ _id: string; name: string }> }>("/api/v1/products", { query: { limit: 8, status: "active", kind: "stock", search: term.trim() } })
        .then((page) => live && setHits(page.items.map((row) => ({ productId: row._id, name: row.name }))))
        .catch(() => live && setHits([]));
    }, 250);
    return () => {
      live = false;
      clearTimeout(timer);
    };
  }, [term]);
  const shown = hits.filter((hit) => hit.productId !== productId && !taken.includes(hit.productId));
  return (
    <div className="space-y-1">
      <div className="relative max-w-sm">
        <Search className="pointer-events-none absolute start-3 top-1/2 size-4 -translate-y-1/2 text-ink-3" aria-hidden />
        <Input className="h-9 ps-9" value={term} disabled={disabled} onChange={(event) => setTerm(event.target.value)} placeholder={placeholder} aria-label={placeholder} />
      </div>
      {shown.length > 0 ? (
        <ul className="max-w-sm divide-y rounded-lg border">
          {shown.map((hit) => (
            <li key={hit.productId}>
              <button
                type="button"
                className="w-full px-3 py-1.5 text-start text-sm hover:bg-accent"
                onClick={() => {
                  onPick(hit);
                  setTerm("");
                  setHits([]);
                }}
                data-look-alike-hit={hit.productId}
              >
                {hit.name}
              </button>
            </li>
          ))}
        </ul>
      ) : null}
    </div>
  );
}
