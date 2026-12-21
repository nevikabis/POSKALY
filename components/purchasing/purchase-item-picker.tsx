"use client";

import { useEffect, useRef, useState } from "react";
import { useTranslations } from "next-intl";
import { Loader2 } from "@/components/icons/i/loader-2";
import { Search } from "@/components/icons/i/search";
import { Input } from "@/components/ui/input";
import { useFormatQuantity } from "@/components/inventory/inventory-ui";
import { useFallbackTranslator } from "@/hooks/use-fallback-translator";
import { apiClient } from "@/lib/api/client";
import type { PurchasableItemRow } from "@/lib/purchasing/purchasable-items";

export const purchaseItemKey = (item: { productId: string; variantId: string | null }) => `${item.productId}|${item.variantId ?? ""}`;

/**
 * Finds a product that holds stock to put on a purchase line: type a name, a
 * SKU or a barcode. Each result shows what the branch holds now. A barcode
 * scanner types the code and presses Enter, which picks the first match and
 * never submits the form.
 */
export function PurchaseItemPicker({
  locationId,
  taken,
  onPick,
  placeholder,
}: {
  locationId: string;
  /** Items already on the document: shown, not pickable twice. */
  taken: ReadonlySet<string>;
  onPick: (item: PurchasableItemRow) => void;
  placeholder?: string;
}) {
  const tSafe = useFallbackTranslator(useTranslations());
  const formatQuantity = useFormatQuantity();
  const [text, setText] = useState("");
  const [results, setResults] = useState<PurchasableItemRow[]>([]);
  const [loading, setLoading] = useState(false);
  const [open, setOpen] = useState(false);
  const requestId = useRef(0);
  // Closing on blur waits a moment for a click on a result; coming back meanwhile keeps it open.
  const blurTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const keepOpen = () => {
    if (blurTimer.current) clearTimeout(blurTimer.current);
    blurTimer.current = null;
    setOpen(true);
  };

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
        .get<{ items: PurchasableItemRow[] }>("/api/purchases/items", { query: { search: query, ...(locationId ? { locationId } : {}), limit: 10 } })
        .then((data) => {
          if (requestId.current === id) setResults(data.items);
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

  const pick = (item: PurchasableItemRow) => {
    if (taken.has(purchaseItemKey(item))) return;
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
        onChange={(event) => {
          setText(event.target.value);
          keepOpen();
        }}
        onFocus={keepOpen}
        onBlur={() => {
          blurTimer.current = setTimeout(() => setOpen(false), 150);
        }}
        onKeyDown={(event) => {
          if (event.key === "Enter") {
            // Forms must not submit on a scanner's Enter.
            event.preventDefault();
            const first = results.find((item) => !taken.has(purchaseItemKey(item)));
            if (first) pick(first);
          }
          if (event.key === "Escape") setOpen(false);
        }}
        placeholder={placeholder ?? tSafe("purchasing.picker.placeholder", "Add a product: name, SKU or barcode")}
        className="ps-9"
        autoComplete="off"
        aria-label={tSafe("purchasing.picker.label", "Add a product")}
        data-testid="purchase-item-picker"
      />
      {open && text.trim() ? (
        <div className="absolute z-40 mt-1 max-h-72 w-full overflow-auto rounded-control border border-border bg-popover p-1 shadow-e2" role="listbox">
          {loading && results.length === 0 ? (
            <div className="flex items-center gap-2 px-2 py-2 text-sm text-muted-foreground">
              <Loader2 className="h-4 w-4 animate-spin" /> {tSafe("purchasing.picker.searching", "Searching…")}
            </div>
          ) : results.length === 0 ? (
            <div className="px-2 py-2 text-sm text-muted-foreground">{tSafe("purchasing.picker.none", "No product that holds stock matches")}</div>
          ) : (
            results.map((item) => {
              const key = purchaseItemKey(item);
              return (
                <button
                  key={key}
                  type="button"
                  role="option"
                  aria-selected={false}
                  disabled={taken.has(key)}
                  onMouseDown={(event) => event.preventDefault()}
                  onClick={() => pick(item)}
                  className="flex w-full items-center justify-between gap-3 rounded-sm px-2 py-2 text-start text-sm hover:bg-accent hover:text-accent-foreground disabled:cursor-not-allowed disabled:opacity-50"
                >
                  <span className="min-w-0">
                    <span className="block break-words font-medium">{item.name}</span>
                    <span className="block truncate font-mono text-xs text-muted-foreground">{item.sku || item.barcode || "—"}</span>
                  </span>
                  <span className="shrink-0 text-xs text-muted-foreground">
                    {taken.has(key)
                      ? tSafe("purchasing.picker.added", "Added")
                      : tSafe("purchasing.picker.onHand", "{count} {unit} on hand", { count: formatQuantity(item.onHand), unit: item.unit.symbol })}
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
