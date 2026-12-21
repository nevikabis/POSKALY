"use client";

import { useCallback, useEffect, useState } from "react";
import { useLocale, useTranslations } from "next-intl";
import { formatCalendarDay } from "@/lib/dates/calendar-day";
import { EmptyState } from "@/components/common/empty-state";
import { FiltersBar, SearchField } from "@/components/common/filters-bar";
import { PageHeader } from "@/components/common/page-header";
import { PageShell } from "@/components/common/page-shell";
import { RecordRows } from "@/components/common/record-list";
import { Smartphone } from "@/components/icons/i/smartphone";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { NativeSelect } from "@/components/ui/native-select";
import { Skeleton } from "@/components/ui/skeleton";
import { useFallbackTranslator } from "@/hooks/use-fallback-translator";
import { toast } from "@/components/ui/toast-notification";
import { apiClient, describeApiError } from "@/lib/api/client";
import { api, native } from "@/lib/api/native";
import { blankModel, modelBodyOf, modelDraftOf, type DeviceModel, type ModelDraft, type ProductRef } from "@/lib/electronics/models-view";

/**
 * BT T2 Electronics (D-770): Products → Models, at `/products/models` (a shared feature: Settings → Inventory "Models"; both
 * electronics types start with it on). A model apart from its SKUs: its brand, the maker's code, the day it came out, the
 * products sold as it and the accessories that fit it (the till's card menu offers them). `products.edit` adds and edits;
 * the list filters by a word, a brand and the year it came out.
 */
export function ModelsPage({ canEdit }: { canEdit: boolean }) {
  const t = useTranslations("electronics.models");
  const tSafe = useFallbackTranslator(useTranslations());
  const locale = useLocale();
  const [shown, setShown] = useState<"active" | "archived">("active");
  const [word, setWord] = useState("");
  const [brandId, setBrandId] = useState("");
  const [year, setYear] = useState("");
  const [brands, setBrands] = useState<Array<{ _id: string; name: string }>>([]);
  const [items, setItems] = useState<DeviceModel[] | null>(null);
  const [draft, setDraft] = useState<ModelDraft | null>(null);

  useEffect(() => {
    apiClient
      .get<{ items: Array<{ _id: string; name: string }> }>("/api/v1/brands", { query: { limit: 200, status: "active" } })
      .then((answer) => setBrands(answer.items ?? []))
      .catch(() => setBrands([]));
  }, []);

  const load = useCallback(async () => {
    try {
      const query = {
        status: shown,
        ...(word.trim() ? { q: word.trim() } : {}),
        ...(brandId ? { brandId } : {}),
        ...(/^\d{4}$/.test(year) ? { releasedFrom: `${year}-01-01`, releasedTo: `${year}-12-31` } : {}),
      };
      setItems((await native(api.GET("/api/v1/device-models", { params: { query } }))).models as DeviceModel[]);
    } catch (error) {
      setItems([]);
      toast.error(describeApiError(error, t("loadFailed")));
    }
  }, [shown, word, brandId, year, t]);
  const filtered = word.trim() !== "" || brandId !== "" || year !== "" || shown !== "active";
  const clearFilters = () => {
    setWord("");
    setBrandId("");
    setYear("");
    setShown("active");
  };
  useEffect(() => {
    const timer = setTimeout(() => void load(), 200);
    return () => clearTimeout(timer);
  }, [load]);

  return (
    <PageShell data-testid="device-models">
      <PageHeader title={t("title")} count={items?.length} description={t("description")} primary={canEdit && !draft ? <Button onClick={() => setDraft(blankModel())}>{t("add")}</Button> : undefined} />
      {draft ? (
        <ModelEditor
          draft={draft}
          brands={brands}
          onChange={setDraft}
          onDone={async () => {
            setDraft(null);
            await load();
          }}
        />
      ) : null}
      <FiltersBar onClear={filtered ? clearFilters : undefined}>
        <SearchField label={t("search")} value={word} onChange={setWord} />
        <NativeSelect aria-label={t("brand")} value={brandId} onChange={(event) => setBrandId(event.target.value)}>
          <option value="">{t("anyBrand")}</option>
          {brands.map((brand) => (
            <option key={brand._id} value={brand._id}>
              {brand.name}
            </option>
          ))}
        </NativeSelect>
        <Input aria-label={t("year")} className="w-28 border-border-strong" inputMode="numeric" maxLength={4} placeholder={t("year")} value={year} onChange={(event) => setYear(event.target.value.replace(/\D/g, ""))} />
        <NativeSelect aria-label={t("show")} value={shown} onChange={(event) => setShown(event.target.value as "active" | "archived")}>
          {(["active", "archived"] as const).map((each) => (
            <option key={each} value={each}>
              {t(each)}
            </option>
          ))}
        </NativeSelect>
      </FiltersBar>
      {items === null ? (
        <Skeleton className="h-24 w-full" />
      ) : items.length === 0 ? (
        filtered ? (
          <EmptyState kind="filtered" icon={<Smartphone />} title={tSafe("electronics.models.noMatch", "No model matches these filters")} />
        ) : (
          <EmptyState kind="empty" icon={<Smartphone />} title={t("empty")} description={tSafe("electronics.models.emptyText", "A model groups the products sold as one device, with the accessories that fit it.")} />
        )
      ) : (
        <div className="overflow-hidden rounded-card border border-border bg-card shadow-card">
          <RecordRows>
            {items.map((model) => (
              <li key={model.id} className="flex flex-wrap items-center gap-3 px-3 py-2.5 text-small" data-model={model.name}>
                <div className="min-w-0 flex-1">
                  <div className="font-medium text-ink">
                    {model.brand ? <span className="me-1 text-ink-3">{model.brand.name}</span> : null}
                    {model.name}
                    {model.code ? <span className="ms-2 font-mono text-caption text-ink-3">{model.code}</span> : null}
                  </div>
                  <div className="text-caption text-ink-3">
                    {[model.releasedOn ? t("released", { day: formatCalendarDay(model.releasedOn, locale) }) : t("noRelease"), t("skus", { count: model.products.length }), t("fits", { count: model.accessories.length })].join(" · ")}
                  </div>
                </div>
                {canEdit ? (
                  <Button type="button" size="sm" variant="outline" onClick={() => setDraft(modelDraftOf(model))}>
                    {t("edit")}
                  </Button>
                ) : null}
              </li>
            ))}
          </RecordRows>
        </div>
      )}
    </PageShell>
  );
}

/** A product search that adds what is picked to a list (the model's SKUs, its accessories). */
export function ProductPicker({ label, picked, onChange, exclude = [] }: { label: string; picked: ProductRef[]; onChange: (next: ProductRef[]) => void; exclude?: string[] }) {
  const t = useTranslations("electronics.models");
  const [term, setTerm] = useState("");
  const [found, setFound] = useState<Array<{ _id: string; name: string }>>([]);
  useEffect(() => {
    if (!term.trim()) return setFound([]);
    const timer = setTimeout(() => {
      apiClient
        .get<{ items: Array<{ _id: string; name: string }> }>("/api/v1/products", { query: { limit: 8, status: "active", search: term.trim() } })
        .then((answer) => setFound(answer.items ?? []))
        .catch(() => setFound([]));
    }, 250);
    return () => clearTimeout(timer);
  }, [term]);
  return (
    <div className="space-y-1 text-xs" data-product-picker={label}>
      <span className="text-muted-foreground">{label}</span>
      <ol className="flex flex-wrap gap-1.5">
        {picked.map((product) => (
          <li key={product.id} className="inline-flex items-center gap-1 rounded-md bg-muted px-2 py-0.5 text-sm">
            {product.name}
            <button type="button" aria-label={t("remove", { name: product.name })} onClick={() => onChange(picked.filter((entry) => entry.id !== product.id))}>
              ×
            </button>
          </li>
        ))}
      </ol>
      <Input aria-label={`${label}: ${t("findProduct")}`} className="h-9 max-w-[320px]" placeholder={t("findProduct")} value={term} onChange={(event) => setTerm(event.target.value)} />
      {found.length ? (
        <ul className="max-w-[320px] rounded-md border border-line">
          {found
            .filter((product) => !picked.some((entry) => entry.id === product._id) && !exclude.includes(product._id))
            .map((product) => (
              <li key={product._id}>
                <button
                  type="button"
                  className="w-full px-2 py-1 text-start text-sm hover:bg-muted"
                  onClick={() => {
                    onChange([...picked, { id: product._id, name: product.name }]);
                    setTerm("");
                  }}
                >
                  {product.name}
                </button>
              </li>
            ))}
        </ul>
      ) : null}
    </div>
  );
}

function ModelEditor({ draft, brands, onChange, onDone }: { draft: ModelDraft; brands: Array<{ _id: string; name: string }>; onChange: (draft: ModelDraft) => void; onDone: () => Promise<void> }) {
  const t = useTranslations("electronics.models");
  const [busy, setBusy] = useState(false);
  const [errors, setErrors] = useState<Record<string, string[]>>({});
  const set = (patch: Partial<ModelDraft>) => onChange({ ...draft, ...patch });

  async function save(status = draft.status) {
    setBusy(true);
    setErrors({});
    try {
      const body = modelBodyOf({ ...draft, status });
      if (draft.id) await native(api.PUT("/api/v1/device-models/{id}", { params: { path: { id: draft.id } }, body }));
      else await native(api.POST("/api/v1/device-models", { body }));
      toast.success(t("saved"));
      await onDone();
    } catch (error) {
      const fields = (error as { errors?: Record<string, string[]> }).errors;
      if (fields) setErrors(fields);
      toast.error(describeApiError(error, t("failed")));
    } finally {
      setBusy(false);
    }
  }
  const field = (key: "name" | "code" | "releasedOn" | "note", label: string, props: Record<string, unknown> = {}) => (
    <label className="space-y-1 text-xs">
      <span className="text-muted-foreground">{label}</span>
      <Input aria-label={label} value={draft[key]} onChange={(event) => set({ [key]: event.target.value } as Partial<ModelDraft>)} {...props} />
      {errors[key] ? <span className="text-destructive">{errors[key]![0]}</span> : null}
    </label>
  );

  return (
    <section className="space-y-4 rounded-lg border border-line p-4" data-model-editor="">
      <div className="grid gap-3 sm:grid-cols-2">
        {field("name", t("fields.name"), { maxLength: 120, placeholder: t("namePlaceholder") })}
        {field("code", t("fields.code"), { maxLength: 60, placeholder: t("codePlaceholder") })}
        <label className="space-y-1 text-xs">
          <span className="block text-muted-foreground">{t("fields.brand")}</span>
          <NativeSelect aria-label={t("fields.brand")} value={draft.brandId} onChange={(event) => set({ brandId: event.target.value })}>
            <option value="">{t("noBrand")}</option>
            {brands.map((brand) => (
              <option key={brand._id} value={brand._id}>
                {brand.name}
              </option>
            ))}
          </NativeSelect>
          {errors.brandId ? <span className="text-destructive">{errors.brandId[0]}</span> : null}
        </label>
        {field("releasedOn", t("fields.releasedOn"), { type: "date" })}
      </div>
      {field("note", t("fields.note"), { maxLength: 500 })}
      <ProductPicker label={t("fields.products")} picked={draft.products} onChange={(products) => set({ products })} exclude={draft.accessories.map((each) => each.id)} />
      {errors.productIds ? <p className="text-xs text-destructive">{errors.productIds[0]}</p> : null}
      <ProductPicker label={t("fields.accessories")} picked={draft.accessories} onChange={(accessories) => set({ accessories })} exclude={draft.products.map((each) => each.id)} />
      {errors.accessoryIds ? <p className="text-xs text-destructive">{errors.accessoryIds[0]}</p> : null}
      <div className="flex flex-wrap gap-2">
        <Button type="button" disabled={busy || !draft.name.trim()} onClick={() => void save()} data-save-model="">
          {t("save")}
        </Button>
        {draft.id ? (
          <Button type="button" variant="outline" disabled={busy} onClick={() => void save(draft.status === "archived" ? "active" : "archived")}>
            {draft.status === "archived" ? t("restore") : t("archive")}
          </Button>
        ) : null}
        <Button type="button" variant="ghost" disabled={busy} onClick={() => void onDone()}>
          {t("cancel")}
        </Button>
      </div>
    </section>
  );
}
