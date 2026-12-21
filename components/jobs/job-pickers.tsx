"use client";

import { useEffect, useState } from "react";
import { Search } from "@/components/icons/i/search";
import { X } from "@/components/icons/i/x";
import { Input } from "@/components/ui/input";
import { NativeSelect } from "@/components/ui/native-select";
import { useFallbackTranslator } from "@/hooks/use-fallback-translator";
import { apiClient } from "@/lib/api/client";
import { useTranslations } from "next-intl";
import { PlainButton } from "@/components/ui/button";


/**
 * CG3 W3-T5: the small pickers the job screens share: a customer (searched by name or phone, the till's own search), the team
 * (technicians), the branches, and a product (parts, or a service for labour). Each one loads on demand and shows an empty
 * result as an empty list, never an error.
 */

export interface PickedCustomer {
  id: string;
  name: string;
  phone: string | null;
}

/** `inputId`: the search box's id, so a FormField's label names it (posmic). */
export function CustomerPicker({ value, onChange, disabled, inputId }: { value: PickedCustomer | null; onChange: (customer: PickedCustomer | null) => void; disabled?: boolean; inputId?: string }) {
  const tSafe = useFallbackTranslator(useTranslations());
  const [term, setTerm] = useState("");
  const [hits, setHits] = useState<PickedCustomer[]>([]);
  useEffect(() => {
    if (term.trim().length < 2) {
      setHits([]);
      return;
    }
    let live = true;
    const timer = setTimeout(() => {
      fetch(`/api/customers/search?q=${encodeURIComponent(term.trim())}&limit=8`)
        .then(async (response) => ((await response.json()) as { data?: { customers?: Array<{ _id: string; name: string; phone?: string | null }> } }).data?.customers ?? [])
        .then((customers) => live && setHits(customers.map((row) => ({ id: String(row._id), name: row.name, phone: row.phone ?? null }))))
        .catch(() => live && setHits([]));
    }, 250);
    return () => {
      live = false;
      clearTimeout(timer);
    };
  }, [term]);
  if (value) {
    return (
      <div className="flex items-center justify-between rounded-field border border-border px-3 py-2">
        <div className="min-w-0">
          <p className="truncate text-body font-medium">{value.name}</p>
          {value.phone ? <p className="text-small text-ink-2">{value.phone}</p> : null}
        </div>
        {disabled ? null : (
          <PlainButton type="button" className="rounded-full p-1 text-ink-2 hover:bg-muted" onClick={() => onChange(null)} aria-label={tSafe("cg3Jobs.form.changeCustomer", "Choose another customer")}>
            <X className="size-4" aria-hidden />
          </PlainButton>
        )}
      </div>
    );
  }
  return (
    <div className="space-y-2">
      <div className="relative">
        <Search className="pointer-events-none absolute start-3 top-1/2 size-4 -translate-y-1/2 text-ink-3" aria-hidden />
        <Input id={inputId} className="ps-9" value={term} onChange={(event) => setTerm(event.target.value)} placeholder={tSafe("cg3Jobs.form.customerSearch", "Search by name or phone")} aria-label={tSafe("cg3Jobs.form.customer", "Customer")} data-testid="job-customer-search" />
      </div>
      {hits.length > 0 ? (
        <ul className="divide-y divide-border rounded-field border border-border">
          {hits.map((hit) => (
            <li key={hit.id}>
              <PlainButton type="button" className="flex w-full flex-col px-3 py-2 text-start hover:bg-muted" onClick={() => onChange(hit)}>
                <span className="text-body">{hit.name}</span>
                {hit.phone ? <span className="text-small text-ink-2">{hit.phone}</span> : null}
              </PlainButton>
            </li>
          ))}
        </ul>
      ) : term.trim().length >= 2 ? (
        <p className="text-small text-ink-2">{tSafe("cg3Jobs.form.noCustomer", "No customer matches")}</p>
      ) : null}
    </div>
  );
}

export function useStaffOptions(): Array<{ id: string; name: string }> {
  const [items, setItems] = useState<Array<{ id: string; name: string }>>([]);
  useEffect(() => {
    let live = true;
    apiClient
      .get<{ items: Array<{ id: string; name: string }> }>("/api/v1/staff", { query: { limit: 100 } })
      .then((result) => live && setItems(result.items.map((row) => ({ id: row.id, name: row.name }))))
      .catch(() => live && setItems([]));
    return () => {
      live = false;
    };
  }, []);
  return items;
}

export function StaffSelect({ value, onChange, optionalLabel, id, disabled }: { value: string; onChange: (id: string) => void; optionalLabel: string; id?: string; disabled?: boolean }) {
  const staff = useStaffOptions();
  return (
    <NativeSelect id={id} value={value} onChange={(event) => onChange(event.target.value)} disabled={disabled}>
      <option value="">{optionalLabel}</option>
      {staff.map((member) => (
        <option key={member.id} value={member.id}>
          {member.name}
        </option>
      ))}
    </NativeSelect>
  );
}

export function useBranches(): Array<{ id: string; name: string }> {
  const [items, setItems] = useState<Array<{ id: string; name: string }>>([]);
  useEffect(() => {
    let live = true;
    apiClient
      .get<{ locations: Array<{ id: string; name: string }> }>("/api/v1/locations")
      .then((result) => live && setItems(result.locations.map((row) => ({ id: row.id, name: row.name }))))
      .catch(() => live && setItems([]));
    return () => {
      live = false;
    };
  }, []);
  return items;
}

export interface PickedProduct {
  id: string;
  name: string;
  sku: string | null;
  price: number;
}

export function ProductPicker({ service, onPick, placeholder }: { service?: boolean; onPick: (product: PickedProduct) => void; placeholder: string }) {
  const [term, setTerm] = useState("");
  const [hits, setHits] = useState<PickedProduct[]>([]);
  useEffect(() => {
    if (term.trim().length < 2) {
      setHits([]);
      return;
    }
    let live = true;
    const timer = setTimeout(() => {
      apiClient
        .get<{ items: Array<{ _id: string; name: string; sku?: string | null; price?: number | string }> }>("/api/v1/products", { query: { limit: 8, status: "active", ...(service ? { kind: "service" } : {}), search: term.trim() } })
        .then((page) => live && setHits(page.items.map((row) => ({ id: row._id, name: row.name, sku: row.sku ?? null, price: Number(row.price ?? 0) }))))
        .catch(() => live && setHits([]));
    }, 250);
    return () => {
      live = false;
      clearTimeout(timer);
    };
  }, [term, service]);
  return (
    <div className="space-y-2">
      <div className="relative">
        <Search className="pointer-events-none absolute start-3 top-1/2 size-4 -translate-y-1/2 text-ink-3" aria-hidden />
        <Input className="ps-9" value={term} onChange={(event) => setTerm(event.target.value)} placeholder={placeholder} aria-label={placeholder} />
      </div>
      {hits.length > 0 ? (
        <ul className="divide-y divide-border rounded-field border border-border">
          {hits.map((hit) => (
            <li key={hit.id}>
              <PlainButton
                type="button"
                className="flex w-full items-center justify-between px-3 py-2 text-start hover:bg-muted"
                onClick={() => {
                  onPick(hit);
                  setTerm("");
                  setHits([]);
                }}
              >
                <span className="text-body">
                  {hit.name}
                  {hit.sku ? <span className="ms-2 font-mono text-small text-ink-2">{hit.sku}</span> : null}
                </span>
                <span className="text-small tabular-nums text-ink-2">{hit.price.toFixed(2)}</span>
              </PlainButton>
            </li>
          ))}
        </ul>
      ) : null}
    </div>
  );
}
