"use client";

import { useEffect, useId, useState } from "react";
import { useTranslations } from "next-intl";
import { Search } from "@/components/icons/i/search";
import { Button, PlainButton } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { useFallbackTranslator } from "@/hooks/use-fallback-translator";
import { apiClient } from "@/lib/api/client";

/** BT Lane H Hardware (D-776): the hardware screens' small pickers (one product, one customer) and the branches. */

export interface Ref {
  id: string;
  name: string;
}

export function useHardwareT() {
  return useFallbackTranslator(useTranslations());
}

export function useBranches(): Ref[] {
  const [branches, setBranches] = useState<Ref[]>([]);
  useEffect(() => {
    apiClient
      .get<{ locations: Array<{ id: string; name: string }> }>("/api/locations")
      .then((answer) => setBranches((answer.locations ?? []).map((row) => ({ id: row.id, name: row.name }))))
      .catch(() => setBranches([]));
  }, []);
  return branches;
}

function SearchPicker({ label, picked, onPick, search }: { label: string; picked: Ref | null; onPick: (ref: Ref | null) => void; search: (term: string) => Promise<Ref[]> }) {
  const t = useHardwareT();
  const id = useId();
  const [term, setTerm] = useState("");
  const [found, setFound] = useState<Ref[]>([]);
  useEffect(() => {
    if (!term.trim()) {
      setFound([]);
      return;
    }
    const timer = setTimeout(() => {
      search(term.trim())
        .then(setFound)
        .catch(() => setFound([]));
    }, 250);
    return () => clearTimeout(timer);
  }, [term, search]);
  return (
    <div className="space-y-1.5">
      <Label htmlFor={id}>{label}</Label>
      {picked ? (
        <div className="flex items-center justify-between gap-2 rounded-field border border-border-strong px-3 py-2">
          <span className="min-w-0 truncate text-body text-ink">{picked.name}</span>
          <Button type="button" size="sm" variant="quiet" onClick={() => onPick(null)}>
            {t("hardware.common.change", "Change")}
          </Button>
        </div>
      ) : (
        <>
          <div className="relative">
            <Search aria-hidden className="pointer-events-none absolute start-3 top-1/2 size-4 -translate-y-1/2 text-ink-3" />
            <Input id={id} className="ps-9" placeholder={t("hardware.common.search", "Search…")} value={term} onChange={(event) => setTerm(event.target.value)} />
          </div>
          {found.length ? (
            <ul className="divide-y divide-border rounded-field border border-border">
              {found.map((ref) => (
                <li key={ref.id}>
                  <PlainButton
                    type="button"
                    className="w-full px-3 py-2 text-start text-body hover:bg-muted"
                    onClick={() => {
                      onPick(ref);
                      setTerm("");
                      setFound([]);
                    }}
                  >
                    {ref.name}
                  </PlainButton>
                </li>
              ))}
            </ul>
          ) : null}
        </>
      )}
    </div>
  );
}

const searchProducts = async (term: string): Promise<Ref[]> => {
  // 2026-12-12: Posify's own product and customer lists (`/api/v1/products` and `/api/v1/customers` are no routes here).
  const answer = await apiClient.get<{ items?: Array<{ _id: string; name: string }> }>("/api/products", { query: { limit: 8, status: "active", search: term } });
  return (answer.items ?? []).map((row) => ({ id: row._id, name: row.name }));
};

const searchCustomers = async (term: string): Promise<Ref[]> => {
  type Row = { id?: string; _id?: string; name: string; phone?: string | null };
  const answer = await apiClient.get<{ items?: Row[]; customers?: Row[] }>("/api/customers", { query: { limit: 8, search: term } });
  return (answer.items ?? answer.customers ?? []).map((row) => ({ id: row.id ?? row._id ?? "", name: row.phone ? `${row.name} · ${row.phone}` : row.name }));
};

export function ProductSearch(props: { label: string; picked: Ref | null; onPick: (ref: Ref | null) => void }) {
  return <SearchPicker {...props} search={searchProducts} />;
}

export function CustomerSearch(props: { label: string; picked: Ref | null; onPick: (ref: Ref | null) => void }) {
  return <SearchPicker {...props} search={searchCustomers} />;
}
