"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
import { useLocale, useTranslations } from "next-intl";
import { formatCalendarDay } from "@/lib/dates/calendar-day";
import { differingKeys, SPEC_TEMPLATES, specValueText } from "@/lib/specifications/spec-rules";
import { PageHeader } from "@/components/common/page-header";
import { PageShell } from "@/components/common/page-shell";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { NativeSelect } from "@/components/ui/native-select";
import { Skeleton } from "@/components/ui/skeleton";
import { toast } from "@/components/ui/toast-notification";
import { apiClient, describeApiError } from "@/lib/api/client";
import { api, native } from "@/lib/api/native";
import { blankCondition, COMPARE_MAX, filtersOf, togglePick, type FinderCondition, type SpecField, type SpecProduct } from "@/lib/electronics/models-view";
import { useCurrencyFormatter } from "@/providers/currency-provider";

/**
 * BT T2 Electronics (D-770): Products → Find and compare, at `/products/specifications` (a shared feature: Settings →
 * Inventory "Specifications"; both electronics types start with it on). The salesman's finder: the catalogue by brand, the
 * year a model came out and each field's values (RAM at least 8 GB, 5G, dual SIM…), with the price and the stock at the
 * working branch; two to four picked and set side by side, the rows that differ marked. The Fields tab (`products.edit`)
 * holds the shop's fields and adds the electronics template's in one click.
 */
export function SpecFinderPage({ canEdit, locationId }: { canEdit: boolean; locationId: string | null }) {
  const t = useTranslations("electronics.specs");
  const [tab, setTab] = useState<"find" | "fields">("find");
  const [fields, setFields] = useState<SpecField[] | null>(null);

  const loadFields = useCallback(async () => {
    try {
      setFields((await native(api.GET("/api/v1/specifications/fields", { params: { query: { status: "all" } } }))).fields as SpecField[]);
    } catch (error) {
      setFields([]);
      toast.error(describeApiError(error, t("loadFailed")));
    }
  }, [t]);
  useEffect(() => void loadFields(), [loadFields]);
  const active = useMemo(() => (fields ?? []).filter((field) => field.status === "active"), [fields]);

  return (
    <PageShell data-testid="spec-finder">
      <PageHeader title={t("title")} description={t("description")} />
      {canEdit ? (
        <div className="inline-flex rounded-md border border-line p-0.5" role="tablist" aria-label={t("title")}>
          {(["find", "fields"] as const).map((each) => (
            <Button key={each} type="button" role="tab" size="sm" variant={tab === each ? "secondary" : "ghost"} aria-selected={tab === each} onClick={() => setTab(each)}>
              {t(`tabs.${each}`)}
            </Button>
          ))}
        </div>
      ) : null}
      {fields === null ? (
        <Skeleton className="h-24 w-full" />
      ) : tab === "fields" ? (
        <FieldsPanel fields={fields} onChanged={loadFields} />
      ) : (
        <Finder fields={active} locationId={locationId} canEdit={canEdit} onOpenFields={() => setTab("fields")} />
      )}
    </PageShell>
  );
}

function Finder({ fields, locationId, canEdit, onOpenFields }: { fields: SpecField[]; locationId: string | null; canEdit: boolean; onOpenFields: () => void }) {
  const t = useTranslations("electronics.specs");
  const fp = useCurrencyFormatter();
  const [word, setWord] = useState("");
  const [brandId, setBrandId] = useState("");
  const [fromYear, setFromYear] = useState("");
  const [inStock, setInStock] = useState(false);
  const [brands, setBrands] = useState<Array<{ _id: string; name: string }>>([]);
  const [conditions, setConditions] = useState<FinderCondition[]>([]);
  const [rows, setRows] = useState<SpecProduct[] | null>(null);
  const [picked, setPicked] = useState<string[]>([]);
  const [compared, setCompared] = useState<{ fields: SpecField[]; products: SpecProduct[] } | null>(null);
  const [onlyDifferent, setOnlyDifferent] = useState(false);

  useEffect(() => setConditions(fields.map((field) => blankCondition(field.key))), [fields]);
  useEffect(() => {
    apiClient
      .get<{ items: Array<{ _id: string; name: string }> }>("/api/v1/brands", { query: { limit: 200, status: "active" } })
      .then((answer) => setBrands(answer.items ?? []))
      .catch(() => setBrands([]));
  }, []);

  const body = useMemo(
    () => ({
      q: word.trim() || null,
      brandId: brandId || null,
      releasedFrom: /^\d{4}$/.test(fromYear) ? `${fromYear}-01-01` : null,
      filters: filtersOf(fields, conditions),
      locationId,
      inStock: inStock && Boolean(locationId),
      limit: 100,
    }),
    [word, brandId, fromYear, fields, conditions, locationId, inStock],
  );
  useEffect(() => {
    let live = true;
    const timer = setTimeout(() => {
      native(api.POST("/api/v1/specifications/find", { body }))
        .then((answer) => live && setRows(answer.products as SpecProduct[]))
        .catch((error) => {
          if (!live) return;
          setRows([]);
          toast.error(describeApiError(error, t("findFailed")));
        });
    }, 250);
    return () => {
      live = false;
      clearTimeout(timer);
    };
  }, [body, t]);

  const setCondition = (key: string, patch: Partial<FinderCondition>) => setConditions((all) => all.map((each) => (each.key === key ? { ...each, ...patch } : each)));
  const shownFields = fields.slice(0, 4);

  async function compare() {
    try {
      const answer = await native(api.GET("/api/v1/specifications/compare", { params: { query: { ids: picked.join(","), ...(locationId ? { locationId } : {}) } } }));
      setCompared(answer as { fields: SpecField[]; products: SpecProduct[] });
    } catch (error) {
      toast.error(describeApiError(error, t("compareFailed")));
    }
  }

  return (
    <div className="space-y-5">
      {fields.length === 0 ? (
        <p className="rounded-md border border-dashed border-line px-4 py-3 text-small text-ink-3" data-no-fields="">
          {t("noFields")}{" "}
          {canEdit ? (
            <Button type="button" size="sm" variant="link" onClick={onOpenFields}>
              {t("openFields")}
            </Button>
          ) : null}
        </p>
      ) : null}
      <div className="flex flex-wrap items-end gap-3">
        <Input aria-label={t("search")} className="h-9 max-w-[260px]" placeholder={t("search")} value={word} onChange={(event) => setWord(event.target.value)} />
        <NativeSelect aria-label={t("brand")} value={brandId} onChange={(event) => setBrandId(event.target.value)}>
          <option value="">{t("anyBrand")}</option>
          {brands.map((brand) => (
            <option key={brand._id} value={brand._id}>
              {brand.name}
            </option>
          ))}
        </NativeSelect>
        <Input aria-label={t("fromYear")} className="h-9 w-32" inputMode="numeric" maxLength={4} placeholder={t("fromYear")} value={fromYear} onChange={(event) => setFromYear(event.target.value.replace(/\D/g, ""))} />
        {locationId ? (
          <label className="inline-flex items-center gap-2 text-small">
            <input type="checkbox" checked={inStock} onChange={(event) => setInStock(event.target.checked)} />
            {t("inStock")}
          </label>
        ) : null}
      </div>
      {fields.length ? (
        <div className="grid gap-3 rounded-lg border border-line p-3 sm:grid-cols-2 lg:grid-cols-3" data-conditions="">
          {fields.map((field) => {
            const condition = conditions.find((each) => each.key === field.key) ?? blankCondition(field.key);
            const label = field.unit ? `${field.label} (${field.unit})` : field.label;
            return (
              <div key={field.key} className="space-y-1 text-xs" data-condition={field.key}>
                <span className="text-muted-foreground">{label}</span>
                {field.kind === "number" ? (
                  <div className="flex items-center gap-1">
                    <Input aria-label={t("min", { field: field.label })} className="h-8" inputMode="decimal" placeholder={t("minShort")} value={condition.min} onChange={(event) => setCondition(field.key, { min: event.target.value })} />
                    <span>–</span>
                    <Input aria-label={t("max", { field: field.label })} className="h-8" inputMode="decimal" placeholder={t("maxShort")} value={condition.max} onChange={(event) => setCondition(field.key, { max: event.target.value })} />
                  </div>
                ) : field.kind === "choice" ? (
                  <div className="flex flex-wrap gap-1">
                    {field.choices.map((choice) => {
                      const on = condition.anyOf.includes(choice);
                      return (
                        <Button
                          key={choice}
                          type="button"
                          size="sm"
                          variant={on ? "secondary" : "outline"}
                          aria-pressed={on}
                          className="h-7 px-2"
                          onClick={() => setCondition(field.key, { anyOf: on ? condition.anyOf.filter((each) => each !== choice) : [...condition.anyOf, choice] })}
                        >
                          {choice}
                        </Button>
                      );
                    })}
                  </div>
                ) : field.kind === "yes_no" ? (
                  <NativeSelect aria-label={field.label} value={condition.is} onChange={(event) => setCondition(field.key, { is: event.target.value as FinderCondition["is"] })}>
                    <option value="">{t("either")}</option>
                    <option value="yes">{t("yes")}</option>
                    <option value="no">{t("no")}</option>
                  </NativeSelect>
                ) : (
                  <Input aria-label={field.label} className="h-8" placeholder={t("contains")} value={condition.contains} onChange={(event) => setCondition(field.key, { contains: event.target.value })} />
                )}
              </div>
            );
          })}
        </div>
      ) : null}

      <div className="flex flex-wrap items-center gap-3">
        <span className="text-small text-ink-3">{rows === null ? "" : t("found", { count: rows.length })}</span>
        <Button type="button" size="sm" disabled={picked.length < 2} onClick={() => void compare()} data-compare="">
          {t("compare", { count: picked.length, most: COMPARE_MAX })}
        </Button>
        {picked.length ? (
          <Button type="button" size="sm" variant="ghost" onClick={() => setPicked([])}>
            {t("clearPicks")}
          </Button>
        ) : null}
      </div>

      {rows === null ? (
        <Skeleton className="h-24 w-full" />
      ) : rows.length === 0 ? (
        <p className="text-small text-ink-3">{t("none")}</p>
      ) : (
        <div className="overflow-x-auto rounded-lg border border-line">
          <table className="w-full text-small">
            <thead className="bg-muted/40 text-xs text-ink-3">
              <tr>
                <th className="w-8 px-3 py-2" />
                <th className="px-3 py-2 text-start">{t("product")}</th>
                <th className="px-3 py-2 text-start">{t("model")}</th>
                {shownFields.map((field) => (
                  <th key={field.key} className="px-3 py-2 text-start">
                    {field.label}
                  </th>
                ))}
                <th className="px-3 py-2 text-end">{t("price")}</th>
                {locationId ? <th className="px-3 py-2 text-end">{t("stockHere")}</th> : null}
              </tr>
            </thead>
            <tbody className="divide-y divide-line">
              {rows.map((row) => (
                <tr key={row.productId} data-spec-row={row.name}>
                  <td className="px-3 py-2">
                    <input
                      type="checkbox"
                      aria-label={t("pick", { name: row.name })}
                      checked={picked.includes(row.productId)}
                      onChange={() => {
                        const next = togglePick(picked, row.productId);
                        if (next === false) toast.error(t("tooMany", { most: COMPARE_MAX }));
                        else setPicked(next);
                      }}
                    />
                  </td>
                  <td className="px-3 py-2">
                    <div className="font-medium">{row.name}</div>
                    <div className="text-xs text-ink-3">{[row.brand?.name, row.sku].filter(Boolean).join(" · ")}</div>
                  </td>
                  <td className="px-3 py-2 text-xs">{row.model ? [row.model.name, row.model.releasedOn?.slice(0, 4)].filter(Boolean).join(" · ") : "—"}</td>
                  {shownFields.map((field) => (
                    <td key={field.key} className="px-3 py-2">
                      {specValueText(field, row.values[field.key], { yes: t("yes"), no: t("no") }) || "—"}
                    </td>
                  ))}
                  <td className="px-3 py-2 text-end tabular-nums">{fp(Number(row.price))}</td>
                  {locationId ? <td className="px-3 py-2 text-end tabular-nums">{Number(row.stockHere ?? 0)}</td> : null}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}

      {compared ? <Comparison compared={compared} onlyDifferent={onlyDifferent} setOnlyDifferent={setOnlyDifferent} showStock={Boolean(locationId)} onClose={() => setCompared(null)} /> : null}
    </div>
  );
}

/** Two to four products side by side; a row whose values are not all the same is marked. */
export function Comparison({
  compared,
  onlyDifferent,
  setOnlyDifferent,
  showStock,
  onClose,
}: {
  compared: { fields: SpecField[]; products: SpecProduct[] };
  onlyDifferent: boolean;
  setOnlyDifferent: (on: boolean) => void;
  showStock: boolean;
  onClose: () => void;
}) {
  const t = useTranslations("electronics.specs");
  const locale = useLocale();
  const fp = useCurrencyFormatter();
  const keys = compared.fields.map((field) => field.key);
  const differing = differingKeys(keys, compared.products);
  const rows = compared.fields.filter((field) => !onlyDifferent || differing.has(field.key));
  return (
    <section className="space-y-3 rounded-lg border border-line p-4" data-comparison="">
      <div className="flex flex-wrap items-center gap-3">
        <h2 className="flex-1 text-base font-semibold">{t("comparison")}</h2>
        <label className="inline-flex items-center gap-2 text-small">
          <input type="checkbox" checked={onlyDifferent} onChange={(event) => setOnlyDifferent(event.target.checked)} />
          {t("onlyDifferent")}
        </label>
        <Button type="button" size="sm" variant="ghost" onClick={onClose}>
          {t("close")}
        </Button>
      </div>
      <div className="overflow-x-auto">
        <table className="w-full text-small">
          <thead>
            <tr>
              <th className="px-3 py-2" />
              {compared.products.map((product) => (
                <th key={product.productId} className="px-3 py-2 text-start align-bottom">
                  <div className="font-semibold">{product.name}</div>
                  <div className="text-xs font-normal text-ink-3">{[product.brand?.name, product.model?.name].filter(Boolean).join(" · ")}</div>
                </th>
              ))}
            </tr>
          </thead>
          <tbody className="divide-y divide-line">
            <tr>
              <th className="px-3 py-2 text-start text-xs text-ink-3">{t("price")}</th>
              {compared.products.map((product) => (
                <td key={product.productId} className="px-3 py-2 tabular-nums">
                  {fp(Number(product.price))}
                </td>
              ))}
            </tr>
            <tr>
              <th className="px-3 py-2 text-start text-xs text-ink-3">{t("releasedOn")}</th>
              {compared.products.map((product) => (
                <td key={product.productId} className="px-3 py-2">
                  {product.model?.releasedOn ? formatCalendarDay(product.model.releasedOn, locale) : "—"}
                </td>
              ))}
            </tr>
            {rows.map((field) => (
              <tr key={field.key} data-compare-row={field.key} data-differs={differing.has(field.key) ? "" : undefined} className={differing.has(field.key) ? "bg-status-warning-soft/40" : undefined}>
                <th className="px-3 py-2 text-start text-xs text-ink-3">{field.label}</th>
                {compared.products.map((product) => (
                  <td key={product.productId} className="px-3 py-2">
                    {specValueText(field, product.values[field.key], { yes: t("yes"), no: t("no") }) || "—"}
                  </td>
                ))}
              </tr>
            ))}
            {showStock ? (
              <tr>
                <th className="px-3 py-2 text-start text-xs text-ink-3">{t("stockHere")}</th>
                {compared.products.map((product) => (
                  <td key={product.productId} className="px-3 py-2 tabular-nums">
                    {Number(product.stockHere ?? 0)}
                  </td>
                ))}
              </tr>
            ) : null}
          </tbody>
        </table>
      </div>
    </section>
  );
}

type FieldDraft = { label: string; kind: SpecField["kind"]; unit: string; choices: string };
const blankField = (): FieldDraft => ({ label: "", kind: "number", unit: "", choices: "" });

/** The shop's fields: the electronics template in one click, a new field, a field renamed, archived or restored. */
function FieldsPanel({ fields, onChanged }: { fields: SpecField[]; onChanged: () => Promise<void> }) {
  const t = useTranslations("electronics.specs.fields");
  const tk = useTranslations("electronics.specs.kinds");
  const ts = useTranslations("btsh.specs");
  // BT A shared (D-774): the template to add (electronics, hardware, auto parts).
  const [template, setTemplate] = useState<string>("electronics");
  const [draft, setDraft] = useState<FieldDraft>(blankField());
  const [busy, setBusy] = useState(false);
  const [errors, setErrors] = useState<Record<string, string[]>>({});

  async function run(action: () => Promise<unknown>, done: string) {
    setBusy(true);
    setErrors({});
    try {
      await action();
      if (done) toast.success(done);
      await onChanged();
      return true;
    } catch (error) {
      const found = (error as { errors?: Record<string, string[]> }).errors;
      if (found) setErrors(found);
      toast.error(describeApiError(error, t("failed")));
      return false;
    } finally {
      setBusy(false);
    }
  }

  const addTemplate = async () => {
    let added = 0;
    const ok = await run(async () => {
      added = (await native(api.POST("/api/v1/specifications/templates/{name}", { params: { path: { name: template as "electronics" } } }))).added;
    }, "");
    if (ok) toast.success(added ? t("templateAdded", { count: added }) : t("templateNothing"));
  };

  const create = async () => {
    const body = {
      label: draft.label.trim(),
      kind: draft.kind,
      unit: draft.kind === "number" ? draft.unit.trim() || null : null,
      choices: draft.kind === "choice" ? draft.choices.split(",").map((each) => each.trim()).filter(Boolean) : [],
    };
    if (await run(() => native(api.POST("/api/v1/specifications/fields", { body })), t("added"))) setDraft(blankField());
  };

  const patch = (field: SpecField, body: { label?: string; status?: "active" | "archived"; filterable?: boolean; comparable?: boolean }) =>
    run(() => native(api.PATCH("/api/v1/specifications/fields/{id}", { params: { path: { id: field.id } }, body })), t("saved"));

  return (
    <div className="space-y-5" data-fields-panel="">
      <div className="flex flex-wrap items-center gap-3 rounded-lg border border-line p-3">
        <div className="min-w-0 flex-1 text-small">
          <div className="font-medium">{t("templateTitle")}</div>
          <div className="text-xs text-ink-3">{t("templateHint")}</div>
        </div>
        <NativeSelect aria-label={ts("template")} className="w-44" value={template} onChange={(event) => setTemplate(event.target.value)} data-template-pick="">
          {Object.keys(SPEC_TEMPLATES).map((name) => (
            <option key={name} value={name}>
              {ts(`templates.${name}`)}
            </option>
          ))}
        </NativeSelect>
        <Button type="button" disabled={busy} onClick={() => void addTemplate()} data-add-template="">
          {t("templateAdd")}
        </Button>
      </div>

      <ul className="divide-y divide-line rounded-lg border border-line">
        {fields.map((field) => (
          <FieldRow key={field.id} field={field} busy={busy} kindLabel={tk(field.kind)} onSave={(label) => void patch(field, { label })} onStatus={(status) => void patch(field, { status })} onFlags={(flags) => void patch(field, flags)} />
        ))}
        {fields.length === 0 ? <li className="px-4 py-3 text-small text-ink-3">{t("empty")}</li> : null}
      </ul>

      <section className="space-y-3 rounded-lg border border-line p-3" data-new-field="">
        <div className="text-small font-medium">{t("newTitle")}</div>
        <div className="flex flex-wrap items-end gap-3">
          <label className="space-y-1 text-xs">
            <span className="text-muted-foreground">{t("label")}</span>
            <Input aria-label={t("label")} className="h-9 w-48" maxLength={80} value={draft.label} onChange={(event) => setDraft({ ...draft, label: event.target.value })} />
            {errors.label || errors.key ? <span className="block text-destructive">{(errors.label ?? errors.key)![0]}</span> : null}
          </label>
          <label className="space-y-1 text-xs">
            <span className="text-muted-foreground">{t("kind")}</span>
            <NativeSelect aria-label={t("kind")} value={draft.kind} onChange={(event) => setDraft({ ...draft, kind: event.target.value as FieldDraft["kind"] })}>
              {(["number", "text", "choice", "yes_no"] as const).map((kind) => (
                <option key={kind} value={kind}>
                  {tk(kind)}
                </option>
              ))}
            </NativeSelect>
          </label>
          {draft.kind === "number" ? (
            <label className="space-y-1 text-xs">
              <span className="text-muted-foreground">{t("unit")}</span>
              <Input aria-label={t("unit")} className="h-9 w-24" maxLength={16} value={draft.unit} onChange={(event) => setDraft({ ...draft, unit: event.target.value })} />
            </label>
          ) : null}
          {draft.kind === "choice" ? (
            <label className="space-y-1 text-xs">
              <span className="text-muted-foreground">{t("choices")}</span>
              <Input aria-label={t("choices")} className="h-9 w-64" placeholder={t("choicesHint")} value={draft.choices} onChange={(event) => setDraft({ ...draft, choices: event.target.value })} />
              {errors.choices ? <span className="block text-destructive">{errors.choices[0]}</span> : null}
            </label>
          ) : null}
          <Button type="button" disabled={busy || !draft.label.trim()} onClick={() => void create()} data-create-field="">
            {t("add")}
          </Button>
        </div>
      </section>
    </div>
  );
}

function FieldRow({ field, busy, kindLabel, onSave, onStatus, onFlags }: { field: SpecField; busy: boolean; kindLabel: string; onSave: (label: string) => void; onStatus: (status: "active" | "archived") => void; onFlags: (flags: { filterable?: boolean; comparable?: boolean }) => void }) {
  const t = useTranslations("electronics.specs.fields");
  const ts = useTranslations("btsh.specs");
  const [label, setLabel] = useState(field.label);
  useEffect(() => setLabel(field.label), [field.label]);
  return (
    <li className="flex flex-wrap items-center gap-3 px-4 py-2 text-small" data-field={field.key}>
      <Input aria-label={t("rename", { key: field.key })} className="h-8 w-48" maxLength={80} value={label} onChange={(event) => setLabel(event.target.value)} disabled={field.status === "archived"} />
      <span className="font-mono text-xs text-ink-3">{field.key}</span>
      <span className="text-xs text-ink-3">{[kindLabel, field.unit, field.choices.join(", ")].filter(Boolean).join(" · ")}</span>
      <span className="flex-1" />
      {/* BT A shared (D-774): searchable and compared, each a toggle. */}
      <Button type="button" size="sm" variant={field.filterable !== false ? "secondary" : "ghost"} aria-pressed={field.filterable !== false} disabled={busy} onClick={() => onFlags({ filterable: field.filterable === false })} data-flag="filterable">
        {ts("filterable")}
      </Button>
      <Button type="button" size="sm" variant={field.comparable !== false ? "secondary" : "ghost"} aria-pressed={field.comparable !== false} disabled={busy} onClick={() => onFlags({ comparable: field.comparable === false })} data-flag="comparable">
        {ts("comparable")}
      </Button>
      {label.trim() && label.trim() !== field.label ? (
        <Button type="button" size="sm" disabled={busy} onClick={() => onSave(label.trim())}>
          {t("save")}
        </Button>
      ) : null}
      <Button type="button" size="sm" variant="outline" disabled={busy} onClick={() => onStatus(field.status === "archived" ? "active" : "archived")}>
        {field.status === "archived" ? t("restore") : t("archive")}
      </Button>
    </li>
  );
}
