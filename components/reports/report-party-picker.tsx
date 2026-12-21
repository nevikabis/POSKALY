"use client";

import { useEffect, useRef, useState } from "react";
import { Loader2 } from "@/components/icons/i/loader-2";
import { Search } from "@/components/icons/i/search";
import { Input } from "@/components/ui/input";
import { apiClient, describeApiError } from "@/lib/api/client";
import type { ReportTranslate } from "@/lib/reports/report-text";

type Party = { id: string; name: string; phone: string | null };

/**
 * The statement reports' customer or supplier picker (R12): a name, phone or
 * email, two letters at least, through the finance reports' own search
 * (`/api/reports/parties`). Choosing one opens their statement.
 */
export function ReportPartyPicker({
  kind,
  t,
  onPick,
}: {
  kind: "customer" | "supplier";
  t: ReportTranslate;
  onPick: (id: string) => void;
}) {
  const [text, setText] = useState("");
  const [results, setResults] = useState<Party[]>([]);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [open, setOpen] = useState(false);
  const requestId = useRef(0);
  const blurTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const term = text.trim();
  const listId = `report-party-${kind}-results`;

  useEffect(() => {
    if (!open || term.length < 2) return;
    const current = (requestId.current += 1);
    const timer = setTimeout(() => {
      setLoading(true);
      setError(null);
      apiClient
        .get<{ parties: Party[] }>("/api/reports/parties", { query: { kind, q: term } })
        .then((data) => {
          if (requestId.current === current) setResults(data.parties);
        })
        .catch((caught: unknown) => {
          if (requestId.current !== current) return;
          setResults([]);
          setError(describeApiError(caught, t("reports.ui.picker.failed")));
        })
        .finally(() => {
          if (requestId.current === current) setLoading(false);
        });
    }, 250);
    return () => clearTimeout(timer);
  }, [kind, open, t, term]);

  const keepOpen = () => {
    if (blurTimer.current) clearTimeout(blurTimer.current);
    blurTimer.current = null;
    setOpen(true);
  };

  return (
    <div className="relative w-full sm:w-80">
      <Search className="pointer-events-none absolute start-3 top-1/2 h-4 w-4 -translate-y-1/2 text-ink-3" aria-hidden />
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
            event.preventDefault();
            if (term.length >= 2 && results[0]) onPick(results[0].id);
          }
          if (event.key === "Escape") setOpen(false);
        }}
        placeholder={t(`reports.ui.picker.${kind}`)}
        aria-label={t(`reports.ui.picker.${kind}`)}
        className="ps-9"
        autoComplete="off"
        role="combobox"
        aria-expanded={open}
        aria-controls={listId}
        data-testid="report-party-picker"
      />
      {open ? (
        <div id={listId} className="absolute z-40 mt-1 max-h-72 w-full overflow-auto rounded-control border border-border bg-popover p-1 shadow-e2" role="listbox">
          {term.length < 2 ? (
            <div className="px-2 py-2 text-small text-ink-3">{t("reports.ui.picker.typeMore")}</div>
          ) : loading && results.length === 0 ? (
            <div className="flex items-center gap-2 px-2 py-2 text-small text-ink-3">
              <Loader2 className="h-4 w-4 animate-spin" /> {t("reports.ui.picker.searching")}
            </div>
          ) : error ? (
            <div className="px-2 py-2 text-small text-status-danger-ink">{error}</div>
          ) : results.length === 0 ? (
            <div className="px-2 py-2 text-small text-ink-3">{t("reports.ui.picker.none")}</div>
          ) : (
            results.map((party) => (
              <button
                key={party.id}
                type="button"
                role="option"
                aria-selected={false}
                onMouseDown={(event) => event.preventDefault()}
                onClick={() => onPick(party.id)}
                className="block w-full rounded-sm px-2 py-2 text-start text-small hover:bg-accent hover:text-accent-foreground"
              >
                <span className="block truncate font-medium">{party.name}</span>
                <span className="block truncate text-caption text-ink-3">{party.phone || "—"}</span>
              </button>
            ))
          )}
        </div>
      ) : null}
    </div>
  );
}
