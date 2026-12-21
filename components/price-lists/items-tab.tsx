"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useLocale } from "next-intl";
import { Layers } from "@/components/icons/i/layers";
import { Search } from "@/components/icons/i/search";
import { EmptyState } from "@/components/common/empty-state";
import { Button, PlainButton } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { useConfirmation } from "@/components/ui/confirmation-dialog";
import { CurrencyNumberInput } from "@/components/ui/currency-input";
import { Input } from "@/components/ui/input";
import { Skeleton } from "@/components/ui/skeleton";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { toast } from "@/components/ui/toast-notification";
import { describeApiError } from "@/lib/api/client";
import { ErrorBlock } from "./pl-blocks";
import { decimalsOf, money, num, pl, query, symbolOf, type ItemView, type Page, type PriceListDetail, type Tier } from "./pl-api";
import { usePlText } from "./pl-text";
import { TiersSheet } from "./tiers-sheet";

const keyOf = (item: Pick<ItemView, "productId" | "variantId">) => `${item.productId}:${item.variantId ?? ""}`;
const refOf = (item: Pick<ItemView, "productId" | "variantId">) => ({ productId: item.productId, variantId: item.variantId });

/** "−10%": how far a price is from the base (Ink 2: neither good nor bad). */
function versus(price: number, base: number): string {
  if (!(base > 0)) return "";
  const percent = ((price - base) / base) * 100;
  const rounded = Math.round(percent * 10) / 10;
  if (rounded === 0) return "0%";
  return `${rounded > 0 ? "+" : "−"}${Math.abs(rounded)}%`;
}

/**
 * CG3 W3-T12 (COM-PL3 Items tab): the list's own prices by product, a rule line on top, inline list prices that save on
 * blur or Enter (a refusal snaps the cell back and toasts), quantity tiers in a sheet, and a glass bulk bar.
 * Enter moves down, Shift+Enter up, Esc restores the cell; "/" focuses search.
 */
export function ItemsTab({ list, canManage, reloadKey, onChangeRule, onAdd, onChanged }: { list: PriceListDetail; canManage: boolean; reloadKey: number; onChangeRule: () => void; onAdd: () => void; onChanged: () => void }) {
  const pt = usePlText();
  const locale = useLocale();
  const { confirm } = useConfirmation();
  const [search, setSearch] = useState("");
  const [term, setTerm] = useState("");
  const [hasTiers, setHasTiers] = useState(false);
  const [rows, setRows] = useState<ItemView[]>([]);
  const [cursor, setCursor] = useState<string | null>(null);
  const [state, setState] = useState<"loading" | "ready" | "error">("loading");
  const [message, setMessage] = useState<string | undefined>();
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [tiersFor, setTiersFor] = useState<ItemView | null>(null);
  const [bulkValue, setBulkValue] = useState("");
  const searchRef = useRef<HTMLInputElement>(null);
  const decimals = decimalsOf(list.currency);
  const base = `/api/v1/price-lists/${list.id}/items`;

  useEffect(() => {
    const timer = setTimeout(() => setTerm(search.trim()), 250);
    return () => clearTimeout(timer);
  }, [search]);

  const load = useCallback(
    async (after: string | null) => {
      setState((current) => (after ? current : "loading"));
      try {
        const page = await pl<Page<ItemView>>(`${base}${query({ search: term, hasTiers: hasTiers ? "true" : undefined, limit: 100, cursor: after })}`);
        setRows((current) => (after ? [...current, ...page.items] : page.items));
        setCursor(page.nextCursor);
        setState("ready");
      } catch (error) {
        setMessage(describeApiError(error, ""));
        setState("error");
      }
    },
    [base, term, hasTiers],
  );
  useEffect(() => {
    setSelected(new Set());
    void load(null);
  }, [load, reloadKey]);

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      const target = event.target as HTMLElement | null;
      if (event.key === "/" && target && !["INPUT", "TEXTAREA", "SELECT"].includes(target.tagName)) {
        event.preventDefault();
        searchRef.current?.focus();
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);

  const saveTiers = async (item: ItemView, tiers: Tier[]) => {
    try {
      await pl(base, { method: "PUT", body: { items: [{ productId: item.productId, variantId: item.variantId, tiers }] } });
    } catch (error) {
      throw new Error(describeApiError(error, pt("common.saveFailed", "This was not saved.")));
    }
    await load(null);
    onChanged();
  };

  /** One cell: the first tier's price replaced, the other tiers as they were. */
  const savePrice = async (item: ItemView, price: number): Promise<boolean> => {
    const [first, ...rest] = item.tiers;
    const tiers: Tier[] = [{ minQty: first?.minQty ?? "1", price: price.toFixed(decimals), percentOff: null }, ...rest];
    try {
      await pl(base, { method: "PUT", body: { items: [{ productId: item.productId, variantId: item.variantId, tiers }] } });
      setRows((current) => current.map((row) => (keyOf(row) === keyOf(item) ? { ...row, listPrice: price.toFixed(decimals), tiers } : row)));
      return true;
    } catch (error) {
      toast.error(describeApiError(error, pt("common.saveFailed", "This was not saved.")));
      return false;
    }
  };

  const picked = rows.filter((row) => selected.has(keyOf(row)));
  const bulk = async (mode: "set" | "adjust") => {
    const value = Number(bulkValue);
    if (!Number.isFinite(value) || bulkValue === "" || picked.length === 0) return;
    try {
      await pl(`${base}/bulk`, { method: "POST", body: { items: picked.map(refOf), mode, value } });
      setBulkValue("");
      setSelected(new Set());
      await load(null);
      onChanged();
    } catch (error) {
      toast.error(describeApiError(error, pt("common.saveFailed", "This was not saved.")));
    }
  };
  const removePicked = async (items: ItemView[]) => {
    const ok = await confirm({
      title: pt("items.removeTitle", "Remove {n} products from {list}?", { n: items.length, list: list.name }),
      description: pt("items.removeBody", "They go back to the list's rule."),
      confirmText: pt("items.remove", "Remove from list"),
      cancelText: pt("common.cancel", "Cancel"),
      variant: "destructive",
    });
    if (!ok) return;
    try {
      await pl(`${base}/remove`, { method: "POST", body: { items: items.map(refOf) } });
      setSelected(new Set());
      await load(null);
      onChanged();
    } catch (error) {
      toast.error(describeApiError(error, pt("common.saveFailed", "This was not saved.")));
    }
  };

  const exportCsv = () => {
    const lines = [["Product", "SKU", "Min quantity", "Price"], ...rows.flatMap((row) => row.tiers.map((tier) => [row.productName + (row.variantName ? ` (${row.variantName})` : ""), row.sku ?? "", tier.minQty, tier.price ?? ""]))];
    const text = lines.map((line) => line.map((cell) => `"${String(cell).replaceAll('"', '""')}"`).join(",")).join("\r\n");
    const url = URL.createObjectURL(new Blob([text], { type: "text/csv;charset=utf-8" }));
    const link = document.createElement("a");
    link.href = url;
    link.download = `${list.name}.csv`;
    link.click();
    URL.revokeObjectURL(url);
  };
  // The ⋯ menu lives in the record header; it asks for the export through this event.
  useEffect(() => {
    const handler = () => exportCsv();
    window.addEventListener("price-list:export", handler);
    return () => window.removeEventListener("price-list:export", handler);
  });

  const move = (from: HTMLElement, direction: 1 | -1) => {
    const cells = Array.from(document.querySelectorAll<HTMLInputElement>("[data-price-cell]"));
    cells[cells.indexOf(from as HTMLInputElement) + direction]?.focus();
  };

  const ruleLine = useMemo(() => {
    if (!list.rulePercentOff || num(list.rulePercentOff) <= 0) return pt("items.noRule", "Products not listed below use their base price.");
    const rounding = list.roundTo ? pt("items.roundTo", ", round to {step}", { step: list.roundTo }) : "";
    return `${pt("items.notListed", "Products not listed below")}: ${pt("lists.baseMinusWord", "Base price")} −${num(list.rulePercentOff)}%${rounding}`;
  }, [list.rulePercentOff, list.roundTo, pt]);

  const allPicked = rows.length > 0 && picked.length === rows.length;
  const noRows = state === "ready" && rows.length === 0;
  const hasRule = num(list.rulePercentOff) > 0;

  return (
    <div className="flex flex-col gap-4">
      <div className="flex flex-wrap items-center justify-between gap-3 rounded-card border border-border bg-card px-4 py-3">
        <span className="text-body text-ink-2">{ruleLine}</span>
        {canManage ? (
          <Button variant="quiet" size="sm" onClick={onChangeRule}>
            {pt("items.changeRule", "Change")}
          </Button>
        ) : null}
      </div>
      <div className="flex flex-wrap items-center gap-3">
        <div className="relative w-full max-w-xs">
          <Search aria-hidden className="pointer-events-none absolute start-3 top-1/2 size-4 -translate-y-1/2 text-ink-3" />
          <Input ref={searchRef} className="ps-9" type="search" value={search} onChange={(event) => setSearch(event.target.value)} placeholder={pt("items.search", "Search products")} aria-label={pt("items.search", "Search products")} />
        </div>
        <Button variant={hasTiers ? "primary" : "secondary"} size="sm" aria-pressed={hasTiers} onClick={() => setHasTiers((value) => !value)}>
          {pt("items.hasTiers", "Has tiers")}
        </Button>
      </div>

      {state === "loading" ? (
        <div className="flex flex-col gap-2 rounded-card border border-border bg-card p-4" aria-busy="true">
          {Array.from({ length: 6 }, (_, index) => (
            <Skeleton key={index} className="h-11 w-full" />
          ))}
        </div>
      ) : null}
      {state === "error" ? <ErrorBlock message={message} onRetry={() => void load(null)} title={pt("items.loadFailed", "Could not load the prices")} /> : null}
      {noRows ? (
        term || hasTiers ? (
          <EmptyState kind="filtered" icon={<Layers aria-hidden />} title={pt("items.noMatch", "No products match")} primary={<Button variant="secondary" onClick={() => { setSearch(""); setHasTiers(false); }}>{pt("common.clearFilters", "Clear filters")}</Button>} />
        ) : hasRule ? (
          <EmptyState
            kind="empty"
            icon={<Layers aria-hidden />}
            title={pt("items.ruleOnly", "Every product uses the rule: Base −{percent}%", { percent: num(list.rulePercentOff) })}
            primary={canManage ? <Button variant="secondary" onClick={onAdd}>{pt("items.addPrice", "Add a product price")}</Button> : undefined}
          />
        ) : (
          <EmptyState kind="empty" icon={<Layers aria-hidden />} title={pt("items.emptyTitle", "No prices on this list yet")} description={pt("items.emptyBody", "Add products to give them a price here.")} primary={canManage ? <Button onClick={onAdd}>{pt("items.add", "Add products")}</Button> : undefined} />
        )
      ) : null}

      {rows.length > 0 ? (
        <div className="overflow-hidden rounded-card border border-border bg-card shadow-card">
          <Table>
            <TableHeader>
              <TableRow>
                {canManage ? (
                  <TableHead className="w-10">
                    <Checkbox checked={allPicked} aria-label={pt("items.selectAll", "Select all")} onCheckedChange={(checked) => setSelected(checked ? new Set(rows.map(keyOf)) : new Set())} />
                  </TableHead>
                ) : null}
                <TableHead>{pt("items.col.product", "Product")}</TableHead>
                <TableHead className="hidden text-end sm:table-cell">{pt("items.col.base", "Base price")}</TableHead>
                <TableHead className="text-end">{pt("items.col.list", "List price")}</TableHead>
                <TableHead className="hidden text-end md:table-cell">{pt("items.col.vs", "vs base")}</TableHead>
                <TableHead>{pt("items.col.tiers", "Tiers")}</TableHead>
                <TableHead className="w-10">
                  <span className="sr-only">{pt("common.more", "More actions")}</span>
                </TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {rows.map((row) => (
                <TableRow key={keyOf(row)} className="h-11" data-testid="price-list-item">
                  {canManage ? (
                    <TableCell>
                      <Checkbox
                        checked={selected.has(keyOf(row))}
                        aria-label={row.productName}
                        onCheckedChange={(checked) =>
                          setSelected((current) => {
                            const next = new Set(current);
                            if (checked) next.add(keyOf(row));
                            else next.delete(keyOf(row));
                            return next;
                          })
                        }
                      />
                    </TableCell>
                  ) : null}
                  <TableCell>
                    <div className="font-medium text-ink">{row.productName}</div>
                    <div className="text-caption text-ink-3">{[row.variantName, row.sku].filter(Boolean).join(" · ")}</div>
                  </TableCell>
                  <TableCell className="hidden text-end tabular-nums text-ink-3 sm:table-cell">{money(row.basePrice, list.currency, locale)}</TableCell>
                  <TableCell className="text-end">
                    {canManage ? <PriceCell item={row} currency={list.currency} decimals={decimals} onSave={savePrice} onMove={move} /> : <span className="tabular-nums">{money(row.listPrice, list.currency, locale)}</span>}
                  </TableCell>
                  <TableCell className="hidden text-end text-small tabular-nums text-ink-2 md:table-cell">{versus(num(row.listPrice), num(row.basePrice))}</TableCell>
                  <TableCell>
                    <PlainButton type="button" className="text-small text-action-ink hover:underline" onClick={() => setTiersFor(row)}>
                      {row.tiers.length > 1 ? pt("items.nTiers", "{n} tiers", { n: row.tiers.length }) : canManage ? pt("items.addTiers", "+ Tiers") : "—"}
                    </PlainButton>
                  </TableCell>
                  <TableCell>
                    {canManage ? (
                      <Button variant="quiet" size="sm" onClick={() => void removePicked([row])}>
                        {pt("items.removeShort", "Remove")}
                      </Button>
                    ) : null}
                  </TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
          {cursor ? (
            <div className="border-t border-border p-3 text-center">
              <Button variant="secondary" size="sm" onClick={() => void load(cursor)}>
                {pt("common.loadMore", "Load more")}
              </Button>
            </div>
          ) : null}
        </div>
      ) : null}

      {picked.length > 0 ? (
        <div role="region" aria-label={pt("items.bulk", "Selected products")} className="sticky bottom-4 z-20 flex flex-wrap items-center gap-3 rounded-card border border-border bg-card/90 px-4 py-3 shadow-e3 backdrop-blur">
          <span className="text-body font-medium">{pt("items.selected", "{n} selected", { n: picked.length })}</span>
          <Input className="w-28" inputMode="decimal" aria-label={pt("items.bulkValue", "Value")} placeholder={pt("items.bulkValue", "Value")} value={bulkValue} onChange={(event) => setBulkValue(event.target.value.replace(/[^0-9.-]/g, ""))} />
          <Button variant="secondary" size="sm" disabled={bulkValue === ""} onClick={() => void bulk("set")}>
            {pt("items.setPrice", "Set price")}
          </Button>
          <Button variant="secondary" size="sm" disabled={bulkValue === ""} onClick={() => void bulk("adjust")}>
            {pt("items.adjust", "Adjust by %")}
          </Button>
          <Button variant="quiet" size="sm" onClick={() => void removePicked(picked)}>
            {pt("items.removeShort", "Remove")}
          </Button>
        </div>
      ) : null}

      {tiersFor ? (
        <TiersSheet
          open
          onOpenChange={(open) => !open && setTiersFor(null)}
          productName={tiersFor.productName}
          basePrice={tiersFor.basePrice}
          listName={list.name}
          currency={list.currency}
          tiers={tiersFor.tiers}
          readOnly={!canManage}
          onSave={(tiers) => saveTiers(tiersFor, tiers)}
        />
      ) : null}
    </div>
  );
}

/** A list price that saves on blur or Enter; Esc restores it; a refusal snaps it back. */
function PriceCell({ item, currency, decimals, onSave, onMove }: { item: ItemView; currency: string; decimals: number; onSave: (item: ItemView, price: number) => Promise<boolean>; onMove: (from: HTMLElement, direction: 1 | -1) => void }) {
  const [value, setValue] = useState<number | undefined>(num(item.listPrice));
  const [busy, setBusy] = useState(false);
  const saved = num(item.listPrice);
  useEffect(() => setValue(num(item.listPrice)), [item.listPrice]);
  const commit = async () => {
    if (value === undefined || Math.abs(value - saved) < 10 ** -decimals / 2) return;
    setBusy(true);
    const ok = await onSave(item, value);
    setBusy(false);
    if (!ok) setValue(saved);
  };
  return (
    <CurrencyNumberInput
      data-price-cell=""
      className="ms-auto h-10 w-32 text-end tabular-nums"
      currencySymbol={symbolOf(currency)}
      value={value}
      min={0}
      disabled={busy}
      aria-label={item.productName}
      onValueChange={setValue}
      onBlur={() => void commit()}
      onKeyDown={(event) => {
        if (event.key === "Enter") {
          event.preventDefault();
          const target = event.currentTarget;
          void commit().then(() => onMove(target, event.shiftKey ? -1 : 1));
        } else if (event.key === "Escape") {
          setValue(saved);
        }
      }}
    />
  );
}
