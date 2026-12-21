"use client";

import { useEffect, useState } from "react";
import { Plus } from "@/components/icons/i/plus";
import { Button } from "@/components/restaurant/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { toast } from "@/components/ui/toast-notification";
import { apiClient, describeApiError } from "@/lib/api/client";
import { decimalsOf, money, num, pl, type PriceListDetail } from "./pl-api";
import { usePlText } from "./pl-text";

interface ProductHit {
  _id: string;
  name: string;
  sku?: string | null;
  price?: number | string;
}

/**
 * CG3 W3-T12 (COM-PL3 "Add products"): search the catalogue and give a product its own price on this list, starting at
 * its shelf price (the cell then edits it). A product already on the list is refused by the route's own rules; one the
 * list cannot price (gift card, combo) answers a refusal that shows here.
 */
export function AddProductsDialog({ open, onOpenChange, list, onAdded }: { open: boolean; onOpenChange: (open: boolean) => void; list: PriceListDetail; onAdded: () => void }) {
  const pt = usePlText();
  const [term, setTerm] = useState("");
  const [hits, setHits] = useState<ProductHit[]>([]);
  const [busy, setBusy] = useState<string | null>(null);
  const decimals = decimalsOf(list.currency);

  useEffect(() => {
    if (!open) {
      setTerm("");
      setHits([]);
      return;
    }
    let live = true;
    const timer = setTimeout(() => {
      apiClient
        .get<{ items: ProductHit[] }>("/api/v1/products", { query: { limit: 8, status: "active", ...(term.trim() ? { search: term.trim() } : {}) } })
        .then((data) => live && setHits(data.items))
        .catch(() => live && setHits([]));
    }, 200);
    return () => {
      live = false;
      clearTimeout(timer);
    };
  }, [open, term]);

  const add = async (hit: ProductHit) => {
    setBusy(hit._id);
    try {
      await pl(`/api/v1/price-lists/${list.id}/items`, { method: "PUT", body: { items: [{ productId: hit._id, variantId: null, tiers: [{ minQty: "1", price: num(hit.price).toFixed(decimals) }] }] } });
      toast.success(pt("add.added", "{name} added", { name: hit.name }));
      onAdded();
    } catch (error) {
      toast.error(describeApiError(error, pt("common.saveFailed", "This was not saved.")));
    } finally {
      setBusy(null);
    }
  };

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="sm:max-w-[520px]">
        <DialogHeader>
          <DialogTitle>{pt("items.add", "Add products")}</DialogTitle>
          <DialogDescription>{pt("add.hint", "Each product starts at its shelf price. Change it in the list.")}</DialogDescription>
        </DialogHeader>
        <Input type="search" autoFocus value={term} onChange={(event) => setTerm(event.target.value)} placeholder={pt("items.search", "Search products")} aria-label={pt("items.search", "Search products")} />
        <ul className="flex max-h-72 flex-col overflow-y-auto" aria-label={pt("add.results", "Products")}>
          {hits.length === 0 ? <li className="py-6 text-center text-small text-ink-3">{pt("add.none", "No products found")}</li> : null}
          {hits.map((hit) => (
            <li key={hit._id} className="flex items-center justify-between gap-3 border-b border-border py-2 last:border-0">
              <div className="min-w-0">
                <div className="truncate text-body font-medium">{hit.name}</div>
                <div className="text-caption text-ink-3">{[hit.sku, hit.price !== undefined ? money(hit.price, list.currency) : null].filter(Boolean).join(" · ")}</div>
              </div>
              <Button variant="secondary" size="sm" disabled={busy === hit._id} onClick={() => void add(hit)}>
                <Plus aria-hidden className="size-4" />
                {pt("add.add", "Add")}
              </Button>
            </li>
          ))}
        </ul>
      </DialogContent>
    </Dialog>
  );
}
