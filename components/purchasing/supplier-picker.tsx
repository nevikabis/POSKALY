"use client";

import { useEffect, useRef, useState } from "react";
import { useTranslations } from "next-intl";
import { Loader2 } from "@/components/icons/i/loader-2";
import { Search } from "@/components/icons/i/search";
import { X } from "@/components/icons/i/x";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { useFallbackTranslator } from "@/hooks/use-fallback-translator";
import { apiClient } from "@/lib/api/client";

export interface PickedSupplier {
  id: string;
  name: string;
  code?: string;
  phone?: string;
  paymentTermsDays: number;
  /** G17: a new bill from them starts as reverse charge. */
  reverseCharge?: boolean;
  /** G16: the withholding rate a payment to them starts with. */
  withholdingRateId?: string | null;
}

/**
 * Chooses the supplier a document is for: a name, code, phone or email
 * prefix (M3's supplier search; the most recently used when empty). Shows
 * the chosen one with a way to change it while the form allows.
 */
export function SupplierPicker({
  value,
  onChange,
  disabled = false,
  id = "purchase-supplier",
}: {
  value: PickedSupplier | null;
  onChange: (supplier: PickedSupplier | null) => void;
  disabled?: boolean;
  id?: string;
}) {
  const tSafe = useFallbackTranslator(useTranslations());
  const [text, setText] = useState("");
  const [results, setResults] = useState<PickedSupplier[]>([]);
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
    if (!open || value) return;
    const query = text.trim();
    const id = (requestId.current += 1);
    setLoading(true);
    const timer = setTimeout(() => {
      apiClient
        .get<{ suppliers: Array<PickedSupplier & { code: string; phone: string }> }>("/api/suppliers/search", { query: { q: query, limit: 8 } })
        .then((data) => {
          if (requestId.current === id) setResults(data.suppliers);
        })
        .catch(() => {
          if (requestId.current === id) setResults([]);
        })
        .finally(() => {
          if (requestId.current === id) setLoading(false);
        });
    }, 200);
    return () => clearTimeout(timer);
  }, [text, open, value]);

  if (value) {
    return (
      <div className="flex min-h-10 items-center justify-between gap-2 rounded-control border border-border px-3 py-2" data-testid="supplier-picked">
        <div className="min-w-0">
          <p className="truncate text-sm font-medium">{value.name}</p>
          <p className="truncate text-xs text-muted-foreground">
            {value.code ? `${value.code} · ` : ""}
            {value.paymentTermsDays > 0
              ? tSafe("purchasing.supplier.terms", "Pays in {days} days", { days: value.paymentTermsDays })
              : tSafe("purchasing.supplier.termsNow", "Pays on receipt")}
          </p>
        </div>
        {!disabled ? (
          <Button type="button" variant="quiet" size="icon" onClick={() => onChange(null)} aria-label={tSafe("purchasing.supplier.change", "Change supplier")}>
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
            event.preventDefault();
            if (results[0]) onChange(results[0]);
          }
          if (event.key === "Escape") setOpen(false);
        }}
        placeholder={tSafe("purchasing.supplier.search", "Search suppliers by name, code or phone")}
        className="ps-9"
        autoComplete="off"
        data-testid="supplier-picker"
      />
      {open ? (
        <div className="absolute z-40 mt-1 max-h-72 w-full overflow-auto rounded-control border border-border bg-popover p-1 shadow-e2" role="listbox">
          {loading && results.length === 0 ? (
            <div className="flex items-center gap-2 px-2 py-2 text-sm text-muted-foreground">
              <Loader2 className="h-4 w-4 animate-spin" /> {tSafe("purchasing.picker.searching", "Searching…")}
            </div>
          ) : results.length === 0 ? (
            <div className="px-2 py-2 text-sm text-muted-foreground">{tSafe("purchasing.supplier.none", "No active supplier matches")}</div>
          ) : (
            results.map((supplier) => (
              <button
                key={supplier.id}
                type="button"
                role="option"
                aria-selected={false}
                onMouseDown={(event) => event.preventDefault()}
                onClick={() => onChange(supplier)}
                className="flex w-full items-center justify-between gap-3 rounded-sm px-2 py-2 text-start text-sm hover:bg-accent hover:text-accent-foreground"
              >
                <span className="min-w-0">
                  <span className="block truncate font-medium">{supplier.name}</span>
                  <span className="block truncate text-xs text-muted-foreground">{[supplier.code, supplier.phone].filter(Boolean).join(" · ") || "—"}</span>
                </span>
              </button>
            ))
          )}
        </div>
      ) : null}
    </div>
  );
}
