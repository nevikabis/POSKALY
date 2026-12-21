"use client";

import { useEffect, useRef, useState } from "react";
import { useTranslations } from "next-intl";
import { Loader2 } from "@/components/icons/i/loader-2";
import { Search } from "@/components/icons/i/search";
import { X } from "@/components/icons/i/x";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { useFallbackTranslator } from "@/hooks/use-fallback-translator";
import { api, native } from "@/lib/api/native";
import type { ContractItemOption } from "./contract-ui";

/** CG-43 (D-496): the items a contract's line may name, by name or SKU (`customerContracts.items`, 20 at most). */
export async function searchContractItems(term: string): Promise<ContractItemOption[]> {
  const data = await native(api.GET("/api/v1/customer-contracts/items", { params: { query: term ? { q: term } : {} } }));
  return data.products as ContractItemOption[];
}

/**
 * Chooses the item a contract's line prices: a product (not a gift card or a combo), with its variants and the packs it
 * is sold in. Shows the chosen one with a way to change it while the form allows.
 */
export function ContractItemPicker({
  value,
  onChange,
  id,
  disabled = false,
}: {
  value: { id: string; name: string } | null;
  onChange: (item: ContractItemOption | null) => void;
  id: string;
  disabled?: boolean;
}) {
  const tSafe = useFallbackTranslator(useTranslations());
  const [text, setText] = useState("");
  const [results, setResults] = useState<ContractItemOption[]>([]);
  const [loading, setLoading] = useState(false);
  const [open, setOpen] = useState(false);
  const requestId = useRef(0);
  const blurTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const keepOpen = () => {
    if (blurTimer.current) clearTimeout(blurTimer.current);
    blurTimer.current = null;
    setOpen(true);
  };

  useEffect(() => {
    if (!open || value) return;
    const current = (requestId.current += 1);
    const timer = setTimeout(() => {
      setLoading(true);
      searchContractItems(text.trim())
        .then((items) => {
          if (requestId.current === current) setResults(items);
        })
        .catch(() => {
          if (requestId.current === current) setResults([]);
        })
        .finally(() => {
          if (requestId.current === current) setLoading(false);
        });
    }, 200);
    return () => clearTimeout(timer);
  }, [open, text, value]);

  if (value) {
    return (
      <div className="flex min-h-10 items-center justify-between gap-2 rounded-md border px-3 py-2" data-testid="contract-item-picked">
        <p className="truncate text-sm font-medium">{value.name}</p>
        {!disabled ? (
          <Button type="button" variant="ghost" size="icon" onClick={() => onChange(null)} aria-label={tSafe("customers.contracts.form.changeItem", "Change the item")}>
            <X className="h-4 w-4" />
          </Button>
        ) : null}
      </div>
    );
  }

  return (
    <div className="relative">
      <Search className="pointer-events-none absolute start-3 top-1/2 h-4 w-4 -translate-y-1/2 text-muted-foreground" aria-hidden />
      <Input
        id={id}
        value={text}
        disabled={disabled}
        className="ps-9"
        placeholder={tSafe("customers.contracts.form.searchItem", "Search items by name or SKU")}
        onChange={(event) => {
          setText(event.target.value);
          keepOpen();
        }}
        onFocus={keepOpen}
        onBlur={() => {
          blurTimer.current = setTimeout(() => setOpen(false), 150);
        }}
      />
      {open ? (
        <div className="absolute z-20 mt-1 max-h-64 w-full overflow-y-auto rounded-card border border-border bg-popover p-1 shadow-e2" onMouseDown={keepOpen} role="listbox">
          {loading ? (
            <p className="flex items-center gap-2 px-2 py-1.5 text-sm text-muted-foreground">
              <Loader2 className="h-4 w-4 animate-spin" />
              {tSafe("customers.contracts.form.searching", "Searching…")}
            </p>
          ) : results.length === 0 ? (
            <p className="px-2 py-1.5 text-sm text-muted-foreground">{tSafe("customers.contracts.form.noItems", "No items found")}</p>
          ) : (
            results.map((item) => (
              <Button
                key={item.id}
                type="button"
                variant="ghost"
                role="option"
                aria-selected={false}
                className="h-auto w-full flex-col items-start justify-start gap-0 whitespace-normal rounded-control px-2 py-1.5 text-start text-small"
                onClick={() => {
                  onChange(item);
                  setText("");
                  setOpen(false);
                }}
              >
                <span className="font-medium">{item.name}</span>
                <span className="text-caption font-normal text-ink-3">{item.sku ?? ""}</span>
              </Button>
            ))
          )}
        </div>
      ) : null}
    </div>
  );
}
