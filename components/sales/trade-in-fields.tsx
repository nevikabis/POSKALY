"use client";

import * as React from "react";
import { useTranslations } from "next-intl";
import { Loader2 } from "@/components/icons/i/loader-2";
import { Search } from "@/components/icons/i/search";
import { X } from "@/components/icons/i/x";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { NativeSelect } from "@/components/ui/native-select";
import { useFallbackTranslator } from "@/hooks/use-fallback-translator";
import { isValidImei } from "@/lib/inventory/imei";
import { normalizeSerial } from "@/lib/inventory/serial-rules";
import type { POSProduct } from "@/lib/pos/pos-types";

/**
 * posify-cloud (CG-44, D-497): what a `trade_in` tender names: the catalogue
 * item the customer brings in (a business keeps second-hand goods as their own
 * product or variant, so the used unit's cost never averages into the new
 * ones'), its serial number when it has one, and its condition. Shared by the
 * till's payment dialog (its tender slot) and the back office's sale; each
 * hands its own product search. The value is the tender's amount, typed
 * beside it; the server checks the item, the permission and the cap.
 */

export const TRADE_IN_CONDITIONS = ["as_new", "good", "fair", "poor"] as const;
export type TradeInConditionValue = (typeof TRADE_IN_CONDITIONS)[number];

export interface TradeInItemDraft {
  productId: string;
  variantId: string | null;
  name: string;
  serial: string;
  serial2?: string;
  trackSerials?: boolean;
  imeiSlots?: 1 | 2;
  grade?: "A" | "B" | "C";
  batteryHealth?: number;
  condition: TradeInConditionValue;
  note: string;
}

export function tradeInIdentityValid(item: TradeInItemDraft) {
  if (!item.trackSerials && !item.imeiSlots) return true;
  if (!normalizeSerial(item.serial)) return false;
  if (!item.imeiSlots) return true;
  return isValidImei(item.serial) && (item.imeiSlots !== 2 || (
    isValidImei(item.serial2) && normalizeSerial(item.serial) !== normalizeSerial(item.serial2)
  ));
}

/** The tender's `meta` for a chosen item; null while none is chosen. */
export function tradeInMeta(item: TradeInItemDraft | null): Record<string, unknown> | null {
  if (!item) return null;
  return {
    tradeIn: {
      productId: item.productId,
      variantId: item.variantId,
      condition: item.condition,
      ...(item.serial.trim() ? { serial: item.serial.trim() } : {}),
      ...(item.serial2?.trim() ? { serial2: item.serial2.trim() } : {}),
      ...(item.grade ? { grade: item.grade, batteryHealth: item.batteryHealth } : {}),
      ...(item.note.trim() ? { note: item.note.trim() } : {}),
    },
  };
}

export function useTradeInConditionLabel() {
  const tSafe = useFallbackTranslator(useTranslations());
  return React.useCallback(
    (condition: TradeInConditionValue) =>
      ({
        as_new: tSafe("reports.values.condition_as_new", "As new"),
        good: tSafe("reports.values.condition_good", "Good"),
        fair: tSafe("reports.values.condition_fair", "Fair"),
        poor: tSafe("reports.values.condition_poor", "Poor"),
      })[condition],
    [tSafe],
  );
}

export function TradeInFields({
  value,
  onChange,
  search,
  idPrefix,
}: {
  value: TradeInItemDraft | null;
  onChange: (item: TradeInItemDraft | null) => void;
  /** The products a query finds (the till's catalogue, the branch's sellable items). */
  search: (query: string, signal: AbortSignal) => Promise<POSProduct[]>;
  idPrefix: string;
}) {
  const tSafe = useFallbackTranslator(useTranslations());
  const conditionLabel = useTradeInConditionLabel();
  const [query, setQuery] = React.useState("");
  const [results, setResults] = React.useState<POSProduct[]>([]);
  const [searching, setSearching] = React.useState(false);

  React.useEffect(() => {
    if (value || query.trim().length < 2) {
      setResults([]);
      return;
    }
    const controller = new AbortController();
    const timer = window.setTimeout(() => {
      setSearching(true);
      search(query.trim(), controller.signal)
        .then((found) => {
          if (!controller.signal.aborted) setResults(found.filter((product) => product.kind === "stock").slice(0, 8));
        })
        .catch(() => undefined)
        .finally(() => {
          if (!controller.signal.aborted) setSearching(false);
        });
    }, 300);
    return () => {
      controller.abort();
      window.clearTimeout(timer);
    };
  }, [query, search, value]);

  const choose = (product: POSProduct, variant: { _id: string; name: string } | null) => {
    onChange({ productId: product._id, variantId: variant?._id ?? null, name: variant ? `${product.name} / ${variant.name}` : product.name, serial: "", trackSerials: product.trackSerials, imeiSlots: product.imeiSlots, condition: "good", note: "" });
    setQuery("");
    setResults([]);
  };

  if (!value) {
    return (
      <div className="space-y-2" data-testid="trade-in-fields">
        <label className="block text-caption font-medium uppercase tracking-wide text-ink-3" htmlFor={`${idPrefix}-search`}>
          {tSafe("sales.tradeIn.item", "Item traded in")}
        </label>
        <div className="relative">
          <Search className="absolute start-3 top-1/2 h-4 w-4 -translate-y-1/2 text-ink-3" />
          <Input
            id={`${idPrefix}-search`}
            className="ps-9"
            value={query}
            placeholder={tSafe("sales.tradeIn.searchPlaceholder", "Search the catalogue: name, SKU or barcode")}
            onChange={(event) => setQuery(event.target.value)}
          />
          {searching ? <Loader2 className="absolute end-3 top-1/2 h-4 w-4 -translate-y-1/2 animate-spin text-ink-3" /> : null}
        </div>
        {results.length > 0 ? (
          <ul className="max-h-48 divide-y overflow-y-auto rounded-control border border-border text-small" data-testid="trade-in-results">
            {results.flatMap((product) =>
              (product.variants.length > 0 ? product.variants.map((variant) => ({ product, variant: { _id: variant._id, name: variant.name } })) : [{ product, variant: null }]).map(({ product: item, variant }) => (
                <li key={`${item._id}-${variant?._id ?? ""}`}>
                  <button type="button" className="w-full px-3 py-2 text-start hover:bg-muted" onClick={() => choose(item, variant)}>
                    {variant ? `${item.name} / ${variant.name}` : item.name}
                    {item.sku ? <span className="ms-2 text-caption text-ink-3">{item.sku}</span> : null}
                  </button>
                </li>
              )),
            )}
          </ul>
        ) : null}
        <p className="text-caption text-ink-3">{tSafe("sales.tradeIn.hint", "Choose the catalogue item it goes into stock as (keep used goods as their own item). Its value is the amount below.")}</p>
      </div>
    );
  }

  return (
    <div className="space-y-2" data-testid="trade-in-fields">
      <div className="flex items-center justify-between gap-2 rounded-control border border-border px-3 py-2 text-small">
        <span className="font-medium" data-testid="trade-in-chosen">
          {value.name}
        </span>
        <Button type="button" variant="ghost" size="icon" className="h-7 w-7" aria-label={tSafe("sales.tradeIn.change", "Choose another item")} onClick={() => onChange(null)}>
          <X className="h-4 w-4" />
        </Button>
      </div>
      <div className="grid gap-2 sm:grid-cols-2">
        {value.trackSerials || value.imeiSlots ? (
          <>
            <Input
              aria-label={value.imeiSlots ? "IMEI 1" : tSafe("electronics.serials.identifier", "Serial / IMEI")}
              placeholder={value.imeiSlots ? "IMEI 1" : tSafe("electronics.serials.identifier", "Serial / IMEI")}
              required value={value.serial} maxLength={80}
              onChange={(event) => onChange({ ...value, serial: event.target.value })}
            />
            {value.imeiSlots === 2 ? <Input aria-label="IMEI 2" placeholder="IMEI 2" required value={value.serial2 ?? ""} maxLength={80}
              onChange={(event) => onChange({ ...value, serial2: event.target.value })} /> : null}
            <NativeSelect value={value.grade ?? ""} aria-label={tSafe("electronics.grade.label", "Grade")}
              onChange={(event) => onChange({ ...value, grade: (event.target.value || undefined) as TradeInItemDraft["grade"] })}>
              <option value="">{tSafe("electronics.tradeIn.chooseGrade", "Choose grade (optional)")}</option>
              {(["A", "B", "C"] as const).map((grade) => <option key={grade} value={grade}>{grade}</option>)}
            </NativeSelect>
            {value.grade ? <Input type="number" min={0} max={100} step={1} value={value.batteryHealth ?? ""}
              aria-label={tSafe("electronics.tradeIn.batteryHealth", "Battery health (%)")}
              placeholder={tSafe("electronics.tradeIn.batteryHealth", "Battery health (%)")}
              onChange={(event) => onChange({ ...value, batteryHealth: event.target.value === "" ? undefined : event.target.valueAsNumber })} /> : null}
          </>
        ) : null}
        <NativeSelect value={value.condition} aria-label={tSafe("sales.tradeIn.condition", "Condition")} onChange={(event) => onChange({ ...value, condition: event.target.value as TradeInConditionValue })}>
          {TRADE_IN_CONDITIONS.map((condition) => (
            <option key={condition} value={condition}>
              {conditionLabel(condition)}
            </option>
          ))}
        </NativeSelect>
      </div>
      <Input
        aria-label={tSafe("sales.tradeIn.note", "Note on its condition")}
        placeholder={tSafe("sales.tradeIn.note", "Note on its condition")}
        value={value.note}
        maxLength={500}
        onChange={(event) => onChange({ ...value, note: event.target.value })}
      />
    </div>
  );
}
