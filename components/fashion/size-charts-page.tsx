"use client";

import { useCallback, useEffect, useState } from "react";
import { useTranslations } from "next-intl";
import { PageHeader } from "@/components/common/page-header";
import { PageShell } from "@/components/common/page-shell";
import { SizeChartTable } from "@/components/fashion/size-chart-table";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Skeleton } from "@/components/ui/skeleton";
import { toast } from "@/components/ui/toast-notification";
import { apiClient, describeApiError } from "@/lib/api/client";
import { api, native } from "@/lib/api/native";
import { chartBodyOf, chartDraftOf, newChartDraft, withMeasurement, withoutMeasurement, type SizeChart, type SizeChartDraft } from "@/lib/fashion/fashion-view";

/**
 * BT T2 Fashion (D-766): Products → Size charts, at `/products/size-charts` (a fashion shop's alone, `products.view`): the
 * customer's size charts, each a row per size and a column per measurement, in cm or inches, for the categories and the
 * products it names (a product's own chart over its category's; a category or product another chart had moves to the
 * one saved). `products.edit` adds, edits, archives and restores. Each chart prints for the shop floor; the till shows a
 * product's chart to the customer.
 */
export function SizeChartsPage({ canEdit }: { canEdit: boolean }) {
  const t = useTranslations("fashion.chart");
  const [shown, setShown] = useState<"active" | "archived">("active");
  const [items, setItems] = useState<SizeChart[] | null>(null);
  const [draft, setDraft] = useState<SizeChartDraft | null>(null);
  const [printing, setPrinting] = useState<SizeChart | null>(null);

  const load = useCallback(async () => {
    try {
      setItems((await native(api.GET("/api/v1/fashion/size-charts", { params: { query: { status: shown } } }))).items);
    } catch (error) {
      setItems([]);
      toast.error(describeApiError(error, t("loadFailed")));
    }
  }, [shown, t]);
  useEffect(() => void load(), [load]);

  useEffect(() => {
    if (!printing) return;
    const timer = setTimeout(() => {
      window.print();
      setPrinting(null);
    }, 50);
    return () => clearTimeout(timer);
  }, [printing]);

  return (
    <PageShell data-testid="size-charts">
      <div className="print:hidden space-y-6">
        <PageHeader
          title={t("title")}
          count={items?.length}
          description={t("description")}
          primary={canEdit && !draft ? <Button onClick={() => setDraft(newChartDraft())}>{t("add")}</Button> : undefined}
        />
        {draft ? (
          <ChartEditor
            draft={draft}
            onChange={setDraft}
            onDone={async () => {
              setDraft(null);
              await load();
            }}
          />
        ) : null}
        <div className="inline-flex rounded-md border border-line p-0.5" role="group" aria-label={t("show")}>
          {(["active", "archived"] as const).map((each) => (
            <Button key={each} type="button" size="sm" variant={shown === each ? "secondary" : "ghost"} aria-pressed={shown === each} onClick={() => setShown(each)}>
              {t(each)}
            </Button>
          ))}
        </div>
        {items === null ? (
          <Skeleton className="h-32 w-full" />
        ) : items.length === 0 ? (
          <p className="text-small text-ink-3">{shown === "active" ? t("empty") : t("noneArchived")}</p>
        ) : (
          <div className="grid gap-4 md:grid-cols-2">
            {items.map((chart) => (
              <section key={chart.id} className="space-y-3 rounded-lg border border-line p-4" data-chart={chart.name}>
                <div className="flex flex-wrap items-start gap-2">
                  <div className="min-w-0 flex-1">
                    <h2 className="font-semibold">{chart.name}</h2>
                    <p className="text-xs text-muted-foreground">
                      {[...chart.categories.map((category) => category.name), ...chart.products.map((product) => product.name)].join(", ") || t("forNothing")}
                    </p>
                  </div>
                  <Button type="button" size="sm" variant="ghost" onClick={() => setPrinting(chart)}>
                    {t("print")}
                  </Button>
                  {canEdit ? (
                    <Button type="button" size="sm" variant="outline" onClick={() => setDraft(chartDraftOf(chart))}>
                      {t("edit")}
                    </Button>
                  ) : null}
                </div>
                <SizeChartTable chart={chart} />
              </section>
            ))}
          </div>
        )}
      </div>
      {printing ? (
        <div className="hidden print:block" data-print-chart="">
          <h1 className="mb-3 text-xl font-semibold">{printing.name}</h1>
          <SizeChartTable chart={printing} switchable={false} />
        </div>
      ) : null}
    </PageShell>
  );
}

function ChartEditor({ draft, onChange, onDone }: { draft: SizeChartDraft; onChange: (draft: SizeChartDraft) => void; onDone: () => Promise<void> }) {
  const t = useTranslations("fashion.chart");
  const [busy, setBusy] = useState(false);
  const [errors, setErrors] = useState<Record<string, string[]>>({});
  const [categories, setCategories] = useState<Array<{ _id: string; name: string }>>([]);
  const [productTerm, setProductTerm] = useState("");
  const [found, setFound] = useState<Array<{ _id: string; name: string }>>([]);
  const set = (patch: Partial<SizeChartDraft>) => onChange({ ...draft, ...patch });

  useEffect(() => {
    apiClient
      .get<{ categories: Array<{ _id: string; name: string }> }>("/api/v1/categories")
      .then((answer) => setCategories(answer.categories ?? []))
      .catch(() => setCategories([]));
  }, []);
  useEffect(() => {
    if (!productTerm.trim()) return setFound([]);
    const timer = setTimeout(() => {
      apiClient
        .get<{ items: Array<{ _id: string; name: string }> }>("/api/v1/products", { query: { limit: 8, status: "active", kind: "stock", search: productTerm.trim() } })
        .then((answer) => setFound(answer.items ?? []))
        .catch(() => setFound([]));
    }, 250);
    return () => clearTimeout(timer);
  }, [productTerm]);

  async function save(status = draft.status) {
    setBusy(true);
    setErrors({});
    try {
      const body = chartBodyOf({ ...draft, status });
      if (draft.id) await native(api.PUT("/api/v1/fashion/size-charts/{id}", { params: { path: { id: draft.id } }, body }));
      else await native(api.POST("/api/v1/fashion/size-charts", { body }));
      toast.success(status === "archived" && draft.status !== "archived" ? t("archivedDone") : t("saved"));
      await onDone();
    } catch (error) {
      const fields = (error as { errors?: Record<string, string[]> }).errors;
      if (fields) setErrors(fields);
      toast.error(describeApiError(error, t("failed")));
    } finally {
      setBusy(false);
    }
  }
  const errorOf = (field: string) => errors[field]?.[0];

  return (
    <section className="space-y-4 rounded-lg border border-line p-4" data-chart-editor="">
      <div className="flex flex-wrap gap-3">
        <label className="min-w-[220px] flex-1 space-y-1 text-xs">
          <span className="text-muted-foreground">{t("name")}</span>
          <Input aria-label={t("name")} value={draft.name} maxLength={120} placeholder={t("namePlaceholder")} onChange={(event) => set({ name: event.target.value })} />
          {errorOf("name") ? <span className="text-destructive">{errorOf("name")}</span> : null}
        </label>
        <label className="space-y-1 text-xs">
          <span className="text-muted-foreground">{t("unit")}</span>
          <select aria-label={t("unit")} className="h-9 rounded-md border border-line bg-background px-2 text-sm" value={draft.unit} onChange={(event) => set({ unit: event.target.value as "cm" | "in" })}>
            <option value="cm">{t("units.cm")}</option>
            <option value="in">{t("units.in")}</option>
          </select>
        </label>
      </div>

      <div className="overflow-x-auto">
        <table className="text-sm">
          <thead>
            <tr>
              <th className="px-1 text-start text-xs font-medium text-muted-foreground">{t("size")}</th>
              {draft.measurements.map((measure, index) => (
                <th key={index} className="px-1">
                  <div className="flex items-center gap-1">
                    <Input
                      aria-label={t("measurementName", { n: index + 1 })}
                      className="h-8 w-28"
                      value={measure}
                      maxLength={40}
                      onChange={(event) => set({ measurements: draft.measurements.map((entry, at) => (at === index ? event.target.value : entry)) })}
                    />
                    {draft.measurements.length > 1 ? (
                      <Button type="button" size="sm" variant="ghost" aria-label={t("removeMeasurement", { name: measure || index + 1 })} onClick={() => onChange(withoutMeasurement(draft, index))}>
                        ×
                      </Button>
                    ) : null}
                  </div>
                  {errorOf(`measurements.${index}`) ? <span className="text-xs font-normal text-destructive">{errorOf(`measurements.${index}`)}</span> : null}
                </th>
              ))}
              <th className="px-1">
                {draft.measurements.length < 12 ? (
                  <Button type="button" size="sm" variant="ghost" onClick={() => onChange(withMeasurement(draft, ""))}>
                    {t("addMeasurement")}
                  </Button>
                ) : null}
              </th>
            </tr>
          </thead>
          <tbody>
            {draft.rows.map((row, index) => (
              <tr key={index}>
                <td className="px-1 py-0.5">
                  <Input
                    aria-label={t("sizeOfRow", { n: index + 1 })}
                    className="h-8 w-20"
                    value={row.size}
                    maxLength={20}
                    onChange={(event) => set({ rows: draft.rows.map((entry, at) => (at === index ? { ...entry, size: event.target.value } : entry)) })}
                  />
                  {errorOf(`rows.${index}.size`) ? <div className="text-xs text-destructive">{errorOf(`rows.${index}.size`)}</div> : null}
                </td>
                {row.values.map((value, column) => (
                  <td key={column} className="px-1 py-0.5">
                    <Input
                      aria-label={t("valueOf", { size: row.size || index + 1, measure: draft.measurements[column] || column + 1 })}
                      className="h-8 w-28"
                      value={value}
                      maxLength={20}
                      placeholder="96–100"
                      onChange={(event) =>
                        set({ rows: draft.rows.map((entry, at) => (at === index ? { ...entry, values: entry.values.map((cell, c) => (c === column ? event.target.value : cell)) } : entry)) })
                      }
                    />
                  </td>
                ))}
                <td className="px-1">
                  <Button type="button" size="sm" variant="ghost" aria-label={t("removeSize", { size: row.size || index + 1 })} onClick={() => set({ rows: draft.rows.filter((_, at) => at !== index) })}>
                    ×
                  </Button>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
        {draft.rows.length < 40 ? (
          <Button type="button" size="sm" variant="ghost" onClick={() => set({ rows: [...draft.rows, { size: "", values: draft.measurements.map(() => "") }] })}>
            {t("addSize")}
          </Button>
        ) : null}
        {errorOf("rows") ? <p className="text-xs text-destructive">{errorOf("rows")}</p> : null}
      </div>

      <label className="block space-y-1 text-xs">
        <span className="text-muted-foreground">{t("note")}</span>
        <Input aria-label={t("note")} value={draft.note} maxLength={500} placeholder={t("notePlaceholder")} onChange={(event) => set({ note: event.target.value })} />
      </label>

      <fieldset className="space-y-1 text-xs">
        <legend className="text-muted-foreground">{t("categories")}</legend>
        <div className="flex flex-wrap gap-2">
          {categories.map((category) => (
            <label key={category._id} className="inline-flex items-center gap-1.5 rounded-md border border-line px-2 py-1 text-sm">
              <input
                type="checkbox"
                checked={draft.categoryIds.includes(category._id)}
                onChange={(event) =>
                  set({
                    categoryIds: event.target.checked ? [...draft.categoryIds, category._id] : draft.categoryIds.filter((id) => id !== category._id),
                    categoryNames: { ...draft.categoryNames, [category._id]: category.name },
                  })
                }
              />
              {category.name}
            </label>
          ))}
        </div>
        {errorOf("categoryIds") ? <span className="text-destructive">{errorOf("categoryIds")}</span> : null}
      </fieldset>

      <div className="space-y-1 text-xs">
        <span className="text-muted-foreground">{t("products")}</span>
        <div className="flex flex-wrap gap-1.5">
          {draft.productIds.map((id) => (
            <span key={id} className="inline-flex items-center gap-1 rounded-md bg-muted px-2 py-0.5 text-sm">
              {draft.productNames[id] ?? id}
              <button type="button" aria-label={t("removeProduct", { name: draft.productNames[id] ?? id })} onClick={() => set({ productIds: draft.productIds.filter((entry) => entry !== id) })}>
                ×
              </button>
            </span>
          ))}
        </div>
        <Input aria-label={t("findProduct")} className="h-9 max-w-[320px]" placeholder={t("findProduct")} value={productTerm} onChange={(event) => setProductTerm(event.target.value)} />
        {found.length ? (
          <ul className="max-w-[320px] rounded-md border border-line">
            {found
              .filter((product) => !draft.productIds.includes(product._id))
              .map((product) => (
                <li key={product._id}>
                  <button
                    type="button"
                    className="w-full px-2 py-1 text-start text-sm hover:bg-muted"
                    onClick={() => {
                      set({ productIds: [...draft.productIds, product._id], productNames: { ...draft.productNames, [product._id]: product.name } });
                      setProductTerm("");
                    }}
                  >
                    {product.name}
                  </button>
                </li>
              ))}
          </ul>
        ) : null}
        {errorOf("productIds") ? <span className="text-destructive">{errorOf("productIds")}</span> : null}
      </div>

      <div className="flex flex-wrap gap-2">
        <Button type="button" disabled={busy} onClick={() => void save()} data-save-chart="">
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
