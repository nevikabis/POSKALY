"use client";

import { useEffect, useRef, useState } from "react";
import { useTranslations } from "next-intl";
import { Loader2 } from "@/components/icons/i/loader-2";
import { Search } from "@/components/icons/i/search";
import { Input } from "@/components/ui/input";
import { useFormatQuantity } from "@/components/inventory/inventory-ui";
import { useFallbackTranslator } from "@/hooks/use-fallback-translator";
import { apiClient } from "@/lib/api/client";
import type { InventoryListResult, InventoryRow } from "@/lib/inventory/inventory-list";

export type PickedItem = Pick<
  InventoryRow,
  "id" | "productId" | "variantId" | "productName" | "variantName" | "sku" | "barcode" | "available" | "committed" | "unit" | "allowsOversell" | "avgCost"
>;

/**
 * Finds a stocked item to put on a line: type a name, a SKU or a barcode.
 * Results carry the units on hand at the chosen branch. A barcode scanner
 * types the code and presses Enter, which picks the first match — the plain
 * input works as the scanner target until T1's scanner hook is ported.
 */
export function InventoryItemPicker({
  locationId,
  taken,
  onPick,
  autoFocus = false,
  placeholder,
}: {
  locationId: string;
  /** Row ids already on the document: shown, not pickable twice. */
  taken: ReadonlySet<string>;
  onPick: (item: PickedItem) => void;
  autoFocus?: boolean;
  placeholder?: string;
}) {
  const tSafe = useFallbackTranslator(useTranslations());
  const formatQuantity = useFormatQuantity();
  const [text, setText] = useState("");
  const [results, setResults] = useState<PickedItem[]>([]);
  const [loading, setLoading] = useState(false);
  const [open, setOpen] = useState(false);
  const requestId = useRef(0);

  useEffect(() => {
    const query = text.trim();
    if (query.length < 1 || !locationId) {
      setResults([]);
      setLoading(false);
      return;
    }
    const id = (requestId.current += 1);
    setLoading(true);
    const timer = setTimeout(() => {
      apiClient
        .get<InventoryListResult>("/api/inventory", { query: { search: query, location: locationId, limit: 8 } })
        .then((list) => {
          if (requestId.current === id) setResults(list.items);
        })
        .catch(() => {
          if (requestId.current === id) setResults([]);
        })
        .finally(() => {
          if (requestId.current === id) setLoading(false);
        });
    }, 220);
    return () => clearTimeout(timer);
  }, [text, locationId]);

  const pick = (item: PickedItem) => {
    if (taken.has(item.id)) return;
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
        autoFocus={autoFocus}
        disabled={!locationId}
        onChange={(event) => {
          setText(event.target.value);
          setOpen(true);
        }}
        onFocus={() => setOpen(true)}
        onBlur={() => setTimeout(() => setOpen(false), 150)}
        onKeyDown={(event) => {
          if (event.key === "Enter") {
            // Forms must not submit on a scanner's Enter.
            event.preventDefault();
            const first = results.find((item) => !taken.has(item.id));
            if (first) pick(first);
          }
          if (event.key === "Escape") setOpen(false);
        }}
        placeholder={placeholder ?? tSafe("inventory.picker.placeholder", "Search by name, SKU or barcode")}
        className="ps-9"
        aria-label={tSafe("inventory.picker.label", "Add an item")}
        data-testid="inventory-item-picker"
      />
      {open && text.trim() ? (
        <div className="absolute z-40 mt-1 max-h-72 w-full overflow-auto rounded-control border border-border bg-popover p-1 shadow-e2" role="listbox">
          {loading && results.length === 0 ? (
            <div className="flex items-center gap-2 px-2 py-2 text-sm text-muted-foreground">
              <Loader2 className="h-4 w-4 animate-spin" /> {tSafe("inventory.picker.searching", "Searching…")}
            </div>
          ) : results.length === 0 ? (
            <div className="px-2 py-2 text-sm text-muted-foreground">{tSafe("inventory.picker.none", "No stocked item matches")}</div>
          ) : (
            results.map((item) => (
              <button
                key={item.id}
                type="button"
                role="option"
                aria-selected={false}
                disabled={taken.has(item.id)}
                onMouseDown={(event) => event.preventDefault()}
                onClick={() => pick(item)}
                className="flex w-full items-center justify-between gap-3 rounded-sm px-2 py-2 text-start text-sm hover:bg-accent hover:text-accent-foreground disabled:cursor-not-allowed disabled:opacity-50"
              >
                <span className="min-w-0">
                  <span className="block truncate font-medium">{item.variantName ? `${item.productName} / ${item.variantName}` : item.productName}</span>
                  <span className="block truncate font-mono text-xs text-muted-foreground">{item.sku || item.barcode || "—"}</span>
                </span>
                <span className="shrink-0 text-xs text-muted-foreground">
                  {taken.has(item.id)
                    ? tSafe("inventory.picker.added", "Added")
                    : tSafe("inventory.picker.onHand", "{count} on hand", { count: formatQuantity(item.available) })}
                </span>
              </button>
            ))
          )}
        </div>
      ) : null}
    </div>
  );
}
