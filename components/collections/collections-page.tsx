"use client";

import { useCallback, useEffect, useState } from "react";
import { useTranslations } from "next-intl";
import { PageHeader } from "@/components/common/page-header";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Skeleton } from "@/components/ui/skeleton";
import { toast } from "@/components/ui/toast-notification";
import { apiClient, describeApiError } from "@/lib/api/client";
import { api, native } from "@/lib/api/native";
import type { Collection } from "@/lib/fashion/fashion-view";

type Draft = {
  id: string | null;
  name: string;
  season: string;
  startsOn: string;
  endsOn: string;
  targetUnits: string;
  targetSales: string;
  note: string;
  status: "active" | "archived";
  products: Array<{ id: string; name: string }>;
};

const blank = (): Draft => ({ id: null, name: "", season: "", startsOn: "", endsOn: "", targetUnits: "", targetSales: "", note: "", status: "active", products: [] });
const draftOf = (collection: Collection): Draft => ({
  id: collection.id,
  name: collection.name,
  season: collection.season ?? "",
  startsOn: collection.startsOn ?? "",
  endsOn: collection.endsOn ?? "",
  targetUnits: collection.targetUnits ?? "",
  targetSales: collection.targetSales ?? "",
  note: collection.note ?? "",
  status: collection.status,
  products: collection.products.map((product) => ({ id: product.id, name: product.name })),
});

/** What the save sends: blanks as none, the products in order. */
export function collectionBodyOf(draft: Draft) {
  return {
    name: draft.name.trim(),
    season: draft.season.trim() || null,
    startsOn: draft.startsOn || null,
    endsOn: draft.endsOn || null,
    targetUnits: draft.targetUnits.trim() || null,
    targetSales: draft.targetSales.trim() || null,
    note: draft.note.trim() || null,
    status: draft.status,
    productIds: draft.products.map((product) => product.id),
  };
}

/**
 * BT T3 Fashion (D-767): Products → Collections, at `/products/collections` (a shared feature: Settings → Inventory
 * "Collections"; a fashion shop starts with it on). A season's or a line's styles with their days and targets;
 * `products.edit` adds and edits, `marketing.promotions` makes a collection-wide offer (a percent off each of its
 * products, an ordinary promotion). Reports → Collection performance reads them.
 */
export function CollectionsPage({ canEdit, canOffer }: { canEdit: boolean; canOffer: boolean }) {
  const t = useTranslations("collections");
  const [shown, setShown] = useState<"active" | "archived">("active");
  const [items, setItems] = useState<Collection[] | null>(null);
  const [draft, setDraft] = useState<Draft | null>(null);
  const [offerFor, setOfferFor] = useState<Collection | null>(null);

  const load = useCallback(async () => {
    try {
      setItems((await native(api.GET("/api/v1/collections", { params: { query: { status: shown } } }))).items);
    } catch (error) {
      setItems([]);
      toast.error(describeApiError(error, t("loadFailed")));
    }
  }, [shown, t]);
  useEffect(() => void load(), [load]);

  return (
    <div className="mx-auto w-full max-w-[1100px] space-y-6 px-4 py-6 sm:px-6" data-testid="collections">
      <PageHeader title={t("title")} count={items?.length} description={t("description")} primary={canEdit && !draft ? <Button onClick={() => setDraft(blank())}>{t("add")}</Button> : undefined} />
      {draft ? (
        <CollectionEditor
          draft={draft}
          onChange={setDraft}
          onDone={async () => {
            setDraft(null);
            await load();
          }}
        />
      ) : null}
      {offerFor ? <OfferForm collection={offerFor} onDone={() => setOfferFor(null)} /> : null}
      <div className="inline-flex rounded-md border border-line p-0.5" role="group" aria-label={t("show")}>
        {(["active", "archived"] as const).map((each) => (
          <Button key={each} type="button" size="sm" variant={shown === each ? "secondary" : "ghost"} aria-pressed={shown === each} onClick={() => setShown(each)}>
            {t(each)}
          </Button>
        ))}
      </div>
      {items === null ? (
        <Skeleton className="h-24 w-full" />
      ) : items.length === 0 ? (
        <p className="text-small text-ink-3">{shown === "active" ? t("empty") : t("noneArchived")}</p>
      ) : (
        <ul className="divide-y divide-line rounded-lg border border-line">
          {items.map((collection) => (
            <li key={collection.id} className="flex flex-wrap items-center gap-3 px-4 py-3 text-small" data-collection={collection.name}>
              <div className="min-w-0 flex-1">
                <div className="font-medium">
                  {collection.name}
                  {collection.season ? <span className="ms-2 text-ink-3">{collection.season}</span> : null}
                </div>
                <div className="text-xs text-ink-3">
                  {[collection.startsOn && collection.endsOn ? `${collection.startsOn} → ${collection.endsOn}` : collection.startsOn ?? "", t("styles", { count: collection.products.length })].filter(Boolean).join(" · ")}
                </div>
              </div>
              {canOffer && collection.status === "active" && collection.products.length > 0 ? (
                <Button type="button" size="sm" variant="ghost" onClick={() => setOfferFor(collection)}>
                  {t("offer.open")}
                </Button>
              ) : null}
              {canEdit ? (
                <Button type="button" size="sm" variant="outline" onClick={() => setDraft(draftOf(collection))}>
                  {t("edit")}
                </Button>
              ) : null}
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

function CollectionEditor({ draft, onChange, onDone }: { draft: Draft; onChange: (draft: Draft) => void; onDone: () => Promise<void> }) {
  const t = useTranslations("collections");
  const [busy, setBusy] = useState(false);
  const [errors, setErrors] = useState<Record<string, string[]>>({});
  const [term, setTerm] = useState("");
  const [found, setFound] = useState<Array<{ _id: string; name: string }>>([]);
  const set = (patch: Partial<Draft>) => onChange({ ...draft, ...patch });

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

  async function save(status = draft.status) {
    setBusy(true);
    setErrors({});
    try {
      const body = collectionBodyOf({ ...draft, status });
      if (draft.id) await native(api.PUT("/api/v1/collections/{id}", { params: { path: { id: draft.id } }, body }));
      else await native(api.POST("/api/v1/collections", { body }));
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
  const field = (key: keyof Draft, label: string, props: Record<string, unknown> = {}) => (
    <label className="space-y-1 text-xs">
      <span className="text-muted-foreground">{label}</span>
      <Input aria-label={label} value={String(draft[key] ?? "")} onChange={(event) => set({ [key]: event.target.value } as Partial<Draft>)} {...props} />
      {errors[key] ? <span className="text-destructive">{errors[key]![0]}</span> : null}
    </label>
  );

  return (
    <section className="space-y-4 rounded-lg border border-line p-4" data-collection-editor="">
      <div className="grid gap-3 sm:grid-cols-2">
        {field("name", t("fields.name"), { maxLength: 120, placeholder: t("namePlaceholder") })}
        {field("season", t("fields.season"), { maxLength: 60, placeholder: t("seasonPlaceholder") })}
        {field("startsOn", t("fields.startsOn"), { type: "date" })}
        {field("endsOn", t("fields.endsOn"), { type: "date" })}
        {field("targetUnits", t("fields.targetUnits"), { inputMode: "numeric" })}
        {field("targetSales", t("fields.targetSales"), { inputMode: "decimal" })}
      </div>
      {field("note", t("fields.note"), { maxLength: 500 })}
      <div className="space-y-1 text-xs">
        <span className="text-muted-foreground">{t("fields.products")}</span>
        <ol className="flex flex-wrap gap-1.5">
          {draft.products.map((product) => (
            <li key={product.id} className="inline-flex items-center gap-1 rounded-md bg-muted px-2 py-0.5 text-sm">
              {product.name}
              <button type="button" aria-label={t("removeProduct", { name: product.name })} onClick={() => set({ products: draft.products.filter((entry) => entry.id !== product.id) })}>
                ×
              </button>
            </li>
          ))}
        </ol>
        <Input aria-label={t("findProduct")} className="h-9 max-w-[320px]" placeholder={t("findProduct")} value={term} onChange={(event) => setTerm(event.target.value)} />
        {found.length ? (
          <ul className="max-w-[320px] rounded-md border border-line">
            {found
              .filter((product) => !draft.products.some((entry) => entry.id === product._id))
              .map((product) => (
                <li key={product._id}>
                  <button
                    type="button"
                    className="w-full px-2 py-1 text-start text-sm hover:bg-muted"
                    onClick={() => {
                      set({ products: [...draft.products, { id: product._id, name: product.name }] });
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
      <div className="flex flex-wrap gap-2">
        <Button type="button" disabled={busy} onClick={() => void save()} data-save-collection="">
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

function OfferForm({ collection, onDone }: { collection: Collection; onDone: () => void }) {
  const t = useTranslations("collections.offer");
  const [percent, setPercent] = useState("10");
  const [busy, setBusy] = useState(false);
  async function make() {
    setBusy(true);
    try {
      const made = await native(api.POST("/api/v1/collections/{id}/offer", { params: { path: { id: collection.id } }, body: { percentOff: percent.trim() } }));
      toast.success(t("made", { name: made.name, count: made.products }));
      onDone();
    } catch (error) {
      toast.error(describeApiError(error, t("failed")));
    } finally {
      setBusy(false);
    }
  }
  return (
    <section className="flex flex-wrap items-end gap-3 rounded-lg border border-line p-4" data-collection-offer="">
      <div className="min-w-0 flex-1 text-sm">
        <div className="font-medium">{t("title", { name: collection.name })}</div>
        <div className="text-xs text-ink-3">{t("hint")}</div>
      </div>
      <label className="space-y-1 text-xs">
        <span className="text-muted-foreground">{t("percent")}</span>
        <Input aria-label={t("percent")} className="h-9 w-24" inputMode="decimal" value={percent} onChange={(event) => setPercent(event.target.value)} />
      </label>
      <Button type="button" disabled={busy || !(Number(percent) > 0 && Number(percent) <= 100)} onClick={() => void make()}>
        {t("make")}
      </Button>
      <Button type="button" variant="ghost" disabled={busy} onClick={onDone}>
        {t("cancel")}
      </Button>
    </section>
  );
}
