"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import { useTranslations } from "next-intl";
import { useWatch, type UseFormReturn } from "react-hook-form";
import { ArrowDown } from "@/components/icons/i/arrow-down";
import { ArrowUp } from "@/components/icons/i/arrow-up";
import { Loader2 } from "@/components/icons/i/loader-2";
import { Search } from "@/components/icons/i/search";
import { Trash2 } from "@/components/icons/i/trash-2";
import { TriangleAlert } from "@/components/icons/i/triangle-alert";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { CurrencyNumberInput } from "@/components/ui/currency-input";
import { FormControl, FormField, FormItem, FormLabel, FormMessage } from "@/components/ui/form";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { NumberInput } from "@/components/ui/number-input";
import { RadioGroup, RadioGroupItem } from "@/components/ui/radio-group";
import { useFallbackTranslator } from "@/hooks/use-fallback-translator";
import { useCurrency } from "@/providers/currency-provider";
import { apiClient } from "@/lib/api/client";
import { quantityStep } from "@/lib/catalog/unit-rules";
import type { ComboItemDetail } from "@/lib/products/combo-store";
import { MAX_COMBO_ITEMS, MAX_COMBO_PART_QTY } from "@/lib/products/combo-validation";
import { comboCostTotal, priceCombo } from "@/lib/sales/combo-pricing";
import { comboFormItem, type ComboFormItem, type ProductFormData } from "@/components/products/product-form/schema";

/**
 * The combo editor's two cards (docs/COMBO_PLAN.md §4.7): what the combo
 * holds, and its price. A combo holds no stock, tax class, loyalty % or
 * variants of its own, so the product form shows these in place of those
 * cards. The figures are worked out with the sale's own maths
 * (lib/sales/combo-pricing.ts); the server checks the same rules on save
 * (lib/products/combo-validation.ts).
 */

/** The combo's figures from its items as the editor holds them. */
export function useComboFigures(form: UseFormReturn<ProductFormData>, items: readonly ComboFormItem[], currencyCode: string) {
  const mode = useWatch({ control: form.control, name: "comboPriceMode" }) ?? "fixed";
  const percentOff = useWatch({ control: form.control, name: "comboPercentOff" });
  const price = useWatch({ control: form.control, name: "price" }) ?? 0;
  return useMemo(() => {
    const parts = items.map((item) => ({ unitPrice: item.price, qtyEach: item.qty }));
    const priced = priceCombo({ mode, price, percentOff: percentOff ?? 0, qty: 1, parts, currency: currencyCode });
    const cost = comboCostTotal(items.map((item) => ({ unitCost: item.cost, qtyEach: item.qty })));
    return {
      mode,
      listTotal: priced.listTotal,
      /** What one combo sells at (a fixed price above the total sells at the total). */
      total: priced.total,
      saving: priced.saving,
      /** A fixed price above the items' total: the save is refused (P5). */
      priceAboveParts: mode === "fixed" && price > priced.listTotal,
      cost,
      units: items.reduce((sum, item) => sum + (item.qty > 0 ? item.qty : 0), 0),
    };
  }, [currencyCode, items, mode, percentOff, price]);
}

/** Finds a product or variant to put in the combo: type a name, a SKU or a barcode. */
function ComboPartPicker({
  taken,
  excludeId,
  onPick,
  disabled,
}: {
  taken: ReadonlySet<string>;
  excludeId?: string;
  onPick: (item: ComboItemDetail) => void;
  disabled?: boolean;
}) {
  const tSafe = useFallbackTranslator(useTranslations());
  const { formatPrice } = useCurrency();
  const [text, setText] = useState("");
  const [results, setResults] = useState<ComboItemDetail[]>([]);
  const [loading, setLoading] = useState(false);
  const [open, setOpen] = useState(false);
  const requestId = useRef(0);
  const keyOf = (item: ComboItemDetail) => `${item.productId}:${item.variantId ?? ""}`;

  useEffect(() => {
    const query = text.trim();
    if (!query) {
      setResults([]);
      setLoading(false);
      return;
    }
    const id = (requestId.current += 1);
    setLoading(true);
    const timer = setTimeout(() => {
      apiClient
        .get<{ items: ComboItemDetail[] }>("/api/products/combo-parts", { query: { search: query, ...(excludeId ? { exclude: excludeId } : {}) } })
        .then((answer) => {
          if (requestId.current === id) setResults(answer.items);
        })
        .catch(() => {
          if (requestId.current === id) setResults([]);
        })
        .finally(() => {
          if (requestId.current === id) setLoading(false);
        });
    }, 220);
    return () => clearTimeout(timer);
  }, [excludeId, text]);

  const pick = (item: ComboItemDetail) => {
    if (taken.has(keyOf(item))) return;
    onPick(item);
    setText("");
    setResults([]);
    setOpen(false);
  };

  return (
    <div className="relative">
      <Search className="pointer-events-none absolute start-3 top-1/2 h-4 w-4 -translate-y-1/2 text-muted-foreground" aria-hidden />
      <Input
        value={text}
        disabled={disabled}
        onChange={(event) => {
          setText(event.target.value);
          setOpen(true);
        }}
        onFocus={() => setOpen(true)}
        onBlur={() => setTimeout(() => setOpen(false), 150)}
        onKeyDown={(event) => {
          if (event.key === "Enter") {
            // A scanner's Enter picks the first match; it never saves the form.
            event.preventDefault();
            const first = results.find((item) => !taken.has(keyOf(item)));
            if (first) pick(first);
          }
          if (event.key === "Escape") setOpen(false);
        }}
        placeholder={tSafe("catalog.combo.searchPlaceholder", "Add an item: name, SKU or barcode")}
        className="ps-9"
        aria-label={tSafe("catalog.combo.addItem", "Add an item")}
      />
      {open && text.trim() ? (
        <div className="absolute z-40 mt-1 max-h-72 w-full overflow-auto rounded-md border bg-popover p-1 shadow-md" role="listbox">
          {loading && results.length === 0 ? (
            <div className="flex items-center gap-2 px-2 py-2 text-sm text-muted-foreground">
              <Loader2 className="h-4 w-4 animate-spin" /> {tSafe("catalog.combo.searching", "Searching…")}
            </div>
          ) : results.length === 0 ? (
            <div className="px-2 py-2 text-sm text-muted-foreground">{tSafe("catalog.combo.noMatch", "No goods or service matches")}</div>
          ) : (
            results.map((item) => {
              const added = taken.has(keyOf(item));
              return (
                <button
                  key={keyOf(item)}
                  type="button"
                  role="option"
                  aria-selected={false}
                  disabled={added}
                  onMouseDown={(event) => event.preventDefault()}
                  onClick={() => pick(item)}
                  className="flex w-full items-center justify-between gap-3 rounded-sm px-2 py-2 text-start text-sm hover:bg-accent hover:text-accent-foreground disabled:cursor-not-allowed disabled:opacity-50"
                >
                  <span className="min-w-0">
                    <span className="block truncate font-medium">{item.name}</span>
                    <span className="block truncate font-mono text-xs text-muted-foreground">{item.sku || "—"}</span>
                  </span>
                  <span className="shrink-0 text-xs text-muted-foreground">
                    {added
                      ? tSafe("catalog.combo.added", "Added")
                      : `${formatPrice(item.price)}${item.unit ? ` / ${item.unit.symbol}` : ""}`}
                  </span>
                </button>
              );
            })
          )}
        </div>
      ) : null}
    </div>
  );
}

/** What the combo holds: each item and how much of it one combo takes. */
export function ComboItemsCard({
  items,
  onChange,
  comboId,
  disabled,
}: {
  items: ComboFormItem[];
  onChange: (items: ComboFormItem[]) => void;
  /** The combo being edited, which cannot hold itself. */
  comboId?: string;
  disabled?: boolean;
}) {
  const tSafe = useFallbackTranslator(useTranslations());
  const { formatPrice } = useCurrency();
  const taken = useMemo(() => new Set(items.map((item) => item.key)), [items]);

  const update = (key: string, qty: number | undefined) =>
    onChange(items.map((item) => (item.key === key ? { ...item, qty: qty ?? 0 } : item)));
  const move = (index: number, by: -1 | 1) => {
    const next = [...items];
    const [moved] = next.splice(index, 1);
    next.splice(index + by, 0, moved!);
    onChange(next);
  };

  return (
    <Card className="gap-2">
      <CardHeader>
        <CardTitle>{tSafe("catalog.combo.itemsTitle", "Items in the combo")}</CardTitle>
      </CardHeader>
      <CardContent className="space-y-3">
        <p className="text-sm text-muted-foreground">
          {tSafe(
            "catalog.combo.itemsHelp",
            "A combo holds no stock of its own: each sale takes its items from the shelf. At least 2 units in all: two items, or 2 or more of one.",
          )}
        </p>
        {items.length < MAX_COMBO_ITEMS ? (
          <ComboPartPicker taken={taken} excludeId={comboId} disabled={disabled} onPick={(item) => onChange([...items, comboFormItem(item)])} />
        ) : null}
        {items.length === 0 ? (
          <div className="rounded-lg border border-dashed bg-muted/40 p-4 text-sm text-muted-foreground">
            {tSafe("catalog.combo.itemsEmpty", "No items yet. Search above to add the first one.")}
          </div>
        ) : (
          <ul className="divide-y rounded-lg border">
            {items.map((item, index) => {
              const decimals = item.unit?.decimals ?? 0;
              return (
                <li key={item.key} className="flex flex-wrap items-center gap-3 p-3 sm:flex-nowrap">
                  <div className="min-w-0 flex-1">
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="truncate text-sm font-medium">{item.name}</span>
                      {item.status !== "active" ? (
                        <Badge variant="outline" className="border-status-warning-line text-status-warning-ink">
                          {item.status === "archived"
                            ? tSafe("catalog.combo.itemArchived", "Archived: the combo cannot be sold")
                            : tSafe("catalog.combo.itemDraft", "Draft: the combo cannot be sold")}
                        </Badge>
                      ) : null}
                    </div>
                    <div className="truncate text-xs text-muted-foreground">
                      {[item.sku, `${formatPrice(item.price)}${item.unit ? ` / ${item.unit.symbol}` : ""}`].filter(Boolean).join(" · ")}
                    </div>
                  </div>
                  <div className="flex items-center gap-2">
                    <NumberInput
                      min={0}
                      max={MAX_COMBO_PART_QTY}
                      step={quantityStep(decimals)}
                      value={item.qty}
                      onValueChange={(value) => update(item.key, value)}
                      disabled={disabled}
                      className="h-8 w-24 text-end tabular-nums"
                      aria-label={tSafe("catalog.combo.qtyOf", "Quantity of {name}", { name: item.name })}
                    />
                    <span className="w-10 text-xs text-muted-foreground">{item.unit?.symbol ?? tSafe("catalog.combo.pieces", "pc")}</span>
                    <span className="w-24 text-end text-sm tabular-nums">{formatPrice(item.price * item.qty)}</span>
                    <div className="flex items-center">
                      <Button
                        type="button"
                        variant="ghost"
                        size="icon"
                        className="h-8 w-8"
                        disabled={disabled || index === 0}
                        onClick={() => move(index, -1)}
                        aria-label={tSafe("catalog.combo.moveUp", "Move up")}
                      >
                        <ArrowUp className="h-4 w-4" />
                      </Button>
                      <Button
                        type="button"
                        variant="ghost"
                        size="icon"
                        className="h-8 w-8"
                        disabled={disabled || index === items.length - 1}
                        onClick={() => move(index, 1)}
                        aria-label={tSafe("catalog.combo.moveDown", "Move down")}
                      >
                        <ArrowDown className="h-4 w-4" />
                      </Button>
                      <Button
                        type="button"
                        variant="ghost"
                        size="icon"
                        className="h-8 w-8 text-destructive hover:text-destructive"
                        disabled={disabled}
                        onClick={() => onChange(items.filter((entry) => entry.key !== item.key))}
                        aria-label={tSafe("catalog.combo.remove", "Remove {name}", { name: item.name })}
                      >
                        <Trash2 className="h-4 w-4" />
                      </Button>
                    </div>
                  </div>
                </li>
              );
            })}
          </ul>
        )}
      </CardContent>
    </Card>
  );
}

/** The combo's price: fixed, or a percent off its items; what it saves the customer, and (with cost rights) what it makes. */
export function ComboPricingCard({
  form,
  items,
  canViewCost,
  pricesIncludeTax,
}: {
  form: UseFormReturn<ProductFormData>;
  items: readonly ComboFormItem[];
  canViewCost: boolean;
  pricesIncludeTax: boolean;
}) {
  const tSafe = useFallbackTranslator(useTranslations());
  const { currency, formatPrice } = useCurrency();
  const figures = useComboFigures(form, items, currency.code);
  const profit = figures.cost !== null ? figures.total - figures.cost : null;
  const margin = profit !== null && figures.total > 0 ? (profit / figures.total) * 100 : null;
  const savingPercent = figures.listTotal > 0 ? (figures.saving / figures.listTotal) * 100 : 0;

  return (
    <Card className="gap-2">
      <CardHeader>
        <CardTitle>{tSafe("catalog.combo.priceTitle", "Combo price")}</CardTitle>
      </CardHeader>
      <CardContent className="space-y-4">
        <FormField
          control={form.control}
          name="comboPriceMode"
          render={({ field }) => (
            <FormItem>
              <FormLabel>{tSafe("catalog.combo.priceMode", "How the price is set")}</FormLabel>
              <RadioGroup value={field.value} onValueChange={field.onChange} className="grid gap-2 sm:grid-cols-2">
                <Label htmlFor="combo-price-fixed" className="flex cursor-pointer items-start gap-2 rounded-md border p-3 font-normal">
                  <RadioGroupItem id="combo-price-fixed" value="fixed" className="mt-0.5" />
                  <span>
                    <span className="block font-medium">{tSafe("catalog.combo.modeFixed", "A fixed price")}</span>
                    <span className="block text-xs text-muted-foreground">
                      {tSafe("catalog.combo.modeFixedHelp", "Stays the same when the items' prices change.")}
                    </span>
                  </span>
                </Label>
                <Label htmlFor="combo-price-percent" className="flex cursor-pointer items-start gap-2 rounded-md border p-3 font-normal">
                  <RadioGroupItem id="combo-price-percent" value="percent_off" className="mt-0.5" />
                  <span>
                    <span className="block font-medium">{tSafe("catalog.combo.modePercent", "A percent off the items")}</span>
                    <span className="block text-xs text-muted-foreground">
                      {tSafe("catalog.combo.modePercentHelp", "Worked out from the items' prices at each sale, so it follows them.")}
                    </span>
                  </span>
                </Label>
              </RadioGroup>
              <FormMessage />
            </FormItem>
          )}
        />

        {figures.mode === "fixed" ? (
          <FormField
            control={form.control}
            name="price"
            render={({ field }) => (
              <FormItem className="max-w-xs">
                <FormLabel required>{tSafe("catalog.combo.fixedPrice", "Price of one combo")}</FormLabel>
                <FormControl>
                  <CurrencyNumberInput
                    currencySymbol={currency.symbol}
                    step="0.01"
                    min={0}
                    placeholder="0.00"
                    name={field.name}
                    ref={field.ref}
                    value={field.value}
                    whenEmpty={0}
                    onValueChange={field.onChange}
                  />
                </FormControl>
                <p className="text-xs text-muted-foreground">
                  {pricesIncludeTax
                    ? tSafe("catalog.productForm.priceIncludesTax", "Prices include tax (Settings → Tax).")
                    : tSafe("catalog.productForm.priceExcludesTax", "Tax is added on top of this price (Settings → Tax).")}
                </p>
                <FormMessage />
              </FormItem>
            )}
          />
        ) : (
          <FormField
            control={form.control}
            name="comboPercentOff"
            render={({ field }) => (
              <FormItem className="max-w-xs">
                <FormLabel required>{tSafe("catalog.combo.percentOff", "Percent off the items' total")}</FormLabel>
                <div className="relative">
                  <FormControl>
                    <NumberInput
                      min={0}
                      max={99.99}
                      step="0.01"
                      placeholder="15"
                      value={field.value}
                      onValueChange={field.onChange}
                      className="pe-8"
                    />
                  </FormControl>
                  <span className="pointer-events-none absolute end-3 top-1/2 -translate-y-1/2 text-sm text-muted-foreground">%</span>
                </div>
                <FormMessage />
              </FormItem>
            )}
          />
        )}

        <div className="grid grid-cols-1 gap-2 text-sm sm:grid-cols-3">
          <div className="rounded-md border px-3 py-2">
            <div className="text-xs text-muted-foreground">{tSafe("catalog.combo.separately", "Bought separately")}</div>
            <div className="font-medium tabular-nums">{formatPrice(figures.listTotal)}</div>
          </div>
          <div className="rounded-md border px-3 py-2">
            <div className="text-xs text-muted-foreground">{tSafe("catalog.combo.comboPrice", "Combo price")}</div>
            <div className="font-medium tabular-nums">{formatPrice(figures.total)}</div>
          </div>
          <div className="rounded-md border px-3 py-2">
            <div className="text-xs text-muted-foreground">{tSafe("catalog.combo.saving", "Customer saves")}</div>
            <div className="font-medium tabular-nums text-status-success-ink">
              {formatPrice(figures.saving)}
              {figures.saving > 0 ? <span className="ms-1 text-xs">({savingPercent.toFixed(0)}%)</span> : null}
            </div>
          </div>
        </div>

        {figures.priceAboveParts ? (
          <div className="flex gap-2 rounded-md border border-destructive/40 bg-destructive/10 px-3 py-2 text-sm text-destructive">
            <TriangleAlert className="mt-0.5 h-4 w-4 shrink-0" />
            <p>
              {tSafe(
                "catalog.combo.priceAboveParts",
                "The price is more than the items bought separately ({total}). A combo never costs the customer more: lower the price.",
                { total: formatPrice(figures.listTotal) },
              )}
            </p>
          </div>
        ) : null}

        {canViewCost ? (
          <div className="flex flex-wrap items-center gap-2 text-sm">
            <div className="rounded-md border px-3 py-1.5">
              <span className="text-muted-foreground">{tSafe("catalog.combo.costTotal", "Items' cost")}</span>{" "}
              <span className="tabular-nums">{figures.cost !== null ? formatPrice(figures.cost) : "--"}</span>
            </div>
            <div className="rounded-md border px-3 py-1.5">
              <span className="text-muted-foreground">{tSafe("catalog.combo.profit", "Profit")}</span>{" "}
              {profit !== null ? (
                <span className={profit >= 0 ? "text-status-success-ink" : "text-status-danger-ink"}>
                  {profit >= 0 ? "+" : "-"}
                  {formatPrice(Math.abs(profit))}
                </span>
              ) : (
                <span className="text-muted-foreground">--</span>
              )}
            </div>
            <div className="rounded-md border px-3 py-1.5">
              <span className="text-muted-foreground">{tSafe("catalog.combo.margin", "Margin")}</span>{" "}
              {margin !== null ? (
                <span className={margin >= 0 ? "text-status-success-ink" : "text-status-danger-ink"}>
                  {margin >= 0 ? "+" : "-"}
                  {Math.abs(margin).toFixed(0)}%
                </span>
              ) : (
                <span className="text-muted-foreground">--</span>
              )}
            </div>
            {figures.cost === null && items.length > 0 ? (
              <p className="w-full text-xs text-muted-foreground">{tSafe("catalog.combo.costUnknown", "An item has no cost recorded, so the profit is unknown.")}</p>
            ) : null}
          </div>
        ) : null}

        {canViewCost && profit !== null && profit < 0 ? (
          <div className="flex gap-2 rounded-md border border-destructive/40 bg-destructive/10 px-3 py-2 text-sm text-destructive">
            <TriangleAlert className="mt-0.5 h-4 w-4 shrink-0" />
            <p>{tSafe("catalog.combo.loss", "Sold at this price, every combo loses {amount}.", { amount: formatPrice(Math.abs(profit)) })}</p>
          </div>
        ) : null}

        <p className="text-xs text-muted-foreground">
          {tSafe(
            "catalog.combo.taxNote",
            "Each item keeps its own tax class and loyalty points: the price is shared across the items in proportion to their prices.",
          )}
        </p>
      </CardContent>
    </Card>
  );
}
