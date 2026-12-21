"use client";

import { useEffect, useState } from "react";
import { pl } from "@/components/price-lists/pl-api";
import { useTranslations } from "next-intl";
import { PageHeader } from "@/components/common/page-header";
import { Button } from "@/components/restaurant/ui/button";
import { Input } from "@/components/ui/input";
import { NativeSelect } from "@/components/ui/native-select";
import { toast } from "@/components/ui/toast-notification";
import { apiClient, describeApiError } from "@/lib/api/client";
import { api, native } from "@/lib/api/native";

type Option = { _id: string; name: string };
type Target = "shelf" | "price_list";
type Mode = "percent" | "amount" | "set";
type Direction = "nearest" | "up" | "down";

export interface BulkDraft {
  target: Target;
  priceListId: string;
  categoryId: string;
  brandId: string;
  supplierId: string;
  mode: Mode;
  value: string;
  step: string;
  direction: Direction;
  ending: string;
  includeVariants: boolean;
}

export const blankBulkDraft = (): BulkDraft => ({ target: "shelf", priceListId: "", categoryId: "", brandId: "", supplierId: "", mode: "percent", value: "", step: "", direction: "nearest", ending: "", includeVariants: true });

/** The most suppliers `GET /api/v1/suppliers/search` answers (its query schema's maximum). */
export const SUPPLIER_PICKER_LIMIT = 25;

/** The body the preview and the apply send, or the first problem's message key. Pure (the screen test reads it). */
export function bulkBodyOf(draft: BulkDraft): { body: Record<string, unknown> } | { problem: "pickScope" | "pickList" | "value" } {
  if (!draft.categoryId && !draft.brandId && !draft.supplierId) return { problem: "pickScope" };
  if (draft.target === "price_list" && !draft.priceListId) return { problem: "pickList" };
  const value = Number(draft.value);
  if (!draft.value.trim() || !Number.isFinite(value)) return { problem: "value" };
  const number = (raw: string) => (raw.trim() && Number.isFinite(Number(raw)) ? Number(raw) : null);
  return {
    body: {
      target: draft.target,
      priceListId: draft.target === "price_list" ? draft.priceListId : null,
      categoryId: draft.categoryId || null,
      brandId: draft.brandId || null,
      supplierId: draft.supplierId || null,
      change: { mode: draft.mode, value },
      rounding: { step: number(draft.step), direction: draft.direction, ending: number(draft.ending) },
      includeVariants: draft.includeVariants,
    },
  };
}

interface PreviewRow {
  productId: string;
  variantId: string | null;
  name: string;
  sku: string | null;
  before: string | number;
  after: string | number;
  floor: string | number | null;
  belowFloor: boolean;
}
interface Preview {
  currency: string;
  rows: PreviewRow[];
  changing: number;
  belowFloor: number;
  truncated: boolean;
}

/**
 * BT A shared (D-774; 00-shared "Price floor ও bulk price change"): Products → Bulk price change. The items of a category,
 * a brand or a supplier; their shelf prices or a price list's; a percent, an amount or a set price, rounded. Previewed row
 * by row (those that would fall under their minimum price marked and left as they are), then applied in one go.
 */
export function BulkPricePage() {
  const t = useTranslations("btsh.bulk");
  const [draft, setDraft] = useState<BulkDraft>(blankBulkDraft());
  const [categories, setCategories] = useState<Option[]>([]);
  const [brands, setBrands] = useState<Option[]>([]);
  const [suppliers, setSuppliers] = useState<Option[]>([]);
  const [lists, setLists] = useState<Option[]>([]);
  const [preview, setPreview] = useState<Preview | null>(null);
  const [busy, setBusy] = useState(false);
  const set = <K extends keyof BulkDraft>(key: K, value: BulkDraft[K]) => {
    setDraft((current) => ({ ...current, [key]: value }));
    setPreview(null);
  };

  useEffect(() => {
    apiClient.get<{ categories: Option[] }>("/api/v1/categories").then((answer) => setCategories(answer.categories ?? []), () => setCategories([]));
    apiClient.get<{ items: Option[] }>("/api/v1/brands", { query: { limit: 200, status: "active" } }).then((answer) => setBrands(answer.items ?? []), () => setBrands([]));
    // The picker's route answers at most 25 (SupplierSearchQuerySchema): 100 was refused with a 400 and left the list empty.
    // The search route, not the list, since whoever changes prices may pick a supplier without suppliers.view (purchasing.view opens it).
    apiClient
      .get<{ suppliers: Array<{ _id?: string; id?: string; name: string }> }>("/api/v1/suppliers/search", { query: { q: "", limit: SUPPLIER_PICKER_LIMIT } })
      .then((answer) => setSuppliers((answer.suppliers ?? []).map((each) => ({ _id: String(each._id ?? each.id), name: each.name }))), () => setSuppliers([]));
    // BT wave 1 merge: price lists are a native route the legacy client does not name; read them as the price list screens do.
    pl<{ items: Array<{ _id?: string; id?: string; name: string }> }>("/api/v1/price-lists?limit=100")
      .then((answer) => setLists((answer.items ?? []).map((each) => ({ _id: String(each._id ?? each.id), name: each.name }))), () => setLists([]));
  }, []);

  async function send(kind: "preview" | "apply") {
    const built = bulkBodyOf(draft);
    if ("problem" in built) return toast.error(t(`problems.${built.problem}`));
    setBusy(true);
    try {
      if (kind === "preview") {
        setPreview((await native(api.POST("/api/v1/price-policy/bulk/preview", { body: built.body as never }))) as Preview);
      } else {
        const done = (await native(api.POST("/api/v1/price-policy/bulk/apply", { body: built.body as never }))) as { changed: number; skippedBelowFloor: number };
        toast.success(t("applied", { count: done.changed, skipped: done.skippedBelowFloor }));
        setPreview(null);
      }
    } catch (error) {
      toast.error(describeApiError(error, t("failed")));
    } finally {
      setBusy(false);
    }
  }

  const select = (label: string, value: string, options: Option[], onChange: (next: string) => void, any: string) => (
    <NativeSelect aria-label={label} className="w-52" value={value} onChange={(event) => onChange(event.target.value)}>
      <option value="">{any}</option>
      {options.map((option) => (
        <option key={option._id} value={option._id}>
          {option.name}
        </option>
      ))}
    </NativeSelect>
  );

  return (
    <div className="space-y-5" data-bulk-price-page="">
      <PageHeader title={t("title")} description={t("description")} />
      <div className="flex flex-wrap items-center gap-2">
        {select(t("category"), draft.categoryId, categories, (next) => set("categoryId", next), t("anyCategory"))}
        {select(t("brand"), draft.brandId, brands, (next) => set("brandId", next), t("anyBrand"))}
        {select(t("supplier"), draft.supplierId, suppliers, (next) => set("supplierId", next), t("anySupplier"))}
      </div>
      <div className="flex flex-wrap items-center gap-2">
        <NativeSelect aria-label={t("target")} className="w-44" value={draft.target} onChange={(event) => set("target", event.target.value as Target)}>
          <option value="shelf">{t("targets.shelf")}</option>
          <option value="price_list">{t("targets.price_list")}</option>
        </NativeSelect>
        {draft.target === "price_list" ? select(t("priceList"), draft.priceListId, lists, (next) => set("priceListId", next), t("pickList")) : null}
        <NativeSelect aria-label={t("mode")} className="w-40" value={draft.mode} onChange={(event) => set("mode", event.target.value as Mode)}>
          <option value="percent">{t("modes.percent")}</option>
          <option value="amount">{t("modes.amount")}</option>
          <option value="set">{t("modes.set")}</option>
        </NativeSelect>
        <Input aria-label={t("value")} placeholder={t("value")} inputMode="decimal" className="h-9 w-32" value={draft.value} onChange={(event) => set("value", event.target.value)} />
      </div>
      <div className="flex flex-wrap items-center gap-2">
        <Input aria-label={t("step")} placeholder={t("step")} inputMode="decimal" className="h-9 w-32" value={draft.step} onChange={(event) => set("step", event.target.value)} />
        <NativeSelect aria-label={t("direction")} className="w-36" value={draft.direction} onChange={(event) => set("direction", event.target.value as Direction)}>
          <option value="nearest">{t("directions.nearest")}</option>
          <option value="up">{t("directions.up")}</option>
          <option value="down">{t("directions.down")}</option>
        </NativeSelect>
        <Input aria-label={t("ending")} placeholder={t("ending")} inputMode="decimal" className="h-9 w-32" value={draft.ending} onChange={(event) => set("ending", event.target.value)} />
        <Button type="button" variant={draft.includeVariants ? "secondary" : "ghost"} aria-pressed={draft.includeVariants} onClick={() => set("includeVariants", !draft.includeVariants)}>
          {t("includeVariants")}
        </Button>
        <Button type="button" disabled={busy} onClick={() => void send("preview")} data-bulk-preview="">
          {t("preview")}
        </Button>
      </div>

      {preview ? (
        <div className="space-y-3" data-bulk-result="">
          <p className="text-small">
            {t("summary", { changing: preview.changing, belowFloor: preview.belowFloor })}
            {preview.truncated ? <span className="ms-2 text-status-danger">{t("truncated")}</span> : null}
          </p>
          <div className="overflow-x-auto rounded-lg border border-line">
            <table className="w-full text-small">
              <thead>
                <tr className="text-start text-xs text-ink-3">
                  <th className="px-3 py-2">{t("columns.item")}</th>
                  <th className="px-3 py-2 text-end">{t("columns.before")}</th>
                  <th className="px-3 py-2 text-end">{t("columns.after")}</th>
                  <th className="px-3 py-2 text-end">{t("columns.floor")}</th>
                </tr>
              </thead>
              <tbody>
                {preview.rows.map((row) => (
                  <tr key={`${row.productId}:${row.variantId ?? ""}`} className="border-t border-line" data-below-floor={row.belowFloor ? "" : undefined}>
                    <td className="px-3 py-1">
                      {row.name}
                      {row.sku ? <span className="ms-2 font-mono text-xs text-ink-3">{row.sku}</span> : null}
                    </td>
                    <td className="px-3 py-1 text-end tabular-nums">{String(row.before)}</td>
                    <td className={`px-3 py-1 text-end tabular-nums ${row.belowFloor ? "text-status-danger" : ""}`}>{String(row.after)}</td>
                    <td className="px-3 py-1 text-end tabular-nums">{row.floor === null ? "" : String(row.floor)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          <Button type="button" disabled={busy || preview.truncated || preview.changing === 0} onClick={() => void send("apply")} data-bulk-apply="">
            {t("apply", { count: preview.changing - preview.belowFloor > 0 ? preview.changing - preview.belowFloor : 0 })}
          </Button>
        </div>
      ) : null}
    </div>
  );
}
