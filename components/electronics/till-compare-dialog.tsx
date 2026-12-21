"use client";

import * as React from "react";
import { useTranslations } from "next-intl";
import { Loader2 } from "@/components/icons/i/loader-2";
import { Comparison } from "@/components/electronics/spec-finder-page";
import type { TillExtensionContext } from "@/components/pos/till-extensions";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { toast } from "@/components/ui/toast-notification";
import { useFallbackTranslator } from "@/hooks/use-fallback-translator";
import { describeApiError } from "@/lib/api/client";
import { api, native } from "@/lib/api/native";
import { togglePick, type SpecField, type SpecProduct } from "@/lib/electronics/models-view";
import { blankTillFind, compareIdsOf, facetWord, tillFindBody, toggleFacet, type TillFacet, type TillFindDraft } from "@/lib/electronics/till-devices-view";

/**
 * BT E2 Electronics (D-749): the till's Compare (online, while Settings → Inventory "Specifications" is on). The salesman
 * narrows the phones by RAM (this much or more) and storage (exactly), a typed word and "in stock here"; ticks two to four;
 * "Compare" sets them side by side on the comparable fields (D-770's comparison, the rows that differ marked, "only what
 * differs"); "Add" puts a phone in the sale as a tap on its card does. Nothing is written.
 */
export function TillCompareDialog({ context, onClose }: { context: TillExtensionContext; onClose: () => void }) {
  const tSafe = useFallbackTranslator(useTranslations());
  const [facets, setFacets] = React.useState<TillFacet[]>([]);
  const [draft, setDraft] = React.useState<TillFindDraft>(blankTillFind);
  const [rows, setRows] = React.useState<SpecProduct[] | null>(null);
  const [failed, setFailed] = React.useState(false);
  const [picked, setPicked] = React.useState<string[]>([]);
  const [compared, setCompared] = React.useState<{ fields: SpecField[]; products: SpecProduct[] } | null>(null);
  const [onlyDifferent, setOnlyDifferent] = React.useState(false);
  const [comparing, setComparing] = React.useState(false);

  React.useEffect(() => {
    let live = true;
    native(api.GET("/api/v1/till-devices/facets"))
      .then((answer) => live && setFacets(answer.facets as TillFacet[]))
      .catch(() => live && setFacets([]));
    return () => {
      live = false;
    };
  }, []);

  // The find, a moment after the last change (a typed word waits for the next key).
  React.useEffect(() => {
    if (context.isOffline) return;
    let live = true;
    const timer = setTimeout(() => {
      setFailed(false);
      native(api.POST("/api/v1/till-devices/find", { body: tillFindBody(draft, context.branchId) }))
        .then((answer) => live && setRows(answer.products as unknown as SpecProduct[]))
        .catch(() => {
          if (!live) return;
          setRows([]);
          setFailed(true);
        });
    }, 250);
    return () => {
      live = false;
      clearTimeout(timer);
    };
  }, [context.branchId, context.isOffline, draft]);

  function pick(productId: string) {
    const next = togglePick(picked, productId);
    if (next === false) {
      toast.info(tSafe("electronics.tillCompare.max", "Compare up to four at a time"));
      return;
    }
    setPicked(next);
  }

  async function compare() {
    const ids = compareIdsOf(picked);
    if (!ids) return;
    setComparing(true);
    try {
      const answer = await native(api.GET("/api/v1/specifications/compare", { params: { query: { ids, locationId: context.branchId } } }));
      setCompared(answer as unknown as { fields: SpecField[]; products: SpecProduct[] });
    } catch (error) {
      toast.error(describeApiError(error, tSafe("electronics.tillCompare.failed", "Could not compare these devices")));
    } finally {
      setComparing(false);
    }
  }

  function add(product: SpecProduct) {
    const added = context.addProductById?.(product.productId) ?? false;
    if (added) toast.success(tSafe("electronics.tillCompare.added", "{name} added", { name: product.name }));
    else toast.error(tSafe("electronics.tillCompare.notOnTill", "{name} is not on this till's list", { name: product.name }));
  }

  const ramFacet = facets.find((facet) => facet.key === "ram_gb");
  const storageFacet = facets.find((facet) => facet.key === "storage_gb");
  const chips = (facet: TillFacet | undefined, field: "ramGb" | "storageGb", prefix: string) =>
    facet && facet.values.length > 0 ? (
      <div className="flex flex-wrap items-center gap-1.5" data-till-facet={facet.key}>
        <span className="w-16 shrink-0 text-xs font-medium text-muted-foreground">{facet.label}</span>
        {facet.values.map((value) => {
          const on = draft[field] === value;
          return (
            <Button
              key={value}
              type="button"
              size="sm"
              variant={on ? "default" : "outline"}
              aria-pressed={on}
              onClick={() => setDraft((current) => ({ ...current, [field]: toggleFacet(current[field], value) }))}
              data-till-chip={`${facet.key}:${value}`}
            >
              {prefix}
              {facetWord(value, facet.unit)}
            </Button>
          );
        })}
      </div>
    ) : null;

  return (
    <Dialog open onOpenChange={(open) => (open ? undefined : onClose())}>
      <DialogContent className="max-w-3xl" data-till-compare="">
        <DialogHeader>
          <DialogTitle>{tSafe("electronics.tillCompare.title", "Compare devices")}</DialogTitle>
          <DialogDescription>{tSafe("electronics.tillCompare.description", "Narrow by RAM and storage, tick two to four, then compare them side by side.")}</DialogDescription>
        </DialogHeader>
        {compared ? (
          <div className="max-h-[65vh] space-y-3 overflow-y-auto">
            <Comparison compared={compared} onlyDifferent={onlyDifferent} setOnlyDifferent={setOnlyDifferent} showStock onClose={() => setCompared(null)} />
            <div className="flex flex-wrap gap-2">
              {compared.products.map((product) => (
                <Button key={product.productId} type="button" size="sm" variant="outline" onClick={() => add(product)} data-till-compare-add={product.productId}>
                  {tSafe("electronics.tillCompare.add", "Add {name} to sale", { name: product.name })}
                </Button>
              ))}
            </div>
          </div>
        ) : (
          <div className="space-y-3">
            <div className="space-y-2">
              {chips(ramFacet, "ramGb", "≥ ")}
              {chips(storageFacet, "storageGb", "")}
              <div className="flex flex-wrap items-center gap-3">
                <Input
                  className="max-w-xs"
                  value={draft.q}
                  placeholder={tSafe("electronics.tillCompare.search", "Name, brand or model")}
                  onChange={(event) => setDraft((current) => ({ ...current, q: event.target.value }))}
                  data-till-compare-search=""
                />
                <label className="inline-flex items-center gap-2 text-sm">
                  <input type="checkbox" checked={draft.inStock} onChange={(event) => setDraft((current) => ({ ...current, inStock: event.target.checked }))} data-till-compare-in-stock="" />
                  {tSafe("electronics.tillCompare.inStock", "In stock here")}
                </label>
              </div>
            </div>
            <div className="max-h-[50vh] overflow-y-auto">
              {failed ? (
                <p className="text-sm text-status-danger-ink">{tSafe("electronics.tillCompare.findFailed", "Could not read the devices")}</p>
              ) : rows === null ? (
                <p className="flex items-center gap-2 text-sm text-muted-foreground">
                  <Loader2 className="size-4 animate-spin" aria-hidden />
                  {tSafe("electronics.tillCompare.loading", "Reading the devices…")}
                </p>
              ) : rows.length === 0 ? (
                <p className="text-sm text-muted-foreground">{tSafe("electronics.tillCompare.none", "No device matches")}</p>
              ) : (
                <ul className="divide-y divide-border rounded-lg border">
                  {rows.map((row) => {
                    const here = row.stockHere === null ? null : Number(row.stockHere);
                    const ram = row.values.ram_gb;
                    const storage = row.values.storage_gb;
                    return (
                      <li key={row.productId} className="flex items-center gap-3 px-3 py-2" data-till-compare-row={row.productId}>
                        <input type="checkbox" checked={picked.includes(row.productId)} onChange={() => pick(row.productId)} aria-label={row.name} data-till-compare-pick={row.productId} />
                        <div className="min-w-0 flex-1 space-y-0.5">
                          <div className="truncate font-medium">{row.name}</div>
                          <div className="flex flex-wrap gap-2 text-caption text-muted-foreground">
                            {typeof ram === "number" ? <span>{tSafe("electronics.tillCompare.ram", "RAM {value}", { value: facetWord(ram, "GB") })}</span> : null}
                            {typeof storage === "number" ? <span>{tSafe("electronics.tillCompare.storage", "Storage {value}", { value: facetWord(storage, "GB") })}</span> : null}
                            {here !== null ? (
                              <span className={here > 0 ? "font-semibold text-foreground" : "text-status-danger-ink"}>{tSafe("electronics.tillCompare.here", "{qty} here", { qty: here })}</span>
                            ) : null}
                          </div>
                        </div>
                        <span className="shrink-0 text-sm font-semibold tabular-nums">{context.fp(Number(row.price))}</span>
                        <Button type="button" size="sm" variant="ghost" onClick={() => add(row)} data-till-compare-add={row.productId}>
                          {tSafe("electronics.tillCompare.addShort", "Add to sale")}
                        </Button>
                      </li>
                    );
                  })}
                </ul>
              )}
            </div>
            <div className="flex items-center justify-end gap-2">
              <span className="text-sm text-muted-foreground">{tSafe("electronics.tillCompare.picked", "{count} of 4 picked", { count: picked.length })}</span>
              <Button type="button" disabled={!compareIdsOf(picked) || comparing} onClick={() => void compare()} data-till-compare-go="">
                {comparing ? <Loader2 className="size-4 animate-spin" aria-hidden /> : null}
                {tSafe("electronics.tillCompare.compare", "Compare")}
              </Button>
            </div>
          </div>
        )}
      </DialogContent>
    </Dialog>
  );
}
